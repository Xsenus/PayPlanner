import { useId } from 'react';
import type { CashBookSummary } from '../../types';
import { formatConfirmedMoney } from '../../utils/moneyBalanceIdentity';

export function CashBookVatSummary({ book }: { book: CashBookSummary }) {
  const headingId = useId();
  const vat = book.vatSummary;
  if (!vat || book.currencyStatus !== 'single' || !book.currency?.trim()) return null;
  const amount = (value: number, count: number) => count > 0
    ? formatConfirmedMoney(value, book.currencyStatus, book.currency)
    : '—';

  return (
    <section aria-label="НДС по ставкам" className="min-w-0 rounded-lg border border-slate-200 bg-white p-3 md:col-span-4">
      <h3 id={headingId} className="font-semibold text-slate-900">НДС по ставкам за период (справочно)</h3>
      <p className="mt-1 text-xs text-slate-600">
        По данным кассовых операций, связанных с проведёнными ордерами. НДС уже входит в суммы прихода и расхода.
      </p>
      {vat.rates.length > 0 && (
        <div className="mt-2 max-w-full overflow-x-auto">
          <table aria-labelledby={headingId} className="w-full min-w-[420px] text-right text-sm tabular-nums">
            <thead className="text-xs text-slate-600">
              <tr>
                <th scope="col" className="py-2 text-left">Ставка</th>
                <th scope="col">ПКО</th>
                <th scope="col">НДС с прихода</th>
                <th scope="col">РКО</th>
                <th scope="col">НДС с расхода</th>
              </tr>
            </thead>
            <tbody>
              {vat.rates.map(row => (
                <tr className="border-t border-slate-100" key={row.rate}>
                  <th scope="row" className="py-2 text-left">{row.rate.toLocaleString('ru-RU')}%</th>
                  <td>{row.incomingCount}</td>
                  <td>{amount(row.incomeVat, row.incomingCount)}</td>
                  <td>{row.outgoingCount}</td>
                  <td>{amount(row.expenseVat, row.outgoingCount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(vat.withoutRateCount > 0 || vat.unconfirmedCount > 0) && (
        <p className="mt-2 text-xs text-slate-600">
          Ордеров без НДС или без указанной ставки — {vat.withoutRateCount}. Ордеров без подтверждения данных — {vat.unconfirmedCount}.
        </p>
      )}
    </section>
  );
}
