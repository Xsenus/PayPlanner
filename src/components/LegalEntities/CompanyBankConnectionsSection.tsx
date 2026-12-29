import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useToast } from '../../hooks/useToast';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { apiService } from '../../services/api';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent, type AuthSessionIdentity } from '../../services/authService';
import type { BankAccountItem, BankConnectionItem, BankStatementRun, BankSyncLogItem } from '../../types';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { createClientRequestId } from '../../utils/clientRequestId';
import { StaleUiOperationError } from '../../utils/StaleUiOperationError';
import { CompanyBankBindingsSection } from './CompanyBankBindingsSection';

interface CompanyBankConnectionsSectionProps {
  companyId: number;
  readOnly?: boolean;
  ownerScope?: string;
  profileDirty?: boolean;
}

const PROVIDER_LABELS: Record<string, string> = { Tochka: 'Точка', Sber: 'Сбербанк' };

const CONNECTION_LABELS: Record<BankConnectionItem['status'], string> = {
  Active: 'Активно',
  TokenExpiring: 'Токен скоро истечёт',
  ReauthRequired: 'Требуется переавторизация',
  AuthError: 'Ошибка авторизации',
  Disconnected: 'Отключено',
};

const ACCOUNT_LABELS: Record<BankAccountItem['status'], string> = {
  Open: 'Открыт',
  Limited: 'Открыт (ограничен)',
  Preliminary: 'Предварительный',
  Closed: 'Закрыт',
  Unavailable: 'Недоступен',
  Pending: 'Открывается',
  NotFoundInBank: 'Не найден в банке',
};

const RUN_LABELS: Record<BankStatementRun['status'], string> = {
  Success: 'Успешно',
  Partial: 'Частично',
  Error: 'Ошибка',
};

function verifyStatementRun(result: BankStatementRun): BankStatementRun {
  const invalid = () => new Error('Не удалось подтвердить результат загрузки выписок. Повторите проверку.');
  if (!result || !Array.isArray(result.accounts) || result.accounts.length !== result.total) throw invalid();
  const ids = new Set<number>();
  let succeeded = 0;
  for (const item of result.accounts) {
    if (!item || !Number.isSafeInteger(item.accountId) || item.accountId <= 0 || ids.has(item.accountId)
      || !Number.isSafeInteger(item.inserted) || item.inserted < 0 || !Number.isSafeInteger(item.updated) || item.updated < 0
      || (item.error != null && (typeof item.error !== 'string' || !item.error.trim()))) throw invalid();
    ids.add(item.accountId);
    if (item.error == null) succeeded++;
  }
  if (result.succeeded !== succeeded) throw invalid();
  // Older servers labelled an empty selection as a successful run.
  if (!result.total) return { ...result, status: 'Error' };
  const status = succeeded === 0 ? 'Error' : succeeded === result.total ? 'Success' : 'Partial';
  if (status !== result.status) throw invalid();
  return result;
}

const toDateInput = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Банковские подключения собственной компании: список счетов из банка со статусами, настройки счёта,
 * загрузка счетов и выписок, журнал. Видно только администратору (сервер отдаёт данные только ему).
 */
export function CompanyBankConnectionsSection({ companyId, readOnly = true, ownerScope, profileDirty = false }: CompanyBankConnectionsSectionProps) {
  const { epoch, actor, authenticated } = captureAuthSessionIdentity();
  const session = useMemo(() => ({ epoch, actor, authenticated }), [epoch, actor, authenticated]);
  if (!authenticated || !Number.isInteger(companyId) || companyId <= 0) return null;
  return <CompanyBankConnectionsScreen key={JSON.stringify([companyId, readOnly, ownerScope, profileDirty, session])} companyId={companyId} readOnly={readOnly} profileDirty={profileDirty} session={session} />;
}

