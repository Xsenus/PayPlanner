import { TrendingUp, TrendingDown, Clock, AlertTriangle, Wallet, Banknote } from 'lucide-react';
import { StatsCards, type StatCardItem } from './StatCardItem';
import { useSummaryStats } from '../../hooks/useSummaryStats';
import type { ClientRole, PeriodKey, Payment, SummaryStatus } from '../../types';
import { formatCurrencySmart } from '../../utils/formatters';

type StatusFilter = 'All' | 'Partial' | SummaryStatus;

type Props = {
  kind: 'Income' | 'Expense';
  clientId?: number;
  caseId?: number;
  contractId?: number;
  invoiceId?: number;
  actId?: number;
  filterScope?: 'calendar' | 'payments';
  from?: string;
  to?: string;
  period?: PeriodKey;
  statusFilter?: StatusFilter;
  clientRole?: ClientRole;
  search?: string;
  reloadToken?: number;
  rawPayments?: Payment[];
  className?: string;
  onCardSelect?: (payload: { kind: 'Income' | 'Expense'; metric: 'completed' | 'pending' | 'overdue' | 'overall' | 'debt'; title: string }) => void;
};

function mapServerStats(raw: unknown, kind: 'Income' | 'Expense') {
  const s = (raw ?? {}) as Record<string, unknown>;
  const sectKeys =
    kind === 'Income'
      ? ['income', 'incomes', 'in', 'incomeStats']
      : ['expense', 'expenses', 'outcome', 'outgo', 'expenseStats'];
  const num = (value: unknown) => {
    const amount = typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : value;
    return typeof amount === 'number' && Number.isFinite(amount) ? amount : undefined;
  };
  const bucket = sectKeys.map(key => s[key]).find(
    (v): v is Record<string, unknown> => !!v && typeof v === 'object',
  );
  const amount = (...keys: string[]) => {
    for (const key of keys) {
      const value = num(bucket?.[key]);
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const pending = amount('pendingAmount', 'expected');
  const overdue = amount('overdueAmount', 'overdue');
  return {
    sumByType: amount('completedAmount'),
    expected: pending,
    overdue,
    overall: amount('totalAmount') ?? num(s['overall']),
    debtLeft: amount('remainingAmount', 'debtLeft', 'remaining')
      ?? (pending !== undefined && overdue !== undefined ? pending + overdue : undefined),
  };
}

export function TypeStatsBlock({
  kind,
  clientId,
  caseId,
  contractId,
  invoiceId,
  actId,
  filterScope,
  from,
  to,
  period,
  statusFilter,
  clientRole,
  search,
  reloadToken,
  className = '',
  onCardSelect,
}: Props) {
  const { data, loading, error } = useSummaryStats({
    clientId,
    caseId,
    contractId,
    invoiceId,
    actId,
    filterScope,
    from,
    to,
    period,
    type: kind,
    status: statusFilter === 'All' || statusFilter === 'Partial' ? undefined : statusFilter,
    partialOnly: statusFilter === 'Partial' || undefined,
    clientRole,
    q: search && search.trim() ? search.trim() : undefined,
    reloadToken,
  });
  // Calendar rows load separately and may still belong to the previous period.
  const m = mapServerStats(data, kind);
  const hasMismatch = !loading && !error
    && data?.[kind === 'Income' ? 'income' : 'expense']?.hasInvoicePaymentMismatch === true;
  const missing = Object.values(m).some(value => value === undefined);
  const fmt = (n: number | undefined) => n === undefined ? { full: '—' } : formatCurrencySmart(n);
  const title = kind === 'Income' ? 'Доходы' : 'Расходы';
  const headIcon = kind === 'Income' ? TrendingUp : TrendingDown;
  const headColor = kind === 'Income' ? 'text-emerald-600' : 'text-rose-600';
  const headBg = kind === 'Income' ? 'bg-emerald-50' : 'bg-rose-50';

  const items: StatCardItem[] = [
    {
      title,
      value: fmt(m.sumByType).full,
      titleAttr: fmt(m.sumByType).full,
      icon: headIcon,
      color: headColor,
      bg: headBg,
      hint: (
        <div className="text-xs leading-5">
          Фактически оплаченная сумма по выполненным платежам. Частичные оплаты сюда не входят.
        </div>
      ),
      onClick: onCardSelect
        ? () =>
            onCardSelect({
              kind,
              metric: 'completed',
              title,
            })
        : undefined,
    },
    {
      title: 'Ожидается',
      value: fmt(m.expected).full,
      titleAttr: fmt(m.expected).full,
      icon: Clock,
      color: 'text-amber-600',
      bg: 'bg-amber-50',
      hint: (
        <div className="text-xs leading-5">
          Неоплаченный остаток по ожидаемым и частично оплаченным платежам.
        </div>
      ),
      onClick: onCardSelect
        ? () =>
            onCardSelect({
              kind,
              metric: 'pending',
              title: 'Ожидается',
            })
        : undefined,
    },
    {
      title: 'Просрочено',
      value: fmt(m.overdue).full,
      titleAttr: fmt(m.overdue).full,
      icon: AlertTriangle,
      color: 'text-purple-600',
      bg: 'bg-purple-50',
      hint: (
        <div className="text-xs leading-5">
          Неоплаченный остаток по просроченным платежам.
        </div>
      ),
      onClick: onCardSelect
        ? () =>
            onCardSelect({
              kind,
              metric: 'overdue',
              title: 'Просрочено',
            })
        : undefined,
    },
    {
      title: 'Общая сумма',
      value: fmt(m.overall).full,
      titleAttr: fmt(m.overall).full,
      icon: Wallet,
      color: 'text-cyan-700',
      bg: 'bg-cyan-50',
      hint: <div className="text-xs leading-5">Полная сумма платежей за период, включая уже оплаченную часть. Отменённые платежи исключены.</div>,
      onClick: onCardSelect
        ? () =>
            onCardSelect({
              kind,
              metric: 'overall',
              title: 'Общая сумма',
            })
        : undefined,
    },
    {
      title: 'Остаток долга',
      value: fmt(m.debtLeft).full,
      titleAttr: fmt(m.debtLeft).full,
      icon: Banknote,
      color: 'text-sky-700',
      bg: 'bg-sky-50',
      hint: <div className="text-xs leading-5">Сумма остатков по ожидаемым, частично оплаченным и просроченным платежам.</div>,
      onClick: onCardSelect
        ? () =>
            onCardSelect({
              kind,
              metric: 'debt',
              title: 'Остаток долга',
            })
        : undefined,
    },
  ];

  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      {data?.isPartial ? (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Показаны только доступные вам платежи; общие суммы и количество операций могут быть больше.
        </p>
      ) : null}
      {hasMismatch ? (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Оплаченная сумма по счёту расходится с суммой связанных платежей. В итогах по {kind === 'Income' ? 'доходам' : 'расходам'} используется сумма из счёта.
          </span>
        </p>
      ) : null}
      {loading ? (
        <p role="status" className="sr-only">Загружаются суммы за выбранный период.</p>
      ) : missing ? (
        <p role="status" className="text-xs text-gray-600">
          {error ? 'Не удалось загрузить статистику. ' : ''}Прочерком отмечены суммы, которые не удалось получить.
        </p>
      ) : null}
      <div className="min-h-[120px]">
        <StatsCards items={items} loading={loading} lgCols={items.length} />
      </div>
    </div>
  );
}
