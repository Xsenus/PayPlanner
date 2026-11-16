import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type { MoneyOperation } from '../../types';
import { extractDisplayErrorMessage, isUncertainSaveOutcome } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { formatMoneyOperationDate } from './moneyOperationFormatters';

function operationLabel(operation: MoneyOperation, timeZoneId: string | null | undefined) {
  const currency = operation.currency?.trim().toUpperCase();
  const amount = currency && /^[A-Z]{3}$/.test(currency)
    ? formatCurrencySmart(operation.amount, { currency }).full : String(operation.amount);
  return [`№ ${operation.id}`, formatMoneyOperationDate(operation.date, timeZoneId), operation.moneyAccountName || operation.accountName,
    amount, operation.paymentOrderNumber, operation.counterpartyName, operation.purpose].filter(Boolean).join(' · ');
}

function isConfirmedCounterpart(operation: MoneyOperation, candidate: MoneyOperation | undefined) {
  if (!candidate || !Number.isSafeInteger(candidate.id) || candidate.id <= 0 || candidate.id === operation.id) return false;
  return candidate.isInternalTransfer === true
    && ((operation.direction === 'Income' && candidate.direction === 'Expense')
      || (operation.direction === 'Expense' && candidate.direction === 'Income'));
}

async function confirmTransferChange(operation: MoneyOperation, candidate: MoneyOperation, unlink: boolean, signal: AbortSignal) {
  if (unlink) {
    const [original, other] = await Promise.all([
      apiService.getMoneyOperation(operation.id, signal),
      apiService.getMoneyOperation(candidate.id, signal),
    ]);
    return original?.id === operation.id && original.isInternalTransfer === false
      && other?.id === candidate.id && other.isInternalTransfer === false;
  }

  const pair = await apiService.getConfirmedMoneyTransferPair(operation.id, signal);
  return Array.isArray(pair) && pair.length === 1 && pair[0]?.id === candidate.id
    && pair[0].direction === candidate.direction && isConfirmedCounterpart(operation, pair[0]);
}