function CompanyBankConnectionsScreen({ companyId, readOnly, profileDirty, session }: { companyId: number; readOnly: boolean; profileDirty: boolean; session: AuthSessionIdentity }) {
  const toast = useToast();
  const { capture, isCurrent, invalidate } = useAsyncOperationOwner('company-bank-connections');
  const owner = capture();
  const current = useCallback((value: number) => isCurrent(value) && isAuthSessionIdentityCurrent(session), [isCurrent, session]);
  const [connections, setConnections] = useState<BankConnectionItem[]>([]);
  const [dataRevision, setDataRevision] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loadedCompanyId, setLoadedCompanyId] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const loadSequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState(() => {
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 24 * 3600 * 1000);
    return { from: toDateInput(from), to: toDateInput(to) };
  });
  const [lastRun, setLastRun] = useState<(BankStatementRun & { connectionId: number }) | null>(null);
  const [logs, setLogs] = useState<{ connectionId: number; items: BankSyncLogItem[] } | null>(null);
  const statementRequests = useRef(new Map<number, { companyId: number; from: string; to: string; requestId: string }>());
  const operationSequence = useRef(0);
  const activeOperation = useRef<number | null>(null);

  useEffect(() => {
    const sequence = operationSequence;
    sequence.current++;
    activeOperation.current = null;
    statementRequests.current.clear();
    setBusy(false);
    setLastRun(null);
    setLogs(null);
    return () => { sequence.current++; };
  }, [companyId]);

  // A match report can be loading in parallel with a journal or statement request.
  // Invalidate both immediately, before React unmounts the controls and aborts the report.
  const handleAccessFailure = useCallback((requestOwner: number, error: unknown) => {
    const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
    const denied = typeof status === 'number' ? status === 401 || status === 403
      : isHttpErrorStatus(error, 401) || isHttpErrorStatus(error, 403);
    if (!denied) return false;
    if (!current(requestOwner)) return true;
    invalidate();
    ++loadSequence.current;
    ++operationSequence.current;
    activeOperation.current = null;
    statementRequests.current.clear();
    setBusy(false);
    setConnections([]);
    setLastRun(null);
    setLogs(null);
    setLoadError(null);
    setAccessRevoked(true);
    return true;
  }, [current, invalidate]);

  const load = useCallback(async (loadOwner: number) => {
    if (!current(loadOwner)) return;
    const sequence = ++loadSequence.current;
    try {
      const result = await apiService.getBankConnections(companyId);
      if (sequence !== loadSequence.current || !current(loadOwner)) return;
      if (!Array.isArray(result) || !result.every(connection => connection && Number.isInteger(connection.id) && connection.id > 0 && connection.legalEntityId === companyId && Array.isArray(connection.accounts)))
        throw new Error('Не удалось подтвердить банковские подключения выбранной компании. Повторите загрузку.');
      setConnections(result);
      setDataRevision(value => value + 1);
      setLoadError(null);
    } catch (error) {
      if (sequence !== loadSequence.current || !current(loadOwner)) return;
      if (handleAccessFailure(loadOwner, error)) return;
      setConnections([]);
      setLogs(null);
      setLastRun(null);
      setLoadError(extractDisplayErrorMessage(error, 'Не удалось загрузить банковские подключения.'));
    } finally {
      if (sequence === loadSequence.current && current(loadOwner)) {
        setLoaded(true);
        setLoadedCompanyId(companyId);
      }
    }
  }, [companyId, current, handleAccessFailure]);

  useEffect(() => {
    void load(capture());
    const sequence = loadSequence;
    return () => { sequence.current++; };
  }, [load, capture]);

  const run = async (action: (isCurrent: () => boolean) => Promise<void>, failure: string, write = true, refresh = true) => {
    if (!current(owner) || write && readOnly || activeOperation.current !== null || !loaded || loadedCompanyId !== companyId || loadError) return;
    const sequence = operationSequence.current;
    const isCurrent = () => sequence === operationSequence.current && current(owner);
    activeOperation.current = sequence;
    setBusy(true);
    try {
      await action(isCurrent);
      if (write && refresh && isCurrent()) await load(owner);
    } catch (error) {
      if (!(error instanceof StaleUiOperationError) && isCurrent() && !handleAccessFailure(owner, error)) {
        toast.error(extractDisplayErrorMessage(error, failure), 'Банковские подключения');
      }
    } finally {
      if (isCurrent()) {
        activeOperation.current = null;
        setBusy(false);
      }
    }
  };

  if (accessRevoked) return loaded && loadedCompanyId === companyId
    ? <p role="alert" className="mt-3 text-sm text-red-700">Доступ к банковским подключениям отозван.</p>
    : null;

  if (!loaded || loadedCompanyId !== companyId || connections.length === 0) {
    return loadedCompanyId === companyId && loadError ? (
      <section className="mt-3 rounded-lg border border-slate-200 p-3">
        <p role="alert" className="text-sm text-red-700">{loadError}</p>
        <button type="button" className="mt-2 rounded-lg border px-2 py-1 text-sm" onClick={() => void load(owner)}>Повторить загрузку</button>
      </section>
    ) : null;
  }

  const accountLabel = (accountId: number) => {
    for (const connection of connections) {
      const account = connection.accounts.find((item) => item.id === accountId);
      if (account) return `…${account.accountNumber.slice(-6)}`;
    }
    return String(accountId);
  };

  return (
    <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-3" data-testid="company-bank-connections">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">Банковские подключения</h3>
        <button type="button" disabled={busy} className="rounded-lg border px-2 py-1 text-sm disabled:opacity-50"
          onClick={() => void run(async () => { await load(owner); }, 'Не удалось перезагрузить подключения.', false)}>Перезагрузить данные подключений</button>
      </div>
      {readOnly ? <p className="mt-1 text-xs text-slate-500">Режим просмотра: настройки счетов и загрузка выписок недоступны для изменения.</p> : null}

      {connections.map((connection) => (
        <div key={connection.id} className="mt-3 rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-medium text-slate-900">{PROVIDER_LABELS[connection.provider] ?? connection.provider}</span>
              <span
                className={`ml-2 rounded-full px-2 py-0.5 text-xs ${connection.status === 'Active' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}
              >
                {CONNECTION_LABELS[connection.status] ?? connection.status}
              </span>
              {connection.lastError ? <p className="mt-1 text-xs text-rose-600">{connection.lastError}</p> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || readOnly}
                onClick={() =>
                  void run(async (isCurrent) => {
                    const result = await apiService.syncBankConnectionAccounts(connection.id);
                    if (isCurrent()) toast.success(`Счета обновлены: новых ${result.added}, изменённых ${result.updated}.`, 'Банковские подключения');
                  }, 'Не удалось обновить счета.')
                }
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className="h-4 w-4" />
                Обновить счета
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(async isCurrent => {
                  setLogs(null);
                  const page = await apiService.getBankSyncLogs(connection.id);
                  if (isCurrent()) setLogs({ connectionId: connection.id, items: page.items });
                }, 'Не удалось загрузить журнал банка.', false)}
                className="rounded-lg border border-slate-200 px-2 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Журнал
              </button>
            </div>
          </div>

          <CompanyBankBindingsSection key={`${connection.id}:${dataRevision}`} companyId={companyId} connection={connection} session={session}
            readOnly={readOnly} profileDirty={profileDirty} busy={busy} run={run} onAccessFailure={error => handleAccessFailure(owner, error)} />

          <div className="mt-2 flex flex-wrap items-end gap-2 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-xs text-slate-500">С</span>
              <input
                type="date"
                value={period.from}
                disabled={busy || readOnly}
                onChange={(event) => setPeriod((prev) => ({ ...prev, from: event.target.value }))}
                className="rounded-lg border border-slate-300 px-2 py-1"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-slate-500">По</span>
              <input
                type="date"
                value={period.to}
                disabled={busy || readOnly}
                onChange={(event) => setPeriod((prev) => ({ ...prev, to: event.target.value }))}
                className="rounded-lg border border-slate-300 px-2 py-1"
              />
            </label>
            <button
              type="button"
              disabled={busy || readOnly || !period.from || !period.to}
              onClick={() =>
                void run(async (isCurrent) => {
                  const previous = statementRequests.current.get(connection.id);
                  const request = previous?.companyId === companyId && previous.from === period.from && previous.to === period.to
                    ? previous : { ...period, companyId, requestId: createClientRequestId() };
                  statementRequests.current.set(connection.id, request);
                  setLastRun(null);
                  const result = verifyStatementRun(await apiService.syncBankConnectionStatements(connection.id, {
                    from: request.from, to: request.to, requestId: request.requestId,
                  }));
                  if (isCurrent() && result.status === 'Success' && statementRequests.current.get(connection.id) === request) {
                    statementRequests.current.delete(connection.id);
                  }
                  if (isCurrent()) setLastRun({ ...result, connectionId: connection.id });
                }, 'Не удалось загрузить выписки.')
              }
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Загрузить выписки по всем счетам
            </button>
          </div>

          {lastRun?.connectionId === connection.id ? (
            <div className="mt-2 text-sm" data-testid="bank-statement-run">
              <p role="status" className="font-medium">
                {lastRun.total === 0
                  ? 'Выписки не загружены. Нет доступных счетов с включённой загрузкой выписок. Проверьте статус и настройки счетов.'
                  : RUN_LABELS[lastRun.status]}
                {lastRun.status === 'Partial' ? ` (${lastRun.succeeded} из ${lastRun.total})` : ''}
              </p>
              <ul className="mt-1 space-y-0.5 text-slate-600">
                {lastRun.accounts.map((item) => (
                  <li key={item.accountId}>
                    Счёт {accountLabel(item.accountId)} — {item.error ? <span className="text-rose-600">{item.error}</span> : `загружено операций: ${item.inserted + item.updated}`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-2 py-1 font-semibold">Счёт</th>
                  <th className="px-2 py-1 font-semibold">Статус</th>
                  <th className="px-2 py-1 font-semibold">По умолчанию</th>
                  <th className="px-2 py-1 font-semibold">Скрыт</th>
                  <th className="px-2 py-1 font-semibold">Выписки</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {connection.accounts.map((account) => {
                  const closed = account.status === 'Closed' || account.status === 'Preliminary';
                  return (
                    <tr key={account.id} className={closed ? 'text-slate-400' : undefined}>
                      <td className="px-2 py-1 font-mono">{account.accountNumber}</td>
                      <td className="px-2 py-1">
                        {ACCOUNT_LABELS[account.status] ?? account.status}
                        {account.status === 'Limited' ? <span className="ml-1 text-xs text-amber-700">(осторожно при разнесении)</span> : null}
                        {account.status === 'NotFoundInBank' ? <span className="ml-1 text-xs text-rose-600">проверьте вручную</span> : null}
                      </td>
                      {(['isDefault', 'isHidden', 'statementsEnabled'] as const).map((field) => (
                        <td key={field} className="px-2 py-1">
                          <input
                            type="checkbox"
                            aria-label={`${field === 'isDefault' ? 'По умолчанию' : field === 'isHidden' ? 'Скрыть счёт' : 'Загружать выписки'} ${account.accountNumber}`}
                            checked={account[field]}
                            disabled={busy || readOnly || (field === 'isDefault' && account.status !== 'Open')}
                            onChange={(event) =>
                              void run(async () => {
                                await apiService.updateBankAccountSettings(account.id, { [field]: event.target.checked });
                              }, 'Не удалось изменить настройки счёта.')
                            }
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {logs?.connectionId === connection.id ? (
            <ul className="mt-2 max-h-40 space-y-0.5 overflow-y-auto text-xs text-slate-600" data-testid="bank-sync-log">
              {logs.items.length === 0 ? <li>Записей пока нет.</li> : null}
              {logs.items.map((item) => (
                <li key={item.id}>
                  {new Date(item.createdAt).toLocaleString('ru-RU')} · {item.kind === 'accounts' ? 'счета' : `выписка ${item.accountId ? accountLabel(item.accountId) : ''}`} ·{' '}
                  {item.result === 'ok' ? `готово (${item.operationsCount})` : <span className="text-rose-600">{item.error ?? 'ошибка'}</span>}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </section>
  );
}
