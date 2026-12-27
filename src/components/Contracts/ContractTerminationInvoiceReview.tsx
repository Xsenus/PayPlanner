import { useState } from 'react';
import type { DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import type { ContractTerminationInstallmentDecision, ContractTerminationInvoice, PaymentStatus } from '../../types';
import { hasOpenTerminationInstallments } from '../../utils/contracts';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { ContractTerminationSettlementPreview } from './ContractTerminationSettlementPreview';

const statusLabels: Record<PaymentStatus, string> = {
  Pending: 'Ожидает оплаты',
  Completed: 'Оплачено',
  Overdue: 'Просрочено',
  Processing: 'Частично оплачено',
  Cancelled: 'Отменено',
};

const money = (value: number) => formatCurrencySmart(value).full;

const actionLabels: Record<ContractTerminationInstallmentDecision['action'], string> = {
  CancelRemaining: 'Аннулировать оставшиеся взносы',
  Suspend: 'Приостановить график',
  KeepActive: 'Оставить график активным',
};

type Props = {
  invoices: ContractTerminationInvoice[];
  decisions: ContractTerminationInstallmentDecision[];
  onDecisionChange?: (paymentId: number, action: ContractTerminationInstallmentDecision['action'] | '') => void;
  onSuspend?: (paymentId: number) => void;
  onResume?: (paymentId: number, suspensionId: string) => void;
  onPostReversal?: (paymentId: number, version: string) => void;
  settlementReview: { contractId: number; reviewedVersion: string; owner: DocumentDeliveryRead; onRefresh: () => void };
};

export function ContractTerminationInvoiceReview({ invoices, decisions, onDecisionChange, onSuspend, onResume, onPostReversal, settlementReview }: Props) {
  const [reviewedPaymentId, setReviewedPaymentId] = useState<number>();
  const actions = new Map(decisions.map(item => [item.paymentId, item.action]));
  return (
    <details className="rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">Счета и графики оплаты</summary>
      <div className="mt-2 divide-y divide-slate-200">
        {invoices.map(invoice => (
          <section key={invoice.paymentId} className="space-y-2 py-2">
            <h3 className="font-medium">{invoice.number ? `Счёт № ${invoice.number}` : 'Счёт без номера'} от {toRuDate(invoice.date)}</h3>
            <dl className="flex flex-wrap gap-x-4 gap-y-1">
              <div><dt className="inline text-slate-600">Сумма </dt><dd className="inline">{money(invoice.amount)}</dd></div>
              {invoice.paidAmount != null && invoice.outstandingAmount != null ? (
                <>
                  <div><dt className="inline text-slate-600">Учтено оплат </dt><dd className="inline">{money(invoice.paidAmount)}</dd></div>
                  <div><dt className="inline text-slate-600">Остаток </dt><dd className="inline">{money(invoice.outstandingAmount)}</dd></div>
                </>
              ) : null}
              <div><dt className="sr-only">Статус оплаты</dt><dd className="inline">{invoice.accrualReversal && invoice.outstandingAmount === 0
                ? 'Закрыт сторно' : statusLabels[invoice.status]}</dd></div>
            </dl>
            {invoice.accrualReversal ? (
              <p className="text-slate-700">
                Сторно {money(invoice.accrualReversal.adjustment)} от {toRuDate(invoice.accrualReversal.effectiveDate)}.
                Начисления после сторно {money(invoice.accrualReversal.adjustedAccrual)}.
              </p>
            ) : null}
            {invoice.needsVerification ? (
              <p className="text-amber-800">График и оплаты требуют сверки в разделе «Счета».</p>
            ) : null}
            {invoice.installments.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Взносы по счёту {invoice.number || invoice.paymentId}</caption>
                  <thead className="text-slate-600">
                    <tr><th scope="col">Дата взноса</th><th scope="col">Сумма</th><th scope="col">Оплачено</th><th scope="col">Остаток</th><th scope="col">Статус</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoice.installments.map(installment => (
                      <tr key={installment.paymentId}>
                        <th scope="row" className="whitespace-nowrap py-1 pr-2 font-normal">{toRuDate(installment.dueDate)}</th>
                        <td className="whitespace-nowrap pr-2">{money(installment.amount)}</td>
                        <td className="whitespace-nowrap pr-2">
                          {money(installment.paidAmount)}
                          {installment.paidDate ? <small className="block text-slate-600">{toRuDate(installment.paidDate)}</small> : null}
                        </td>
                        <td className="whitespace-nowrap pr-2">{money(installment.outstandingAmount)}</td>
                        <td>{installment.accrualAdjustment != null
                          ? `Сторно ${money(installment.accrualAdjustment)}` : statusLabels[installment.status]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {invoice.installmentSuspension ? (
              <div className="flex flex-wrap items-center gap-2 rounded bg-amber-50 p-2 text-amber-900">
                <p role="status">График приостановлен</p>
                {invoice.installmentSuspension.canResume && onResume ? (
                  <button type="button" className="rounded border border-amber-400 px-2 py-1 font-medium"
                    onClick={() => onResume(invoice.paymentId, invoice.installmentSuspension!.id)}>Возобновить сотрудничество</button>
                ) : null}
              </div>
            ) : null}
            {!invoice.accrualReversal && !invoice.installmentSuspension && hasOpenTerminationInstallments(invoice) && onDecisionChange ? (
              <label className="grid gap-1 font-medium">
                Решение по оставшимся взносам
                <select aria-label={`Решение по взносам, счёт ${invoice.number || invoice.paymentId}`}
                  className="min-w-0 w-full rounded border border-slate-300 p-2 font-normal"
                  value={actions.get(invoice.paymentId) ?? ''}
                  onChange={event => onDecisionChange(invoice.paymentId, event.target.value as ContractTerminationInstallmentDecision['action'] | '')}>
                  <option value="">Выберите действие</option>
                  {Object.entries(actionLabels).map(([action, label]) => <option key={action} value={action}>{label}</option>)}
                </select>
              </label>
            ) : null}
            {!onDecisionChange && actions.has(invoice.paymentId)
              ? <p>Решение в черновике: {actionLabels[actions.get(invoice.paymentId)!]}</p> : null}
            {!invoice.accrualReversal && !invoice.installmentSuspension && hasOpenTerminationInstallments(invoice) && actions.get(invoice.paymentId) === 'Suspend' && onSuspend ? (
              <button type="button" className="rounded border border-slate-300 px-2 py-1 font-medium"
                onClick={() => onSuspend(invoice.paymentId)}>Приостановить график</button>
            ) : null}
            {reviewedPaymentId === invoice.paymentId ? (
              <ContractTerminationSettlementPreview {...settlementReview} paymentId={invoice.paymentId}
                onPost={onPostReversal}
                onClose={() => setReviewedPaymentId(undefined)} />
            ) : (
              <button type="button" className="rounded border border-slate-300 px-2 py-1 font-medium"
                onClick={() => setReviewedPaymentId(invoice.paymentId)}>Проверить документы и расчёт сторно</button>
            )}
          </section>
        ))}
      </div>
    </details>
  );
}
