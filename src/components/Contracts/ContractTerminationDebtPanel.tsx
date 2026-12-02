import { useEffect, useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { apiService } from '../../services/api';
import type { ContractTerminationDebt } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';

type Props = {
  contractId: number;
  draftId: string;
  draftVersion: string;
  settlementRevision: number;
  owner: DocumentDeliveryRead;
  disabled: boolean;
  onKeep: (debt: ContractTerminationDebt) => void;
  onCreateRemainder: (debt: ContractTerminationDebt, dueDate: string) => void;
  onReplaceSchedule: (debt: ContractTerminationDebt, dueDate: string) => void;
};

const money = (value: number) => formatCurrencySmart(value).full;

export function ContractTerminationDebtPanel({
  contractId, draftId, draftVersion, settlementRevision, owner, disabled, onKeep, onCreateRemainder, onReplaceSchedule,
}: Props) {
  const [plan, setPlan] = useState<ContractTerminationDebt>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [dueDate, setDueDate] = useState('');
  const [scheduleDueDate, setScheduleDueDate] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && owner.isCurrent();
    void apiService.getContractTerminationDebt(contractId, draftId, draftVersion, controller.signal).then(result => {
      if (!current()) return;
      setPlan(result);
      setError('');
    }).catch(failure => {
      if (current()) setError(extractDisplayErrorMessage(failure, 'Не удалось сверить остаток долга.'));
    });
    return () => controller.abort();
  }, [attempt, contractId, draftId, draftVersion, owner, settlementRevision]);

  return (
    <section className="space-y-2 border-t border-slate-200 pt-2" aria-label="Выверка задолженности">
      {error ? <p role="alert">{error}</p> : null}
      {plan ? <>
        <p>Долг по выполненным работам {money(plan.debt)}. Осталось к оплате по действующим счетам {money(plan.outstanding)}.</p>
        {plan.reconciliationBalance !== plan.debt ? <p>Сальдо акта сверки {money(plan.reconciliationBalance)}.</p> : null}
        {plan.shortfall > 0 ? <p>Действующими платежами не покрыто {money(plan.shortfall)}.</p> : null}
        {plan.excess > 0 ? <p>График превышает долг на {money(plan.excess)}.</p> : null}
        {plan.invoices.length ? <details>
          <summary className="cursor-pointer text-blue-700">Счета и взносы к оплате</summary>
          <ul className="max-h-56 space-y-2 overflow-auto pt-1">
            {plan.invoices.map(invoice => <li key={invoice.paymentId}>
              <a href={'/invoices/' + invoice.paymentId} target="_blank" rel="noreferrer"
                className="font-medium text-blue-700 underline">Счёт №{invoice.number ?? invoice.paymentId}</a>
              <span> · оплачено {money(invoice.paidAmount)} · остаток {money(invoice.outstandingAmount)}</span>
              {invoice.installments.length ? <ul className="ml-3 mt-1 space-y-1">
                {invoice.installments.map(line => <li key={line.paymentId}>
                  {toRuDate(line.dueDate)} · оплачено {money(line.paidAmount)} · остаток {money(line.outstandingAmount)}
                </li>)}
              </ul> : <span> · срок {toRuDate(invoice.dueDate)}</span>}
            </li>)}
          </ul>
        </details> : null}
        <p role="status">{plan.message}</p>
        {plan.remainderOffer && !error ? <div className="grid justify-items-start gap-2">
          <p>Основание: <a href={'/acts/' + plan.remainderOffer.basisActId} target="_blank" rel="noreferrer"
            className="text-blue-700 underline">акт №{plan.remainderOffer.basisActNumber}</a>.</p>
          <label className="grid gap-1">Срок оплаты
            <input type="date" value={dueDate} min={plan.remainderOffer.issueDate} disabled={disabled}
              className="rounded border border-slate-300 p-1" onChange={event => setDueDate(event.target.value)} />
          </label>
          <button type="button" disabled={disabled || dueDate < plan.remainderOffer.issueDate}
            className="font-medium text-blue-700 underline disabled:opacity-50" onClick={() => onCreateRemainder(plan, dueDate)}>
            Создать счёт на {money(plan.remainderOffer.amount)}
          </button>
        </div> : null}
        {plan.remainderInvoice ? <p>
          <a href={'/invoices/' + plan.remainderInvoice.paymentId} target="_blank" rel="noreferrer"
            className="font-medium text-blue-700 underline">Счёт на остаток №{plan.remainderInvoice.number}</a>
          {' · '}{money(plan.remainderInvoice.amount)} · срок {toRuDate(plan.remainderInvoice.dueDate)}
        </p> : null}
        {plan.scheduleOffer && !error ? <div className="grid justify-items-start gap-2">
          <p>CRM отменит неоплаченные взносы по счёту №{plan.scheduleOffer.number}
            {' ('}{plan.scheduleOffer.unpaidCount}{' шт.)'} и создаст один платёж на {money(plan.scheduleOffer.amount)}.
            Оплаченные взносы сохранятся в истории.</p>
          <label className="grid gap-1">Срок нового платежа
            <input type="date" value={scheduleDueDate} min={plan.scheduleOffer.earliestDueDate} disabled={disabled}
              className="rounded border border-slate-300 p-1" onChange={event => setScheduleDueDate(event.target.value)} />
          </label>
          <button type="button" disabled={disabled || scheduleDueDate < plan.scheduleOffer.earliestDueDate}
            className="font-medium text-blue-700 underline disabled:opacity-50"
            onClick={() => onReplaceSchedule(plan, scheduleDueDate)}>Заменить график одним платежом</button>
        </div> : null}
        {plan.scheduleReplacement ? <p>
          <a href={'/invoices/' + plan.scheduleReplacement.invoicePaymentId} target="_blank" rel="noreferrer"
            className="font-medium text-blue-700 underline">Новый график по счёту</a>
          {' · '}{money(plan.scheduleReplacement.amount)} · срок {toRuDate(plan.scheduleReplacement.dueDate)}
        </p> : null}
        {plan.version && !error ? <button type="button" disabled={disabled} className="font-medium text-blue-700 underline disabled:opacity-50"
          onClick={() => onKeep(plan)}>Оставить действующие платежи к оплате</button> : null}
      </> : !error ? <p role="status">Сверяем задолженность и действующие платежи…</p> : null}
      {error || plan && !plan.confirmedAtUtc ? <button type="button" disabled={disabled} className="text-blue-700 underline"
        onClick={() => { setPlan(undefined); setError(''); setAttempt(previous => previous + 1); }}>Обновить выверку долга</button> : null}
    </section>
  );
}
