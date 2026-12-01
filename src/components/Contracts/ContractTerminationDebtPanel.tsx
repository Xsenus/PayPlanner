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
};

const money = (value: number) => formatCurrencySmart(value).full;

export function ContractTerminationDebtPanel({ contractId, draftId, draftVersion, settlementRevision, owner, disabled, onKeep }: Props) {
  const [plan, setPlan] = useState<ContractTerminationDebt>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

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
        {plan.version && !error ? <button type="button" disabled={disabled} className="font-medium text-blue-700 underline disabled:opacity-50"
          onClick={() => onKeep(plan)}>Оставить действующие платежи к оплате</button> : null}
      </> : !error ? <p role="status">Сверяем задолженность и действующие платежи…</p> : null}
      {error || plan && !plan.confirmedAtUtc ? <button type="button" disabled={disabled} className="text-blue-700 underline"
        onClick={() => { setPlan(undefined); setError(''); setAttempt(previous => previous + 1); }}>Обновить выверку долга</button> : null}
    </section>
  );
}
