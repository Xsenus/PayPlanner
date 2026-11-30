import type { ContractTerminationInvoice, PaymentStatus } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';

const statusLabels: Record<PaymentStatus, string> = {
  Pending: 'Ожидает оплаты',
  Completed: 'Оплачено',
  Overdue: 'Просрочено',
  Processing: 'Частично оплачено',
  Cancelled: 'Отменено',
};

const money = (value: number) => formatCurrencySmart(value).full;

export function ContractTerminationInvoiceReview({ invoices }: { invoices: ContractTerminationInvoice[] }) {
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
              <div><dt className="sr-only">Статус оплаты</dt><dd className="inline">{statusLabels[invoice.status]}</dd></div>
            </dl>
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
                        <td>{statusLabels[installment.status]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </details>
  );
}