export function MoneyTransferPairDialog({ operation, onClose, onSaved }: {
  operation: MoneyOperation;
  onClose: (resultUnconfirmed: boolean) => void;
  onSaved: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const timeZoneId = useUserTimeZone();
  const closeRef = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(false);
  const saveRead = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [candidateInput, setCandidateInput] = useState('');
  const [lookup, setLookup] = useState({ candidateId: undefined as number | undefined });
  const [loaded, setLoaded] = useState<{ lookup: typeof lookup; items: MoneyOperation[] } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [unconfirmedCandidate, setUnconfirmedCandidate] = useState<MoneyOperation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unlink = Boolean(operation.isInternalTransfer);
  const candidates = loaded?.lookup === lookup ? loaded.items : null;
  const candidate = unlink ? candidates?.[0] : candidates?.find(item => item.id === selectedId);
  const close = () => { if (!savingRef.current) onClose(unconfirmedCandidate !== null); };
  const onKeyDown = useModalFocusTrap(dialogRef, true, close, closeRef);

  useEffect(() => () => {
    saveRead.current?.abort();
    saveRead.current = null;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = unlink ? apiService.getConfirmedMoneyTransferPair(operation.id, controller.signal)
      : apiService.getMoneyTransferCandidates(operation.id, lookup.candidateId, controller.signal);
    void load.then(items => {
      if (controller.signal.aborted) return;
      if (unlink && (!Array.isArray(items) || items.length > 1
        || (items.length === 1 && !isConfirmedCounterpart(operation, items[0])))) {
        throw new Error('Не удалось подтвердить вторую сторону перевода.');
      }
      setLoaded({ lookup, items });
    }).catch(cause => {
      if (!controller.signal.aborted) setError(extractDisplayErrorMessage(cause, 'Не удалось загрузить операции.'));
    });
    return () => controller.abort();
  }, [operation, lookup, unlink]);

  const runTransferAction = async (target: MoneyOperation, checkOnly: boolean) => {
    if (savingRef.current) return;
    const request = new AbortController();
    saveRead.current = request;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      if (!checkOnly) {
        const [expenseId, incomeId] = operation.direction === 'Expense'
          ? [operation.id, target.id] : [target.id, operation.id];
        try {
          await apiService.changeMoneyTransferPair(expenseId, incomeId, unlink);
          if (!request.signal.aborted) onSaved();
          return;
        } catch (cause) {
          if (request.signal.aborted) return;
          if (!isUncertainSaveOutcome(cause)) throw cause;
          setUnconfirmedCandidate(target);
        }
      }

      const timeout = window.setTimeout(() => request.abort(), 8000);
      const confirmed = await confirmTransferChange(operation, target, unlink, request.signal).catch(() => false)
        .finally(() => window.clearTimeout(timeout));
      if (confirmed && !request.signal.aborted) {
        onSaved();
      } else if (saveRead.current === request) {
        setError('Не удалось подтвердить изменение перевода. Повторите проверку связи.');
      }
    } catch (cause) {
      if (saveRead.current === request) setError(extractDisplayErrorMessage(cause, 'Не удалось сохранить изменение.'));
    } finally {
      if (saveRead.current === request) {
        saveRead.current = null;
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const title = unlink ? 'Подтверждённый внутренний перевод' : 'Подтвердить внутренний перевод';
  const candidateId = Number(candidateInput);
  return createPortal(
    <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-900/40 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
        <p className="mt-2 text-sm text-slate-700">{operationLabel(operation, timeZoneId)}</p>
        <p className="mt-2 text-sm text-slate-600">
          {unlink ? 'После снятия подтверждения обе операции снова будут входить в обороты.'
            : 'Сверьте выписку и выберите вторую сторону перевода. Обе операции останутся в журнале и остатках счетов.'}
        </p>
        {!unlink && (
          <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => {
            event.preventDefault();
            if (savingRef.current || unconfirmedCandidate) return;
            setError(null);
            setSelectedId(null);
            setLookup({ candidateId: candidateInput.trim() ? candidateId : undefined });
          }}>
            <label className="grid gap-1 text-sm">
              ID второй операции
              <input type="number" min={1} max={2147483647} value={candidateInput} onChange={event => setCandidateInput(event.target.value)}
                disabled={saving || unconfirmedCandidate !== null} className="rounded border border-slate-300 px-2 py-1" />
            </label>
            <button type="submit" disabled={saving || unconfirmedCandidate !== null} className="rounded border border-slate-300 px-3 py-1 text-sm">
              Найти
            </button>
          </form>
        )}
        {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
        {unlink && candidates === null && error && <button type="button"
          className="mt-2 text-sm font-semibold text-indigo-700 underline" onClick={() => {
            setError(null);
            setLookup(previous => ({ ...previous }));
          }}>Обновить данные перевода</button>}
        {candidates === null && !error && <p className="mt-3 text-sm" role="status">Загрузка операций…</p>}
        {candidates?.length === 0 && <p className="mt-3 text-sm text-slate-600">
          {unlink ? 'Подтверждённая пара недоступна. Проверьте актуальные данные в журнале или выписке.' : 'Подходящих операций не найдено. Если известен ID второй операции, укажите его в поиске.'}
        </p>}
        {!!candidates?.length && (
          unlink ? <p className="mt-3 text-sm text-slate-700">{operationLabel(candidates[0], timeZoneId)}</p> : (
            <fieldset className="mt-3 space-y-1" disabled={saving || unconfirmedCandidate !== null}>
              <legend className="text-sm font-medium text-slate-800">
                {lookup.candidateId ? 'Найденная операция' : 'Ближайшие операции за две недели до и после'}
              </legend>
              {candidates.map(item => (
                <label key={item.id} className="flex items-baseline gap-2 rounded border border-slate-200 px-2 py-1 text-sm">
                  <input type="radio" name="transfer-candidate" checked={selectedId === item.id}
                    onChange={() => setSelectedId(item.id)} />
                  <span className="min-w-0 break-words">{operationLabel(item, timeZoneId)}</span>
                </label>
              ))}
            </fieldset>
          )
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button ref={closeRef} type="button" disabled={saving} onClick={close} className="rounded border border-slate-300 px-3 py-2 text-sm">
            Закрыть
          </button>
          <button type="button" disabled={!(unconfirmedCandidate ?? candidate) || saving} onClick={() => {
            const target = unconfirmedCandidate ?? candidate;
            if (target) void runTransferAction(target, unconfirmedCandidate !== null);
          }}
            className="rounded bg-indigo-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
            {unconfirmedCandidate ? (saving ? 'Проверяем связь…' : 'Проверить связь') : unlink ? 'Снять подтверждение' : 'Подтвердить'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
