import type { ContractTerminationReconciliationRow } from '../../types';
import { toRuDate } from '../../utils/dateUtils';
import { formatCurrencySmart } from '../../utils/formatters';

const money = (amount: number) => formatCurrencySmart(amount).full;

const rowLabels: Record<ContractTerminationReconciliationRow['kind'], string> = {
  invoice: 'Счёт',
  act: 'Начисление по акту',
  linkedAct: 'Акт учтён в счёте',
  accrual: 'Начисление',
  adjustment: 'Изменение начисления',
  receipt: 'Поступление по счёту',
  payment: 'Оплата',
  lateReceipt: 'Поступление после сторно',
  refund: 'Возврат по выписке',
  creditTransfer: 'Перенос на баланс клиента',
  offsetTransfer: 'Зачёт переплаты по другому договору',
  offsetApplied: 'Зачёт переплаты по другому договору',
  creditApplied: 'Оплата с баланса клиента',
};

export function ReconciliationRows({ rows }: { rows: ContractTerminationReconciliationRow[] }) {
  if (rows.length === 0) return <p className="text-slate-600">За выбранный период операций нет.</p>;
  return (
    <div className="max-h-64 overflow-auto rounded border border-slate-100">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-slate-100">
          <tr>
            <th scope="col" className="px-2 py-1">Дата</th>
            <th scope="col" className="px-2 py-1">Документ</th>
            <th scope="col" className="px-2 py-1 text-right">Сумма</th>
            <th scope="col" className="px-2 py-1 text-right">Дебет</th>
            <th scope="col" className="px-2 py-1 text-right">Кредит</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row, index) => (
            <tr key={`${row.kind}:${row.sourceId}:${index}`}>
              <td className="whitespace-nowrap px-2 py-1">{toRuDate(row.date)}</td>
              <td className="px-2 py-1">{rowLabels[row.kind]}{row.number ? ` №${row.number}` : ''}</td>
              <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{money(row.amount)}</td>
              <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{row.debit ? money(row.debit) : '—'}</td>
              <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{row.credit ? money(row.credit) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
