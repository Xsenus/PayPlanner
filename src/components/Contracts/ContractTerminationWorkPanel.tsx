import { useEffect, useRef, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type {
  ContractTerminationDebt, ContractTerminationWorkCalculation, ContractTerminationWorkDisputeMutation, ContractTerminationWorkMode,
  ContractTerminationWorkResult, ContractTerminationWorkReview, SavedContractTerminationDraft,
} from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { ContractTerminationWorkDisputePanel } from './ContractTerminationWorkDisputePanel';
import { ContractTerminationDebtPanel } from './ContractTerminationDebtPanel';
import { ContractTerminationRefundPanel } from './ContractTerminationRefundPanel';
import { ContractTerminationBalanceCreditPanel } from './ContractTerminationBalanceCreditPanel';

type Props = {
  contractId: number;
  draftId: string;
  draftVersion: string;
  settlementRevision: number;
  owner: DocumentDeliveryRead;
  disabled: boolean;
  debtLocked: boolean;
  overpaymentChoice: 'refund' | 'balance' | 'offset' | 'split';
  onOverpaymentChoice: (choice: 'refund' | 'balance' | 'offset' | 'split') => void;
  onConfirmed: (version: string, step?: SavedContractTerminationDraft['step']) => void;
  onWorkingChanged: (working: boolean) => void;
};
type Row = {
  key: number;
  taskId?: number;
  description: string;
  quantity: string;
  unit: string;
  rate: string;
  hourly: boolean;
  selected: boolean;
  serviceId?: number;
};

const fieldStyle = 'min-w-0 rounded border border-slate-300 px-2 py-1 text-sm disabled:opacity-60';
const blankRow = (key: number): Row => ({ key, description: '', quantity: '1', unit: 'шт', rate: '', hourly: false, selected: true });
const money = (value: number) => formatCurrencySmart(value).full;
const parseNumber = (value: string) => Number(value.trim().replace(',', '.'));
const hourlyUnit = (unit: string) => ['час', 'ч', 'ч.'].includes(unit.trim().toLowerCase());
const modes: Array<{ value: ContractTerminationWorkMode; label: string }> = [
  { value: 'all', label: 'Все подтверждённые задачи' },
  { value: 'selected', label: 'Изменить перечень' },
  { value: 'none', label: 'Работ не было' },
];

function workState(source: ContractTerminationWorkReview) {
  const savedByTask = new Map(source.saved?.lines.filter(line => line.taskId != null).map(line => [line.taskId, line]));
  const rows = source.tasks.filter(task => task.canInclude).map(task => {
    const saved = savedByTask.get(task.id);
    return {
      ...blankRow(task.id), taskId: task.id, description: task.title, rate: saved ? String(saved.rate) : '',
      quantity: saved && saved.workSeconds == null ? String(saved.quantity) : '1',
      unit: saved?.unit ?? 'шт', hourly: task.hasCompleteTime && saved?.workSeconds != null,
      selected: !source.saved || source.saved.mode === 'all' || Boolean(saved),
      serviceId: saved?.serviceId ?? undefined,
    };
  });
  const manual = source.saved?.lines.filter(line => line.taskId == null) ?? [];
  return [...rows, ...manual.map((line, index) => ({
    ...blankRow(-1 - index), description: line.description, rate: String(line.rate), unit: line.unit,
    quantity: String(line.quantity), serviceId: line.serviceId ?? undefined,
  }))];
}

export function ContractTerminationWorkPanel({ contractId, draftId, draftVersion, settlementRevision, owner, disabled, debtLocked,
  overpaymentChoice, onOverpaymentChoice, onConfirmed, onWorkingChanged }: Props) {
  const [source, setSource] = useState<ContractTerminationWorkReview>();
  const [rows, setRows] = useState<Row[]>([]);
  const [mode, setMode] = useState<ContractTerminationWorkMode>('all');
  const [note, setNote] = useState('');
  const [rateFor, setRateFor] = useState<number>();
  const [preview, setPreview] = useState<{ result: ContractTerminationWorkResult; request: ContractTerminationWorkCalculation }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [debtReload, setDebtReload] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const manualKey = useRef(-1);

  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationWork(contractId, draftId, draftVersion, controller.signal).then(result => {
      if (!current()) return;
      const nextRows = workState(result);
      setRows(nextRows);
      manualKey.current = Math.min(0, ...nextRows.map(row => row.key)) - 1;
      setMode(result.saved?.mode ?? 'all');
      setNote(result.saved?.decisionNote ?? '');
      setSource(result);
      setError('');
    }).catch(failure => {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось загрузить работы по договору.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, draftId, draftVersion, owner]);
  useEffect(() => () => {
    pending.current?.abort();
    onWorkingChanged(false);
  }, [onWorkingChanged]);

  const selectedRows = rows.filter(row => mode === 'all' ? row.taskId !== undefined : row.selected);
  const entered = mode === 'none' || selectedRows.length > 0 && selectedRows.every(row =>
    Number.isFinite(parseNumber(row.rate)) && parseNumber(row.rate) > 0
    && (row.hourly || Number.isFinite(parseNumber(row.quantity)) && parseNumber(row.quantity) > 0)
    && (row.taskId || row.description.trim()));
  const canEstimate = Boolean(entered && (mode === 'all' || note.trim()));

  const edit = (key: number, change: Partial<Row>) => {
    setRows(previous => previous.map(row => row.key === key ? { ...row, ...change } : row));
    setPreview(undefined);
  };

  const submit = async (fallback: string, action: (signal: AbortSignal, current: () => boolean) => Promise<void>) => {
    if (pending.current || disabled || !owner.isCurrent()) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => !controller.signal.aborted && owner.isCurrent();
    setBusy(true);
    onWorkingChanged(true);
    setError('');
    try {
      await action(controller.signal, current);
    } catch (failure) {
      if (current()) setError(extractDisplayErrorMessage(failure, fallback));
    } finally {
      if (pending.current === controller) pending.current = null;
      if (current()) {
        setBusy(false);
        onWorkingChanged(false);
      }
    }
  };

  const calculate = (confirm: boolean) => {
    if (!source || (confirm ? !preview : !canEstimate)) return;
    const request: ContractTerminationWorkCalculation = confirm && preview ? preview.request : {
      draftId, draftVersion, version: source.version, mode, decisionNote: note.trim(),
      lines: mode === 'none' ? [] : selectedRows.map(row => ({
        taskId: row.taskId, description: row.taskId ? undefined : row.description.trim(), unit: row.unit,
        quantity: row.hourly ? 1 : parseNumber(row.quantity), rate: parseNumber(row.rate),
        useRecordedTime: row.hourly, serviceId: row.serviceId,
      })),
    };
    return submit('Не удалось рассчитать работы.', async (signal, current) => {
      const response = await apiService.calculateContractTerminationWork(contractId, request, signal);
      if (!current()) return;
      if (confirm) {
        if (!response.draftVersion || response.draftVersion === draftVersion || !response.result.confirmedAtUtc)
          throw new Error('CRM не подтвердила сохранение расчёта.');
        onConfirmed(response.draftVersion);
      } else {
        if (!response.resultVersion) throw new Error('CRM не вернула подтверждаемый итог расчёта.');
        setPreview({ result: response.result, request: { ...request, resultVersion: response.resultVersion } });
      }
    });
  };

  const prepareAct = (version: string) => submit('Не удалось подготовить акт оказанных услуг.', async (signal, current) => {
    const serviceAct = await apiService.createContractTerminationServiceAct(contractId, draftId, draftVersion, version, signal);
    if (current()) setSource(previous => previous ? { ...previous, serviceAct } : previous);
  });

  const changeDispute = (message: string, action: (signal: AbortSignal) => Promise<ContractTerminationWorkDisputeMutation>) =>
    submit(message, async (signal, current) => {
      const result = await action(signal);
      if (!current()) return;
      if (result.draftVersion !== draftVersion) onConfirmed(result.draftVersion, result.dispute.resolvedAtUtc ? 'Conditions' : 'WorkDispute');
      else setSource(previous => previous ? { ...previous, dispute: result.dispute } : previous);
    });

  const keepDebt = (debt: ContractTerminationDebt) => submit('Не удалось сохранить решение по долгу.', async (signal, current) => {
    if (!debt.version || !debt.reconciliationVersionId) return;
    const result = await apiService.keepContractTerminationDebt(contractId, {
      draftId, draftVersion, reconciliationVersionId: debt.reconciliationVersionId,
      signatureExceptionId: debt.signatureExceptionId, version: debt.version,
    }, signal);
    if (!current()) return;
    if (!result.confirmedAtUtc || !result.draftVersion) throw new Error('CRM не подтвердила решение по долгу.');
    onConfirmed(result.draftVersion);
  });

  const createRemainderInvoice = (debt: ContractTerminationDebt, dueDate: string) =>
    submit('Не удалось создать счёт на остаток.', async (signal, current) => {
      if (!debt.remainderOffer || !debt.reconciliationVersionId) return;
      const invoice = await apiService.createContractTerminationRemainderInvoice(contractId, {
        draftId, draftVersion, reconciliationVersionId: debt.reconciliationVersionId,
        signatureExceptionId: debt.signatureExceptionId, version: debt.remainderOffer.version, dueDate,
      }, signal);
      if (!current()) return;
      if (invoice.paymentId <= 0) throw new Error('CRM не подтвердила создание счёта.');
      setDebtReload(value => value + 1);
    });

  const replaceSchedule = (debt: ContractTerminationDebt, dueDate: string) =>
    submit('Не удалось заменить график.', async (signal, current) => {
      if (!debt.scheduleOffer || !debt.reconciliationVersionId) return;
      const result = await apiService.replaceContractTerminationSchedule(contractId, {
        draftId, draftVersion, reconciliationVersionId: debt.reconciliationVersionId,
        signatureExceptionId: debt.signatureExceptionId, version: debt.scheduleOffer.version, dueDate,
      }, signal);
      if (!current()) return;
      if (result.paymentId <= 0 || !result.draftVersion) throw new Error('CRM не подтвердила замену графика.');
      onConfirmed(result.draftVersion);
    });

  const locked = disabled || busy;
  const display = preview?.result ?? source?.saved;
  const taskById = new Map(source?.tasks.map(task => [task.id, task]));

  return (
    <section aria-label="Расчёт фактически оказанных услуг" className="space-y-2 rounded border border-slate-200 p-2 text-sm">
      {error ? <div className="space-y-1">
        <p role="alert" className="text-red-700">{error}</p>
        <button type="button" disabled={locked} className="text-blue-700 underline"
          onClick={() => { setError(''); setPreview(undefined); setSource(undefined); setAttempt(value => value + 1); }}>
          Обновить список работ
        </button>
      </div> : null}
      {!source && !error ? <p role="status">Загружаем задачи и оплаты…</p> : null}
      {source ? <>
        <p>На {toRuDate(source.date)} оплачено с учётом возвратов и зачётов {money(source.paidTotal)}.</p>
        {source.tasks.length ? <details>
          <summary className="cursor-pointer text-blue-700">Задачи по договору</summary>
          <ul className="max-h-48 space-y-1 overflow-auto py-1">
            {source.tasks.map(task => <li key={task.id} className="border-b border-slate-100 py-1">
              <span className="font-medium">{task.title}</span> {' · '}
              <span>{task.canInclude ? 'Выполнена на дату расчёта' : task.reviewNote ?? (task.status === 'cancelled' ? 'Отменена' : 'Не завершена')}</span>
              {task.completedOn ? <span> {' · '}{toRuDate(task.completedOn)}</span> : null}
              {task.caseTitle ? <span> {' · '}{task.caseTitle}</span> : null}
            </li>)}
          </ul>
        </details> : <p>По договору нет доступных задач на выбранную дату.</p>}
        <label className="grid gap-1">Как определить объём работ
          <select className={fieldStyle} value={mode} disabled={locked}
            onChange={event => { setMode(event.target.value as ContractTerminationWorkMode); setPreview(undefined); }}>
            {modes.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        {mode !== 'all' ? <label className="grid gap-1">Основание расчёта
          <textarea className={fieldStyle} value={note} rows={2} maxLength={1000} disabled={locked}
            onChange={event => { setNote(event.target.value); setPreview(undefined); }} />
        </label> : null}
        {mode !== 'none' ? <div className="space-y-2">
          <p>Проверьте цены по договору и прайсу. Для почасовой работы выберите фактическое время задачи.</p>
          {rows.filter(row => mode !== 'all' || row.taskId !== undefined).map(row => {
            const task = row.taskId ? taskById.get(row.taskId) : undefined;
            const editable = !locked && (mode === 'all' || row.selected);
            return <div key={row.key} className="space-y-1 rounded border border-slate-200 p-2">
              <div className="flex flex-wrap items-center gap-2">
                {task ? <label className="flex items-center gap-2">
                  {mode === 'selected' ? <SystemCheckbox checked={row.selected} disabled={locked}
                    onChange={event => edit(row.key, { selected: event.target.checked })} /> : null}
                  <span className="font-medium">{task.title}</span>
                </label> : <>
                  <input aria-label="Название работы" placeholder="Название работы" maxLength={500} value={row.description}
                    disabled={!editable} className={fieldStyle} onChange={event => edit(row.key, { description: event.target.value })} />
                  <button type="button" className="text-slate-700 underline" disabled={locked} onClick={() => {
                    setRows(previous => previous.filter(item => item.key !== row.key));
                    setPreview(undefined);
                  }}>Убрать работу</button>
                </>}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                {task?.hasCompleteTime ? <label className="flex items-center gap-1">
                  <SystemCheckbox checked={row.hourly} disabled={!editable}
                    onChange={event => edit(row.key, { hourly: event.target.checked, serviceId: undefined })} />
                  По времени ({(task.workSeconds / 3600).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ч)
                </label> : null}
                {!row.hourly ? <>
                  <label className="grid gap-1">Количество
                    <input inputMode="decimal" value={row.quantity} className={`${fieldStyle} w-20`} disabled={!editable}
                      onChange={event => edit(row.key, { quantity: event.target.value })} />
                  </label>
                  <label className="grid gap-1">Единица
                    <input value={row.unit} maxLength={32} className={`${fieldStyle} w-24`} disabled={!editable}
                      onChange={event => edit(row.key, { unit: event.target.value, serviceId: undefined })} />
                  </label>
                </> : null}
                <label className="grid gap-1">{row.hourly ? 'Ставка за час, ₽' : 'Цена за единицу, ₽'}
                  <input inputMode="decimal" value={row.rate} className={`${fieldStyle} w-32`} disabled={!editable}
                    onChange={event => edit(row.key, { rate: event.target.value, serviceId: undefined })} />
                </label>
                {source.tariffs.length ? <button type="button" disabled={!editable} className="pb-1 text-blue-700 underline"
                  onClick={() => setRateFor(current => current === row.key ? undefined : row.key)}>Выбрать тариф</button> : null}
              </div>
              {rateFor === row.key ? <label className="grid gap-1">Тариф из прайса
                <select className={fieldStyle} value={row.serviceId ?? ''} disabled={!editable} onChange={event => {
                  const service = source.tariffs.find(tariff => tariff.id === Number(event.target.value));
                  if (!service) return;
                  edit(row.key, { serviceId: service.id, rate: String(service.price), unit: service.unit,
                    hourly: Boolean(task?.hasCompleteTime && hourlyUnit(service.unit)) });
                  setRateFor(undefined);
                }}>
                  <option value="">Выберите услугу</option>
                  {source.tariffs.map(tariff => <option key={tariff.id} value={tariff.id}>
                    {tariff.name} · {money(tariff.price)} / {tariff.unit}
                  </option>)}
                </select>
              </label> : null}
            </div>;
          })}
          {mode === 'selected' ? <button type="button" disabled={locked} className="text-blue-700 underline"
            onClick={() => {
              const key = manualKey.current--;
              setRows(previous => [...previous, blankRow(key)]);
              setPreview(undefined);
            }}>
            Добавить работу вручную
          </button> : null}
        </div> : null}
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-50" disabled={locked || !canEstimate}
          onClick={() => void calculate(false)}>{busy ? 'Проверяем данные…' : 'Рассчитать стоимость работ'}</button>
        {display ? <div className="space-y-2 border-t border-slate-200 pt-2" aria-label="Итог расчёта работ">
          <p className="font-medium">{preview ? 'Расчёт к подтверждению' : source.needsReview ? 'Сохранённый расчёт требует проверки' : 'Расчёт подтверждён'}</p>
          {display.lines.length ? <ul className="max-h-48 space-y-1 overflow-auto">
            {display.lines.map((line, index) => <li key={line.taskId ?? -index - 1}>{line.description} · {money(line.amount)}</li>)}
          </ul> : null}
          <p>Стоимость работ {money(display.workTotal)}. Оплачено {money(display.paidTotal)}.</p>
          <p>{display.settlement === 'balanced' ? 'Расчёты сходятся.'
            : `${display.settlement === 'debt' ? 'Долг клиента' : 'Переплата клиента'} ${money(Math.abs(display.difference))}.`}</p>
          {preview ? <button type="button" disabled={locked} className="font-medium text-blue-700 underline"
            onClick={() => void calculate(true)}>Подтвердить расчёт</button> : null}
        </div> : null}
        {!preview && !source.needsReview && source.serviceAct && (!source.dispute || source.dispute.resolvedAtUtc)
          ? <div className="space-y-1 border-t border-slate-200 pt-2">
          <p>{source.serviceAct.message}</p>
          {source.serviceAct.state === 'available' && source.serviceAct.invoiceNumber
            ? <p>Акт будет связан со счётом №{source.serviceAct.invoiceNumber}.</p> : null}
          {source.serviceAct.version ? <button type="button" disabled={locked} className="font-medium text-blue-700 underline disabled:opacity-50"
            onClick={() => { if (source.serviceAct?.version) void prepareAct(source.serviceAct.version); }}>
            Подготовить акт оказанных услуг
          </button> : null}
          {source.serviceAct.actId ? <a href={`/acts/${source.serviceAct.actId}`} target="_blank" rel="noreferrer"
            className="font-medium text-blue-700 underline">Открыть акт №{source.serviceAct.number}</a> : null}
        </div> : null}
        {source.saved || source.dispute ? <ContractTerminationWorkDisputePanel contractId={contractId} draftId={draftId}
          draftVersion={draftVersion} owner={owner} dispute={source.dispute} canReview={Boolean(source.saved?.confirmedAtUtc && !source.needsReview && !preview)}
          disabled={locked} onRefresh={() => setAttempt(value => value + 1)} submit={changeDispute} /> : null}
          {source.saved?.settlement === 'overpayment' && !preview && !source.needsReview && (!source.dispute || source.dispute.resolvedAtUtc)
            ? <div className="space-y-2">
              <div className="flex flex-wrap gap-3" role="group" aria-label="Как оформить переплату">
                <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={locked}
                  aria-pressed={overpaymentChoice === 'refund'} onClick={() => onOverpaymentChoice('refund')}>Вернуть деньгами</button>
                <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={locked}
                  aria-pressed={overpaymentChoice === 'balance'} onClick={() => onOverpaymentChoice('balance')}>Зачислить на баланс клиента</button>
                <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={locked}
                  aria-pressed={overpaymentChoice === 'offset'} onClick={() => onOverpaymentChoice('offset')}>Зачесть по другому договору</button>
                <button type="button" className="text-blue-700 underline disabled:opacity-50" disabled={locked}
                  aria-pressed={overpaymentChoice === 'split'} onClick={() => onOverpaymentChoice('split')}>Вернуть часть переплаты</button>
              </div>
              {overpaymentChoice === 'refund' || overpaymentChoice === 'split'
                ? <ContractTerminationRefundPanel key={overpaymentChoice} mode={overpaymentChoice} contractId={contractId} owner={owner}
              revision={draftVersion + ':' + settlementRevision} disabled={locked}
              onRequest={input => void submit('Не удалось назначить возврат.', async (signal, current) => {
                const refund = await apiService.requestContractTerminationRefund(contractId, { ...input, draftId, draftVersion }, signal);
                if (!current()) return;
                if (!refund.draftVersion || refund.taskId <= 0) throw new Error('CRM не подтвердила задачу возврата.');
                onConfirmed(refund.draftVersion);
                })} /> : <ContractTerminationBalanceCreditPanel key={overpaymentChoice} mode={overpaymentChoice}
                contractId={contractId} owner={owner}
                revision={draftVersion + ':' + settlementRevision} disabled={locked}
                onPrepare={input => void submit('Не удалось сохранить выбранное распоряжение переплатой.', async (signal, current) => {
                  const credit = await apiService.prepareContractTerminationBalanceCredit(contractId, { ...input, draftId, draftVersion }, signal);
                  if (!current()) return;
                  if (!credit.draftVersion || credit.amount <= 0) throw new Error('CRM не подтвердила зачисление при закрытии.');
                  onConfirmed(credit.draftVersion);
                })} />}
            </div>
          : null}
        {source.saved?.settlement === 'debt' && !preview && !source.needsReview && (!source.dispute || source.dispute.resolvedAtUtc)
          ? <ContractTerminationDebtPanel key={debtReload + ':' + settlementRevision} contractId={contractId} draftId={draftId} draftVersion={draftVersion}
            settlementRevision={settlementRevision} owner={owner} disabled={locked || debtLocked} onKeep={debt => void keepDebt(debt)}
            onCreateRemainder={(debt, dueDate) => void createRemainderInvoice(debt, dueDate)}
            onReplaceSchedule={(debt, dueDate) => void replaceSchedule(debt, dueDate)} />
          : null}
      </> : null}
    </section>
  );
}
