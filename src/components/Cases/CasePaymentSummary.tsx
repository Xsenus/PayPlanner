import { useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight, HelpCircle } from 'lucide-react';
import type { ClientCaseFinancePayment } from '../../types';
import { formatCurrencySmart } from '../../utils/formatters';
import { sumLineAmounts } from '../../utils/lineItemMoney';
import { getPaymentCalendarState } from '../../utils/casePaymentCalendar';

const directions = [
  { type: 'Income', label: 'Доходы', icon: ArrowUpRight, tone: 'text-emerald-700' },
  { type: 'Expense', label: 'Расходы', icon: ArrowDownRight, tone: 'text-rose-700' },
  { type: 'Unknown', label: 'Без типа', icon: HelpCircle, tone: 'text-slate-700' },
] as const;

function summarize(payments: readonly ClientCaseFinancePayment[]) {
  // Use only visible, server-adjusted balances. Invoices and contracts can describe the same money.
  const groups: Record<typeof directions[number]['type'], ClientCaseFinancePayment[]> = {
    Income: [], Expense: [], Unknown: [],
  };
  for (const payment of payments) {
    const key = payment.type === 'Income' || payment.type === 'Expense' ? payment.type : 'Unknown';
    groups[key].push(payment);
  }
  return directions.flatMap(direction => {
    const rows = groups[direction.type];
    if (!rows.length) return [];
    const planned: number[] = [];
    const overdue: number[] = [];
    for (const row of rows) {
      const state = getPaymentCalendarState(row);
      if (state === 'planned') planned.push(row.outstandingAmount);
      if (state === 'overdue') overdue.push(row.outstandingAmount);
    }
    return [{
      ...direction,
      paid: sumLineAmounts(rows.map(row => row.paidAmount), true),
      expected: sumLineAmounts(planned, true),
      overdue: sumLineAmounts(overdue, true),
      total: sumLineAmounts(rows.map(row => row.amount), true),
      balance: sumLineAmounts(rows.map(row => row.outstandingAmount), true),
    }];
  });
}

function Amount({ label, value, tone = 'text-slate-900' }: { label: string; value: number; tone?: string }) {
  const { full } = formatCurrencySmart(value);
  return (
    <div className="min-w-0 [container-type:inline-size]">
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className={`mt-0.5 font-semibold tabular-nums ${tone} ${full.length > 14 ? '[@container(max-width:9rem)]:text-xs' : ''}`}>
        {full}
      </dd>
    </div>
  );
}

export function CasePaymentSummary({ payments, restricted }: {
  payments: readonly ClientCaseFinancePayment[];
  restricted: boolean;
}) {
  const groups = useMemo(() => summarize(payments), [payments]);
  if (!groups.length) return null;
  return (
    <section aria-label="Суммы по платежам" className="col-span-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm [container-type:inline-size] [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5">
        <h3 className="font-semibold text-slate-900">Суммы по платежам</h3>
        <span className="text-xs text-slate-600">{restricted ? 'Только доступные платежи · все страницы' : 'По всем страницам'}</span>
      </div>
      {groups.map(({ type, label, icon: Icon, tone, paid, expected, overdue, total, balance }) => (
        <div key={type} role="group" aria-label={label}
          className="grid grid-cols-2 items-start gap-x-3 gap-y-2 border-t border-slate-100 py-2.5 [@container(min-width:28rem)]:grid-cols-3 [@container(min-width:49rem)]:grid-cols-[7rem_repeat(5,minmax(0,1fr))] [@container(min-width:49rem)]:text-right">
          <div className={`flex items-center gap-1 self-center font-semibold ${tone}`}>
            <Icon aria-hidden="true" size={16} />{label}
          </div>
          <dl className="contents">
            <Amount label="Оплачено" value={paid} tone={tone} />
            <Amount label="Ожидается" value={expected} />
            <Amount label="Просрочено" value={overdue} tone={overdue > 0 ? 'text-rose-700' : undefined} />
            <Amount label="Всего по плану" value={total} />
            <Amount label="Остаток долга" value={balance} />
          </dl>
        </div>
      ))}
    </section>
  );
}
