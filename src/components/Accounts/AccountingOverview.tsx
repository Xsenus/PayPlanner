import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { useDocumentStatusSettings } from '../../hooks/useDocumentStatusSettings';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { InvoiceAllocationHistory } from '../Money/InvoiceAllocationHistory';
import { apiService } from '../../services/api';
import type { ActStatus, ActWorkflowStatus, ContractStatus, DocumentWorkflowStatusCount, Invoice, InvoiceSummary, InvoiceWorkflowStatus, MoneyExpenseSlice, MoneyOperation, MoneyOperationAccountSummary, MoneyOperationDailyBalance, MoneyOperationDirection, MoneyOperationsSummary, MoneyOperationSource, OwnCompanyOption, PayablesDashboard, PayablesSupplierGroup } from '../../types';
import type { Tab } from '../../types/tabs';
import { todayYMDInTimeZone, toRuDate } from '../../utils/dateUtils';
import { downloadBlob } from '../../utils/downloadBlob';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { formatCurrencySmart } from '../../utils/formatters';
import { exactMoneyCents } from '../../utils/lineItemMoney';
import { resolvePreset } from '../../utils/periodUtils';
import { DEFAULT_CONTRACT_STATUS_LABELS, type ContractJournalFilters } from '../../utils/contracts';
import { DEFAULT_ACT_WORKFLOW_STATUS_LABELS, DEFAULT_INVOICE_WORKFLOW_STATUS_LABELS, getDocumentStatusLabels } from '../../utils/documentStatusSettings';

type Period = { from: string; to: string };
type InvoiceDebtFilter = 'outstanding' | 'overdue';
type InvoiceListFilter = InvoiceDebtFilter | 'paid';
type InvoiceReturn = Period & { id: number; type: Invoice['type']; listFilter?: InvoiceListFilter };
export type AccountingActPeriod = Period & { status?: ActStatus; workflowStatus?: ActWorkflowStatus };
export type AccountingInvoicePeriod = Period & { workflowStatus?: InvoiceWorkflowStatus };
export type AccountingMoneyTab = 'moneyTotal' | 'moneyBank' | 'moneyCash' | 'moneyCards' | 'moneyEMoney';
export type AccountingMoneyPeriod = Period & {
  expenseSlice?: MoneyExpenseSlice;
  turnoverCurrency?: string;
  direction?: Extract<MoneyOperationDirection, 'Income' | 'Expense'>;
  moneyAccountId?: number;
};
type QuickPeriod = 'today' | 'current_week' | 'current_month';
const upcomingPeriods = {
  0: 'Сегодня',
  7: 'Сегодня и следующие 7 дней',
  30: 'Сегодня и следующие 30 дней',
} as const;
type UpcomingDays = keyof typeof upcomingPeriods;
type TaxRegisterView = { companyId?: number; year?: string; expanded?: boolean; page?: number };
type PlannedTaxView = { companyId?: number; page?: { from: string; number: number } };
type BalanceReturn = { source: MoneyOperationSource; accountId?: number };
export type AccountingOverviewView = {
  selection: (Period & { preset?: QuickPeriod }) | null;
  annualMovements: boolean;
  compareTurnover?: boolean;
  expandedInvoices: Partial<Record<Invoice['type'], boolean>>;
  expandedPaidInvoices?: Partial<Record<Invoice['type'], boolean>>;
  expandedOutstandingInvoices?: Partial<Record<Invoice['type'], boolean>>;
  invoiceDebtFilters?: Partial<Record<Invoice['type'], InvoiceDebtFilter>>;
  expandedWorkflow?: Partial<Record<Invoice['type'] | 'Acts', boolean>>;
  invoicePages?: Period & { pages: Partial<Record<Invoice['type'], number>> };
  paidInvoicePages?: Period & { pages: Partial<Record<Invoice['type'], number>> };
  outstandingInvoicePages?: Period & { pages: Partial<Record<Invoice['type'], number>> };
  overdueInvoicePages?: Period & { pages: Partial<Record<Invoice['type'], number>> };
  returnToInvoice?: InvoiceReturn;
  operationPage?: Period & { page: number };
  returnToOperation?: OperationSelection;
  expandedDebtDocuments?: Partial<Record<Invoice['type'], string[]>>;
  expenseCurrency?: string;
  movementCurrency?: string;
  expandedExpenseCategories?: boolean;
  upcomingPaymentPage?: number;
  returnToUpcomingPaymentId?: number;
  returnToUpcomingDocument?: 'invoice' | 'payment';
  upcomingDays?: UpcomingDays;
  supplierPage?: number;
  returnToSupplierGroup?: string;
  debtorPage?: number;
  returnToDebtorGroup?: string;
  debtorDocuments?: Record<string, number>;
  supplierDocuments?: Record<string, number>;
  taxRegister?: TaxRegisterView;
  plannedTax?: PlannedTaxView;
  balanceCompanyId?: number;
  expandedBalanceSources?: MoneyOperationSource[];
  returnToBalance?: BalanceReturn;
};
const defaultView: AccountingOverviewView = { selection: null, annualMovements: false, expandedInvoices: {} };
const internalTransferLabel = 'Внутренний перевод';
type OverviewProps = {
  canViewMoney: boolean;
  canViewAccounts: boolean;
  canViewActs: boolean;
  canViewContracts: boolean;
  canViewTaxRegister: boolean;
  onNavigate: (tab: Tab) => void;
  onOpenInvoiceJournal?: (type: Invoice['type'], period: AccountingInvoicePeriod) => void;
  onOpenActJournal?: (period: AccountingActPeriod) => void;
  onOpenMoneyJournal?: (tab: AccountingMoneyTab, period: AccountingMoneyPeriod) => void;
  onOpenContracts: (filters: ContractJournalFilters) => void;
  onOpenInvoice: (id: number, type: Invoice['type']) => void;
  onOpenPayment?: (id: number, type: Invoice['type']) => void;
  view?: AccountingOverviewView;
  onViewChange?: (view: AccountingOverviewView) => void;
};
type Result<T> = { data: T } | { error: string };

const sources = {
  Bank: { label: 'Банк', tab: 'moneyBank' },
  Cash: { label: 'Касса', tab: 'moneyCash' },
  Card: { label: 'Карты', tab: 'moneyCards' },
  EMoney: { label: 'Электронные деньги', tab: 'moneyEMoney' },
} as const;

const money = (value: number | null, currency: string | null | undefined) => {
  if (value == null || !Number.isFinite(value) || !currency || !/^[A-Z]{3}$/.test(currency)) return '—';
  return formatCurrencySmart(value, { currency }).full;
};

const millisecondsPerDay = 86_400_000;
const millisecondsPerMinute = 60_000;

function subscribeToProfileDay(onChange: () => void) {
  const checkDate = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  const timer = window.setInterval(checkDate, millisecondsPerMinute);
  document.addEventListener('visibilitychange', checkDate);
  window.addEventListener('focus', checkDate);
  window.addEventListener('pageshow', checkDate);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', checkDate);
    window.removeEventListener('focus', checkDate);
    window.removeEventListener('pageshow', checkDate);
  };
}

const maxContinuousMovementDays = 62;
const maxContinuousMovementMonths = 120;
const movementSeries = {
  income: { label: 'Поступления', color: '#0f766e' },
  expense: { label: 'Расходы', color: '#b45309' },
  net: { label: 'Чистый поток', color: '#4338ca' },
  balance: { label: 'Остаток на конец периода', color: '#0369a1' },
};
const turnoverChangeFormat = new Intl.NumberFormat('ru-RU', {
  style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero',
});

function previousComparisonPeriod(from: string, to: string): Period | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const previousFrom = new Date(start - (end - start + millisecondsPerDay)).toISOString().slice(0, 10);
  return /^\d{4}-/.test(previousFrom) && previousFrom >= '0001-01-01' ? {
    from: previousFrom, to: new Date(start - millisecondsPerDay).toISOString().slice(0, 10),
  } : null;
}

function monthOffset(date: string, offset: number) {
  const [year, month] = date.split('-').map(Number);
  const index = year * 12 + month - 1 + offset;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}-01`;
}

function useOverviewData<K, T>(
  enabled: boolean,
  key: K,
  load: (key: K, signal: AbortSignal) => Promise<T>,
) {
  const [result, setResult] = useState<(Result<T> & { key: K }) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void load(key, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ data, key }); },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ error: extractDisplayErrorMessage(error, 'Не удалось загрузить данные.'), key });
        }
      },
    );
    return () => controller.abort();
  }, [enabled, key, load]);
  return enabled && result?.key === key ? result : null;
}

const operationPageSize = 5;
const unconfirmedOperations = 'Сервер не подтвердил список операций за выбранный период.';
const loadMoney = async ({ from, to, page }: Period & { page?: number }, signal: AbortSignal) => {
  const result = await apiService.getMoneyOperationsPaged({
    from, to, accountingType: 'Fact', pageSize: operationPageSize,
    ...(page !== undefined ? { page } : { includePeriodTurnover: true }),
  }, { signal });
  if (!Array.isArray(result?.items) || !result.summary || result.page !== (page ?? 1) || result.pageSize !== operationPageSize
    || !Number.isSafeInteger(result.total) || result.total < 0 || result.items.length > operationPageSize
    || result.items.some(item => {
      const day = typeof item?.date === 'string' ? item.date.slice(0, 10) : '';
      return !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to || item.accountingType !== 'Fact'
        || !Number.isSafeInteger(item.id) || item.id === 0;
    })
    || new Set(result.items.map(item => item.id)).size !== result.items.length) {
    throw new Error(unconfirmedOperations);
  }
  return result;
};

const currencyCode = /^[A-Z]{3}$/;

function readTurnover(summary: MoneyOperationsSummary) {
  const turnover = summary.periodTurnover;
  if (turnover == null) {
    return {
      currencyStatus: summary.currencyStatus === 'empty' && (summary.incomeCount !== 0 || summary.expenseCount !== 0)
        ? 'unknown' as const : summary.currencyStatus,
      currency: summary.currency,
      income: summary.externalIncome,
      expense: summary.externalExpense,
    };
  }

  const { currencyStatus, currency, income, expense, byCurrency, hasUnknownCurrency } = turnover;
  if (hasUnknownCurrency !== undefined && typeof hasUnknownCurrency !== 'boolean') return null;
  if (byCurrency != null && (!Array.isArray(byCurrency) || byCurrency.length > 32
    || byCurrency.some(row => typeof row?.currency !== 'string' || !currencyCode.test(row.currency)
      || !Number.isFinite(row.income) || !Number.isFinite(row.expense))
    || new Set(byCurrency.map(row => row.currency)).size !== byCurrency.length)) return null;

  switch (currencyStatus) {
    case 'single':
      return typeof currency === 'string' && currencyCode.test(currency) && Number.isFinite(income) && Number.isFinite(expense)
        && !hasUnknownCurrency && (byCurrency == null || (byCurrency.length === 1 && byCurrency[0].currency === currency
          && byCurrency[0].income === income && byCurrency[0].expense === expense)) ? turnover : null;
    case 'empty':
      return currency == null && income === 0 && expense === 0 && !hasUnknownCurrency && !byCurrency?.length ? turnover : null;
    case 'mixed':
      return currency == null && income == null && expense == null
        && (byCurrency == null || byCurrency.length >= (hasUnknownCurrency ? 1 : 2)) ? turnover : null;
    case 'unknown':
      return currency == null && income == null && expense == null && !byCurrency?.length ? turnover : null;
    default:
      return null;
  }
}

type Turnover = NonNullable<ReturnType<typeof readTurnover>>;
const hasEmptyTurnover = (turnover: Turnover) =>
  turnover.currencyStatus === 'empty' && turnover.income === 0 && turnover.expense === 0;
const turnoverCurrency = (turnover: Turnover) =>
  turnover.currencyStatus === 'single' && turnover.currency && currencyCode.test(turnover.currency) ? turnover.currency : null;

function TurnoverChange({ now, before, currency }: { now: number; before: number; currency: string }) {
  const difference = now - before;
  return <>
    {difference > 0 ? '+' : ''}{money(difference, currency)}
    {before > 0 && <span className="ml-2 text-sm font-normal text-slate-700">
      ({turnoverChangeFormat.format(difference / before)})
    </span>}
  </>;
}

function TurnoverComparison({ current, previous, period, onRetry }: {
  current: MoneyOperationsSummary;
  previous: Result<Awaited<ReturnType<typeof loadMoney>>> | null;
  period: Period;
  onRetry: () => void;
}) {
  if (!previous) return <p role="status" className="mt-3 text-sm text-slate-600">Загрузка оборотов за предыдущий период…</p>;
  const baseline = 'data' in previous ? readTurnover(previous.data.summary) : null;
  const currentTurnover = readTurnover(current);
  if (!currentTurnover) return null;
  if (!baseline || 'error' in previous) {
    return (
      <div className="mt-3 space-y-2 text-sm">
        <p role="alert" className="text-red-700">{'error' in previous ? previous.error : 'Не удалось подтвердить обороты за предыдущий период.'}</p>
        <button type="button" onClick={onRetry} className="font-medium text-indigo-700 underline">Повторить сравнение оборотов</button>
      </div>
    );
  }
  const currentEmpty = hasEmptyTurnover(currentTurnover);
  const baselineEmpty = hasEmptyTurnover(baseline);
  if (currentEmpty && baselineEmpty) {
    return <p className="mt-3 text-sm text-slate-600">В обоих периодах нет фактических поступлений и расходов.</p>;
  }
  const dates = `Предыдущий период ${toRuDate(period.from)} – ${toRuDate(period.to)}`;
  const currency = turnoverCurrency(currentTurnover) ?? turnoverCurrency(baseline);
  const sameCurrency = !!currency && (currentEmpty || turnoverCurrency(currentTurnover) === currency)
    && (baselineEmpty || turnoverCurrency(baseline) === currency);
  if (current.periodTurnover?.byCurrency && previous.data.summary.periodTurnover?.byCurrency) {
    const currentAmounts = new Map(current.periodTurnover.byCurrency.map(row => [row.currency, row]));
    const previousAmounts = new Map(previous.data.summary.periodTurnover.byCurrency.map(row => [row.currency, row]));
    const currencies = [...new Set([...currentAmounts.keys(), ...previousAmounts.keys()])].sort();
    if (currencies.length > 0 && !sameCurrency) {
      return (
        <div className="mt-4 border-t border-slate-200 pt-3">
          <p className="mb-2 text-sm font-medium text-slate-700">{dates}</p>
          {(current.periodTurnover.hasUnknownCurrency || previous.data.summary.periodTurnover.hasUnknownCurrency) &&
            <p className="mb-2 text-sm text-slate-700">Сравнение охватывает только операции с указанной валютой.</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Изменение оборотов по валютам</caption>
              <thead><tr>
                <th scope="col" className="px-1 py-2">Валюта</th>
                <th scope="col" className="px-1 py-2">Изменение поступлений</th>
                <th scope="col" className="px-1 py-2">Изменение расходов</th>
              </tr></thead>
              <tbody className="divide-y">{currencies.map(currency => (
                <tr key={currency}>
                  <th scope="row" className="px-1 py-2">{currency}</th>
                  <td className="px-1 py-2"><TurnoverChange currency={currency}
                    now={currentAmounts.get(currency)?.income ?? 0} before={previousAmounts.get(currency)?.income ?? 0} /></td>
                  <td className="px-1 py-2"><TurnoverChange currency={currency}
                    now={currentAmounts.get(currency)?.expense ?? 0} before={previousAmounts.get(currency)?.expense ?? 0} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      );
    }
  }
  if (!sameCurrency) {
    return <p className="mt-3 text-sm text-slate-600">Для сравнения нужны обороты в одной валюте за оба периода либо пустой период.</p>;
  }
  const entries = [
    ['Изменение поступлений', currentTurnover.income, baseline.income],
    ['Изменение расходов', currentTurnover.expense, baseline.expense],
  ] as const;
  const knownEntries = entries.filter((entry): entry is readonly [typeof entry[0], number, number] =>
    typeof entry[1] === 'number' && typeof entry[2] === 'number' && Number.isFinite(entry[1]) && Number.isFinite(entry[2]));
  if (knownEntries.length !== entries.length) {
    return <p className="mt-3 text-sm text-slate-600">Сравнение доступно, когда известны обороты без внутренних переводов за оба периода.</p>;
  }
  return (
    <div className="mt-4 border-t border-slate-200 pt-3">
      <p className="mb-2 text-sm font-medium text-slate-700">{dates}</p>
      <Metrics rows={knownEntries.map(([label, now, before]) => [label, <TurnoverChange now={now} before={before} currency={currency} />])} />
    </div>
  );
}
const loadMovements = ({ from, to }: Period, signal: AbortSignal) =>
  apiService.getMoneyOperationDailyBalances({ from, to, includeOpeningAccounts: true }, { signal });
const loadExpenseCategories = ({ from, to }: Period, signal: AbortSignal) =>
  apiService.getMoneyExpenseCategories({ from, to }, { signal });
const loadAccountBalances = (period: Period, signal: AbortSignal) =>
  apiService.getMoneyOperationAccountSummaries({ from: period.from, to: period.to }, { signal });
const loadIncomeInvoices = ({ from, to }: Period, signal: AbortSignal) =>
  apiService.getInvoicesSummary({ from, to, type: 'Income' }, { signal, cache: 'no-store' });
const loadExpenseInvoices = ({ from, to }: Period, signal: AbortSignal) =>
  apiService.getInvoicesSummary({ from, to, type: 'Expense' }, { signal, cache: 'no-store' });
const recentInvoiceLimit = 5;
const upcomingPaymentPageSize = 5;
const debtPageSize = 5;
const lastDebtPage = (count: number) => Math.max(1, Math.ceil(count / debtPageSize));

function matchesInvoiceDebt(invoice: Invoice, filter: InvoiceDebtFilter) {
  if (!['Pending', 'Processing', 'Overdue'].includes(invoice.status) || invoice.workflowStatus === 'Cancelled') return false;
  const outstanding = invoice.outstandingAmount;
  if (typeof outstanding !== 'number' || !Number.isFinite(outstanding) || outstanding <= 0) return false;
  const overdue = invoice.overdueOutstanding;
  if (overdue == null) return filter === 'outstanding';
  return Number.isFinite(overdue) && overdue >= 0 && overdue <= outstanding && (filter === 'outstanding' || overdue > 0);
}

function matchesPaidInvoice(invoice: Invoice) {
  return invoice.status === 'Completed' && invoice.workflowStatus !== 'Cancelled'
    && Number.isFinite(invoice.amount)
    && (invoice.paidAmount == null || (Number.isFinite(invoice.paidAmount) && invoice.paidAmount >= 0));
}

const loadRecentInvoices = async ({ from, to, type, page, listFilter }: Period & {
  type: Invoice['type']; page: number; listFilter?: InvoiceListFilter;
}, signal: AbortSignal) => {
  const result = await apiService.getInvoices({ from, to, type, page, pageSize: recentInvoiceLimit, sortBy: 'date', sortDir: 'desc',
    ...(listFilter === 'outstanding' && { outstandingOnly: true }),
    ...(listFilter === 'overdue' && { overdueOnly: true }),
    ...(listFilter === 'paid' && { status: 'Completed' as const, activeOnly: true }) }, listFilter ? { signal, cache: 'no-store' } : { signal });
  if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || result.total < 0
    || result.pageSize !== recentInvoiceLimit || result.page !== Math.min(page, Math.max(1, Math.ceil(result.total / recentInvoiceLimit)))
    || result.items.length !== Math.min(recentInvoiceLimit, result.total - (result.page - 1) * recentInvoiceLimit)
    || result.items.some(invoice => {
      const day = typeof invoice?.date === 'string' ? invoice.date.slice(0, 10) : '';
      return invoice?.type !== type || !Number.isSafeInteger(invoice.id) || invoice.id <= 0
        || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to
        || (listFilter === 'paid' ? !matchesPaidInvoice(invoice) : listFilter !== undefined && !matchesInvoiceDebt(invoice, listFilter));
    }) || new Set(result.items.map(invoice => invoice.id)).size !== result.items.length) {
    throw new Error(listFilter === 'overdue' ? 'Не удалось подтвердить список просроченных счетов. Повторите загрузку.'
      : listFilter === 'outstanding' ? 'Не удалось подтвердить список счетов с остатком. Повторите загрузку.'
        : listFilter === 'paid' ? 'Не удалось подтвердить список оплаченных счетов. Повторите загрузку.'
        : 'Не удалось подтвердить список счетов за выбранный период.');
  }
  return result;
};
const loadPayables = ({ includeOutstandingPayments, locateSupplierGroup }: {
  includeOutstandingPayments: boolean; locateSupplierGroup?: string;
}, signal: AbortSignal) => apiService.getPayablesDashboard(
  includeOutstandingPayments || locateSupplierGroup ? {
    ...(includeOutstandingPayments && { includeOutstandingPayments: true, includeUpcomingPaymentAccess: true }),
    ...(locateSupplierGroup && { locateSupplierGroup }),
  } : undefined, { signal });
const loadUpcomingPaymentsPage = ({ page, includeOutstandingPayments, days, locateUpcomingPaymentId }: {
  page: number; includeOutstandingPayments: boolean; days: UpcomingDays; locateUpcomingPaymentId?: number;
}, signal: AbortSignal) => apiService.getPayablesDashboard({
  upcomingPage: page, ...(days !== 7 && { upcomingDays: days }),
  ...(locateUpcomingPaymentId && { locateUpcomingPaymentId }),
  ...(includeOutstandingPayments && { includeUpcomingPaymentAccess: true }),
}, { signal });

function confirmUpcomingPayments(result: Result<PayablesDashboard> | null, page: number, days: UpcomingDays, today: string,
  locatePaymentId?: number): Result<PayablesDashboard> | null {
  if (!result || 'error' in result) return result;
  const unconfirmed = { error: 'Сервер не подтвердил список ближайших платежей. Повторите загрузку.' };
  const summary = result.data;
  if (!summary) return unconfirmed;
  if ((summary.upcomingDays ?? 7) !== days || (summary.asOfDate !== undefined && summary.asOfDate !== today)) {
    return { error: 'Сервер не подтвердил выбранный период ближайших платежей.' };
  }
  if (!Number.isFinite(summary.upcomingOutstanding) || summary.upcomingOutstanding < 0) return unconfirmed;

  const { upcomingPaymentPage: confirmedPage, upcomingPaymentCount: count, upcomingPayments: items } = summary;
  // Older responses returned only the aggregate for the default horizon.
  if (page === 1 && days === 7 && !locatePaymentId && confirmedPage === undefined && count === undefined && items === undefined) {
    return result;
  }
  if (confirmedPage === undefined || !Number.isSafeInteger(confirmedPage) || confirmedPage < 1
    || count === undefined || !Number.isSafeInteger(count) || count < 0 || !Array.isArray(items)) return unconfirmed;

  const lastPage = Math.max(1, Math.ceil(count / upcomingPaymentPageSize));
  const expectedCount = Math.min(upcomingPaymentPageSize, count - (confirmedPage - 1) * upcomingPaymentPageSize);
  if (confirmedPage > lastPage || items.length !== expectedCount
    || (confirmedPage !== Math.min(page, lastPage)
      && (locatePaymentId === undefined || !items.some(item => item?.id === locatePaymentId)))) return unconfirmed;

  const lastDay = new Date(Date.parse(today + 'T00:00:00Z') + days * millisecondsPerDay).toISOString().slice(0, 10);
  const seenIds = new Set<number>();
  for (const item of items) {
    const dueAt = typeof item?.dueDate === 'string' ? Date.parse(item.dueDate + 'T00:00:00Z') : NaN;
    if (!item || !Number.isSafeInteger(item.id) || item.id < 1 || seenIds.has(item.id)
      || typeof item.supplierName !== 'string' || !Number.isFinite(item.outstandingAmount) || item.outstandingAmount <= 0
      || !Number.isFinite(dueAt) || new Date(dueAt).toISOString().slice(0, 10) !== item.dueDate
      || (summary.asOfDate !== undefined && (item.dueDate < today || item.dueDate > lastDay))) return unconfirmed;
    seenIds.add(item.id);
  }
  return result;
}

const loadSupplierPage = ({ page, includeOutstandingPayments, documents, locateSupplierGroup }: {
  page: number; includeOutstandingPayments: boolean; documents?: SupplierDocumentSelection & { page: number }; locateSupplierGroup?: string;
}, signal: AbortSignal) => apiService.getPayablesDashboard({
  supplierPage: page, ...(includeOutstandingPayments && { includeOutstandingPayments: true }),
  ...(locateSupplierGroup && { locateSupplierGroup }),
  ...(documents && { documentPage: documents.page, ...(documents.supplierGroup
    ? { documentSupplierGroup: documents.supplierGroup }
    : { documentSupplierId: documents.supplierId, documentSupplierName: documents.supplierName }) }),
}, { signal });
const loadReceivables = ({ page, documents, locateDebtorGroup }: {
  page: number; documents?: { groupKey: string; page: number }; locateDebtorGroup?: string;
}, signal: AbortSignal) => apiService.getInvoiceReceivables({
  signal, ...(page > 1 && { debtorPage: page }),
  ...(documents && { debtorGroup: documents.groupKey, documentPage: documents.page }),
  ...(locateDebtorGroup && { locateDebtorGroup }),
});
type DebtDocument = {
  id: number; title: string; date: string; outstandingAmount: number; expenseInvoiceId?: number | null; overdueOutstanding?: number;
  descriptionPreview?: string | null;
};
type DebtGroupTotals = { count: number; amount: number; overdue?: number; asOfDate?: string };
type DebtDocumentPage = { rows: DebtDocument[]; totals: DebtGroupTotals; page: number } | { relocatedPage: number | null };
type SupplierDocumentSelection = { supplierId?: number; supplierName: string; supplierGroup?: string };
type DebtDocumentRequest = { groupPage: number; page: number } &
  ({ groupKey: string } | SupplierDocumentSelection);

const mapSupplierPayments = (supplier: PayablesSupplierGroup): DebtDocument[] =>
  (supplier.outstandingPayments ?? []).map(payment => ({
    ...payment, date: payment.dueDate,
    title: payment.accountNumber ? `Платёж по счёту № ${payment.accountNumber}` : `Платёж № ${payment.id}`,
  }));

function sameDebtGroupTotals(previous: DebtGroupTotals, current: DebtGroupTotals) {
  const cents = (value: number) => Math.round(value * 100);
  return previous.count === current.count && cents(previous.amount) === cents(current.amount)
    && (previous.overdue === undefined || (current.overdue !== undefined && cents(previous.overdue) === cents(current.overdue)))
    && (previous.asOfDate === undefined || previous.asOfDate === current.asOfDate);
}

async function loadDebtDocuments(request: DebtDocumentRequest, signal: AbortSignal): Promise<DebtDocumentPage> {
  if ('groupKey' in request) {
    const { groupPage, groupKey, page } = request;
    const result = await loadReceivables({ page: groupPage, documents: { groupKey, page }, locateDebtorGroup: groupKey }, signal);
    const group = result.debtors.find(item => item.groupKey === groupKey);
    if (!group) return { relocatedPage: result.locatedDebtorPage ?? null };
    return {
      rows: (group.invoices ?? []).map(invoice => ({ ...invoice, title: `Счёт № ${invoice.number || invoice.id}` })),
      totals: { count: group.invoiceCount, amount: group.outstanding, overdue: group.overdueOutstanding, asOfDate: result.asOfDate },
      page: group.documentPage ?? 1,
    };
  }
  const { groupPage, supplierId, supplierName, supplierGroup, page } = request;
  const result = await loadSupplierPage({ page: groupPage, includeOutstandingPayments: true, locateSupplierGroup: supplierGroup,
    documents: { supplierId, supplierName, supplierGroup, page } }, signal);
  const group = result.suppliers.find(item => supplierGroup ? item.groupKey === supplierGroup
    : (item.supplierId ?? undefined) === supplierId && item.supplierName === supplierName);
  if (!group) return { relocatedPage: result.locatedSupplierPage ?? null };
  return {
    rows: mapSupplierPayments(group),
    totals: { count: group.visiblePaymentCount ?? group.paymentCount, amount: group.totalOutstanding,
      overdue: group.overdueOutstanding, asOfDate: result.asOfDate },
    page: group.documentPage ?? 1,
  };
}
const loadActs = ({ from, to }: Period, signal: AbortSignal) => apiService.getActsSummary({ from, to }, { signal });
type ContractCount = { count: number; fixedAmount?: number | null; fixedAmountCount?: number };

function validContractCount(row: ContractCount | undefined) {
  if (!row || !Number.isSafeInteger(row.count) || row.count < 0) return false;
  const fixedCount = row.fixedAmountCount ?? 0;
  return Number.isSafeInteger(fixedCount) && fixedCount >= 0 && fixedCount <= row.count
    && (fixedCount > 0 ? typeof row.fixedAmount === 'number' && exactMoneyCents(row.fixedAmount) !== null : row.fixedAmount == null);
}

function matchesContractActivity(total: ContractCount | undefined, groups: ContractCount[]) {
  if (!total || ![total, ...groups].every(validContractCount)) return false;
  return groups.reduce((sum, row) => sum + row.count, 0) === total.count
    && groups.reduce((sum, row) => sum + (row.fixedAmountCount ?? 0), 0) === (total.fixedAmountCount ?? 0)
    && groups.reduce((sum, row) => sum + (exactMoneyCents(row.fixedAmount ?? 0) ?? 0n), 0n) === exactMoneyCents(total.fixedAmount ?? 0);
}

type ContractSummary = Awaited<ReturnType<typeof apiService.getContractStatusSummary>>;

function matchesContractSummary(summary: ContractSummary, from: string, to: string) {
  const { byStatus, byCounterpartyRole } = summary;
  if (summary.from !== from || summary.to !== to || byStatus.some(row => !validContractCount(row)
    || (row.status != null && !Object.prototype.hasOwnProperty.call(DEFAULT_CONTRACT_STATUS_LABELS, row.status)))
    || new Set(byStatus.map(row => row.status ?? null)).size !== byStatus.length
    || byStatus.reduce((sum, row) => sum + row.count, 0) !== summary.total) return false;

  if (!Array.isArray(byCounterpartyRole) || byCounterpartyRole.length !== 3
    || byCounterpartyRole.some(group => !group || (group.role != null && group.role !== 'Client' && group.role !== 'Supplier'))
    || new Set(byCounterpartyRole.map(group => group.role ?? null)).size !== 3) return false;

  return matchesContractActivity(summary.signedInPeriod, byCounterpartyRole.map(group => group.signed))
    && matchesContractActivity(summary.terminatedInPeriod, byCounterpartyRole.map(group => group.terminated));
}

const loadContracts = async ({ from, to }: Period, signal: AbortSignal) => {
  const summary = await apiService.getContractStatusSummary({ from, to }, { signal });
  const reportsPeriod = summary?.from != null || summary?.to != null;
  if (!Array.isArray(summary?.byStatus) || summary.byStatus.some(row => !row) || !Number.isSafeInteger(summary.total) || summary.total < 0
    || (reportsPeriod && !matchesContractSummary(summary, from, to))) {
    throw new Error('Не удалось подтвердить сводку договоров за выбранный период.');
  }
  return { ...summary, byStatus: summary.byStatus.map(row => ({ ...row, status: row.status ?? null })) };
};
const loadTaxCompanies = (_refreshCount: number, signal: AbortSignal) => apiService.getOwnCompanyOptions({ signal });
const taxEntriesPageSize = 10;
const loadTaxBook = async ({ companyId, year, page, pageSize }: {
  companyId: number | null; year: number; page: number; pageSize: number;
}, signal: AbortSignal) => {
  if (companyId === null) throw new Error('Выберите компанию.');
  const book = await apiService.getTaxRegisterBook(companyId, year, page, pageSize, { signal });
  if (book?.legalEntityId !== companyId || book.year !== year || typeof book.isClosed !== 'boolean'
    || !book.totals || ![book.totals.income, book.totals.expense, book.totals.taxBase].every(Number.isFinite)
    || !Number.isSafeInteger(book.totals.entries) || book.totals.entries < 0) {
    throw new Error('Не удалось подтвердить данные налогового регистра.');
  }
  if (pageSize > 1 && (book.page !== page || book.pageSize !== pageSize || !Array.isArray(book.entries)
    || book.entries.length > pageSize || new Set(book.entries.map(entry => entry?.id)).size !== book.entries.length
    || book.entries.some(entry => !entry || !Number.isSafeInteger(entry.id) || entry.id <= 0 || entry.legalEntityId !== companyId
      || entry.status !== 'Approved' || typeof entry.operationDate !== 'string' || !entry.operationDate.startsWith(`${year}-`)
      || !Number.isFinite(entry.amount) || (entry.direction !== 'Income' && entry.direction !== 'Expense')
      || (entry.sign !== 1 && entry.sign !== -1)))) {
    throw new Error('Не удалось подтвердить записи налогового регистра.');
  }
  return book;
};

function Panel<T>({ title, headingRef, result, controls, children, footer, retry }: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  result: Result<T> | null;
  controls?: ReactNode;
  children: (data: T) => ReactNode;
  footer?: ReactNode;
  retry?: { label: string; onClick: () => void };
}) {
  return (
    <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="text-lg font-semibold text-slate-900">{title}</h2>
        {controls}
      </div>
      {result === null ? <p role="status" className="text-sm text-slate-500">Загрузка…</p>
        : 'error' in result ? (
          <>
            <p role="alert" className="text-sm text-red-700">{result.error}</p>
            {retry && <button type="button" className="mt-2 text-sm font-medium text-indigo-700 underline" onClick={retry.onClick}>
              {retry.label}
            </button>}
          </>
        )
          : children(result.data)}
      {footer}
    </section>
  );
}

function Metrics({ rows, wide = false }: { rows: Array<[string, ReactNode]>; wide?: boolean }) {
  return (
    <dl className={`grid grid-cols-1 gap-2 sm:grid-cols-2 ${wide ? 'xl:grid-cols-3' : ''}`}>
      {rows.map(([label, value]) => (
        <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
          <dt className="text-sm text-slate-600">{label}</dt>
          <dd className="break-words text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const plannedTaxPageSize = 5;
type PlannedTaxOperation = { date: string; companyId?: number | null };
type OperationSelection = { id: number; plannedTax?: PlannedTaxOperation };

const loadPlannedTaxPayments = async ({ from, to, page, companyId }: Period & { page: number; companyId?: number },
  signal: AbortSignal) => {
  const result = await apiService.getPlannedTaxPayments({
    from, to, page, pageSize: plannedTaxPageSize, ...(companyId !== undefined && { companyId }),
  }, { signal });
  if (!Array.isArray(result?.items) || result.page !== page || result.pageSize !== plannedTaxPageSize
    || !Number.isSafeInteger(result.total) || result.total < 0
    || result.items.length !== Math.min(plannedTaxPageSize, Math.max(0, result.total - (page - 1) * plannedTaxPageSize))) {
    throw new Error('Сервер не подтвердил страницу плановых налоговых платежей.');
  }
  if ((result.companyId ?? undefined) !== companyId
    || (companyId !== undefined && result.items.some(item => item?.companyId !== companyId))) {
    throw new Error('Сервер не подтвердил выбор компании. Повторите загрузку.');
  }
  const seenIds = new Set<number>();
  for (const item of result.items) {
    const day = typeof item?.date === 'string' ? item.date.slice(0, 10) : '';
    const timestamp = Date.parse(day);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to
      || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day
      || !Number.isSafeInteger(item.id) || item.id <= 0 || seenIds.has(item.id)
      || !Number.isFinite(item.amount) || item.amount <= 0
      || (item.currency != null && typeof item.currency !== 'string')
      || (item.purpose != null && typeof item.purpose !== 'string')) {
      throw new Error('Сервер вернул неверные данные планового налогового платежа.');
    }
    seenIds.add(item.id);
  }
  if (result.byCurrency != null) {
    if (!Array.isArray(result.byCurrency)) throw new Error('Сервер не подтвердил итоги плановых налоговых платежей.');
    const currencies = new Set<string | null>();
    let counted = 0;
    for (const row of result.byCurrency) {
      const currency = row?.currency ?? null;
      if (!row || currencies.has(currency) || !Number.isSafeInteger(row.count) || row.count <= 0
        || (currency === null ? row.amount != null
          : typeof currency !== 'string' || !currency.trim() || typeof row.amount !== 'number' || !Number.isFinite(row.amount) || row.amount <= 0)) {
        throw new Error('Сервер не подтвердил итоги плановых налоговых платежей.');
      }
      currencies.add(currency);
      counted += row.count;
    }
    if (counted !== result.total) throw new Error('Сервер не подтвердил итоги плановых налоговых платежей.');
  }
  return result;
};

function PlannedTaxPayments({ today, refreshCount, onOpen, view, onViewChange }: {
  today: string; refreshCount: number; onOpen: (selection: OperationSelection) => void;
  view?: PlannedTaxView; onViewChange: (view: PlannedTaxView) => void;
}) {
  const [retry, setRetry] = useState(0);
  const [loadedCompanies, setLoadedCompanies] = useState<{ day: string; refresh: number; companies: { id: number; name: string }[] }>();
  const companyId = view?.companyId;
  const page = view?.page?.from === today ? view.page.number : 1;
  const to = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * millisecondsPerDay).toISOString().slice(0, 10);
  const key = useMemo(() => ({ from: today, to, page, companyId, refreshCount, retry }), [today, to, page, companyId, refreshCount, retry]);
  const result = useOverviewData(true, key, loadPlannedTaxPayments);
  const data = result && 'data' in result ? result.data : null;
  const companies = data ? data.companies ?? []
    : loadedCompanies?.day === today && loadedCompanies.refresh === refreshCount ? loadedCompanies.companies : [];
  useEffect(() => {
    if (data) setLoadedCompanies({ day: today, refresh: refreshCount, companies: data.companies ?? [] });
  }, [data, today, refreshCount]);
  const companyNames = new Map(companies.map(company => [company.id, company.name.trim() || `Компания №${company.id}`]));
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : page;
  const recoverPage = data?.items.length === 0 && page > lastPage;
  useEffect(() => {
    if (recoverPage) onViewChange({ companyId, page: { from: today, number: lastPage } });
  }, [companyId, recoverPage, today, lastPage, onViewChange]);

  return <Panel title="Плановые налоговые платежи" result={recoverPage ? null : result}
    controls={(companyNames.size > 0 || companyId !== undefined) && (
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Компания по налоговым платежам
        <select className="rounded border border-slate-300 px-2 py-1" value={companyId ?? ''} onChange={event => {
          const value = event.target.value;
          const next = Number(value);
          if (!value || companyNames.has(next)) onViewChange({ companyId: value ? next : undefined });
        }}>
          <option value="">Все платежи</option>
          {companyId !== undefined && !companyNames.has(companyId) && <option value={companyId}>Выбранная компания</option>}
          {Array.from(companyNames, ([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    )}
    retry={{ label: 'Повторить загрузку налоговых платежей', onClick: () => setRetry(value => value + 1) }}
    footer={<OverviewPagination label="Страницы плановых налоговых платежей" page={page} displayedPage={data?.page}
      total={data?.total ?? 0} pageSize={data?.pageSize ?? plannedTaxPageSize}
      onPageChange={next => onViewChange({ companyId, page: { from: today, number: next } })} />}>
    {({ items, byCurrency }) => <>
      <p className="mb-2 text-sm text-slate-600">
        С {toRuDate(today)} по {toRuDate(to)}. Суммы и даты взяты из расходных операций «План» с категорией «Налоги и сборы».
      </p>
      {byCurrency && byCurrency.length > 0 && (
        <div className="mb-2 rounded-lg bg-slate-50 p-3 text-sm">
          <h3 className="font-semibold text-slate-900">Итого за весь период</h3>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
            {byCurrency.map(({ currency, count, amount }) => (
              <li key={currency ?? ''}>{currency && amount != null
                ? <span className="font-medium tabular-nums">{money(amount, currency)}</span>
                : <>Платежей без указанной валюты: {count}</>}</li>
            ))}
          </ul>
        </div>
      )}
      {items.length === 0 ? <p className="text-sm text-slate-600">На этот период налоговых платежей в плане нет.</p>
        : <ul className="divide-y divide-slate-100 text-sm">{items.map(item => (
          <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
            <div className="min-w-0">
              <button type="button" className="break-words text-left font-medium text-indigo-700 hover:underline"
                onClick={() => onOpen({ id: item.id, plannedTax: { date: item.date, companyId: item.companyId } })}>
                {item.purpose?.trim() || `Операция №${item.id}`}
              </button>
              <p className="text-slate-600">Плановая дата {toRuDate(item.date.slice(0, 10))}</p>
              {item.companyId !== undefined && (
                <p className="text-slate-600">{item.companyId === null
                  ? 'Компания не указана' : companyNames.get(item.companyId) ?? `Компания №${item.companyId}`}</p>
              )}
            </div>
            <span className="font-medium tabular-nums">{money(item.amount, item.currency?.trim().toUpperCase())}</span>
          </li>
        ))}</ul>}
    </>}
  </Panel>;
}

function InvoiceTotal({ count, amount }: { count: number; amount: number }) {
  return (
    <>
      <span>{count}</span>
      <span className="block text-sm font-medium text-slate-700">{money(amount, 'RUB')}</span>
    </>
  );
}

const workflowShareFormat = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });

function WorkflowCounts<T extends string>({ title, rows, labels, onOpen, expanded, onToggle, status }: {
  title: string;
  rows?: DocumentWorkflowStatusCount<T>[];
  labels: Record<T, string>;
  onOpen?: (status: T) => void;
  expanded?: boolean;
  onToggle?: (open: boolean) => void;
  status?: ReactNode;
}) {
  if (!rows && !onToggle) return null;
  const sorted = [...(rows ?? [])].sort((left, right) => right.count - left.count
    || (left.status ?? '').localeCompare(right.status ?? ''));
  const total = sorted.reduce((sum, row) => sum + row.count, 0);
  return (
    <details open={expanded} className="mt-3 text-sm" onToggle={onToggle && (event => {
      if (event.currentTarget.open !== expanded) onToggle(event.currentTarget.open);
    })}>
      <summary className="cursor-pointer font-medium text-slate-700">{title}</summary>
      {status}
      {rows && (total === 0 ? <p className="mt-2 text-slate-600">За выбранный период документов нет.</p> : (
        <dl className="mt-2 space-y-2">
          {sorted.map(({ status, count }) => {
            const label = status ? labels[status] : undefined;
            const share = count / total;
            return <div key={status ?? 'unknown'} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
              <dt>{status && label && onOpen ? (
                <button type="button" className="text-left text-indigo-700 hover:underline" onClick={() => onOpen(status)}>{label}</button>
              ) : label ?? 'Статус не распознан'}</dt>
              <dd className="text-right tabular-nums">{count} <span className="ml-1 text-xs text-slate-600">({workflowShareFormat.format(share)})</span></dd>
              <dd aria-hidden="true" className="col-span-full h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-indigo-500" style={{ width: `${share * 100}%` }} />
              </dd>
            </div>;
          })}
        </dl>
      ))}
    </details>
  );
}

const loadInvoiceWorkflowCounts = ({ from, to, type }: Period & { type: Invoice['type'] }, signal: AbortSignal) =>
  apiService.getAccountsRegistry({ from, to, type, workflowCountsOnly: true, pageSize: 1 }, { signal });

function InvoiceWorkflowCounts({ type, period, labels, onOpen, expanded, onToggle }: {
  type: Invoice['type'];
  period: Period & { refreshCount: number };
  labels: Record<InvoiceWorkflowStatus, string>;
  onOpen?: (status: InvoiceWorkflowStatus) => void;
  expanded: boolean;
  onToggle: (open: boolean) => void;
}) {
  const [retry, setRetry] = useState(0);
  const key = useMemo(() => ({ ...period, type, retry }), [period, type, retry]);
  const result = useOverviewData(expanded, key, loadInvoiceWorkflowCounts);
  const rows = result && 'data' in result ? result.data.byWorkflowStatus : undefined;
  return <WorkflowCounts<InvoiceWorkflowStatus>
    title={type === 'Income' ? 'Статусы доходных счетов' : 'Статусы расходных счетов'}
    rows={rows} labels={labels} onOpen={onOpen} expanded={expanded} onToggle={onToggle}
    status={expanded && (result === null ? <p role="status" className="mt-2">Загрузка статусов…</p>
      : rows === undefined && <div className="mt-2 space-y-1">
        <p role="alert" className="text-red-700">{'error' in result ? result.error : 'Сводка статусов недоступна.'}</p>
        <button type="button" className="text-indigo-700 underline" onClick={() => setRetry(value => value + 1)}>Повторить загрузку статусов</button>
      </div>)} />;
}

function RecentInvoices({ type, period, refreshCount, onOpenInvoice, returnToInvoice, onInvoiceReturnHandled,
  expanded, onExpandedChange, page, onPageChange, listFilter, expectedSummary }: {
  type: Invoice['type'];
  period: Period & { debtAsOf?: string };
  refreshCount: number;
  onOpenInvoice: (id: number, type: Invoice['type'], listFilter?: InvoiceListFilter) => void;
  returnToInvoice?: InvoiceReturn;
  onInvoiceReturnHandled: () => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  page: number;
  onPageChange: (page: number) => void;
  listFilter?: InvoiceListFilter;
  expectedSummary?: { count?: number; amount?: number; onRefresh: () => void };
}) {
  const { from, to, debtAsOf } = period;
  const [retry, setRetry] = useState(0);
  const summaryRef = useRef<HTMLElement>(null);
  const invoiceButtonRef = useRef<HTMLButtonElement>(null);
  const returnInvoiceId = returnToInvoice?.type === type && returnToInvoice.from === from
    && returnToInvoice.to === to && returnToInvoice.listFilter === listFilter ? returnToInvoice.id : undefined;
  const key = useMemo(() => ({ from, to, type, page, refreshCount, retry, listFilter, debtAsOf }),
    [from, to, type, page, refreshCount, retry, listFilter, debtAsOf]);
  const result = useOverviewData(expanded, key, loadRecentInvoices);
  const data = result && 'data' in result ? result.data : null;
  const debtFilter = listFilter === 'outstanding' || listFilter === 'overdue' ? listFilter : undefined;
  const paidOnly = listFilter === 'paid';
  const summaryMismatch = data !== null && expectedSummary !== undefined
    && ((expectedSummary.count !== undefined && data.total !== expectedSummary.count)
      || (data.debtAmount != null && expectedSummary.amount !== undefined
        && Math.round(data.debtAmount * 100) !== Math.round(expectedSummary.amount * 100)));
  const displayedPage = data?.page ?? page;
  useEffect(() => {
    if (!summaryMismatch && displayedPage >= 1 && displayedPage < page) onPageChange(displayedPage);
  }, [summaryMismatch, displayedPage, onPageChange, page]);
  useEffect(() => {
    if (returnInvoiceId === undefined || !data || summaryMismatch || displayedPage !== page) return;
    if (document.activeElement === document.body) {
      (invoiceButtonRef.current ?? summaryRef.current)?.focus();
    }
    onInvoiceReturnHandled();
  }, [data, displayedPage, onInvoiceReturnHandled, page, returnInvoiceId, summaryMismatch]);
  return (
    <details className="mt-3 text-sm" open={expanded} onToggle={event => {
      const open = event.currentTarget.open;
      if (open === expanded) return;
      if (!open && returnInvoiceId !== undefined) onInvoiceReturnHandled();
      onExpandedChange(open);
    }}>
      <summary ref={summaryRef} tabIndex={0} className="cursor-pointer font-medium text-slate-700">
        {paidOnly ? 'Посмотреть полностью оплаченные счета'
          : debtFilter === 'overdue' ? 'Посмотреть просроченные счета' : debtFilter === 'outstanding' ? 'Посмотреть счета с остатком'
          : type === 'Income' ? 'Последние доходные счета' : 'Последние расходные счета'}
      </summary>
      {expanded && (
        <div className="mt-2">
          {result === null ? <p role="status" className="text-slate-600">Загрузка счетов…</p>
            : 'error' in result ? <div role="alert" className="text-red-700">
              <p>{result.error}</p>
              <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Повторить загрузку счетов</button>
            </div>
              : summaryMismatch ? <div role="alert" className="text-amber-900">
                <p>Сводка и список счетов расходятся. Обновите обзор.</p>
                <button type="button" className="underline" onClick={expectedSummary?.onRefresh}>Обновить обзор</button>
              </div>
              : result.data.items.length === 0 ? <p className="text-slate-600">
                {paidOnly ? 'За выбранный период полностью оплаченных счетов нет.'
                  : debtFilter === 'overdue' ? 'За выбранный период просроченных счетов нет.'
                  : debtFilter === 'outstanding' ? 'За выбранный период счетов с остатком нет.' : 'За выбранный период счетов нет.'}
              </p>
                : <>
                  <ul className="divide-y divide-slate-100">
                    {result.data.items.map(invoice => {
                      const names = type === 'Income'
                        ? [invoice.clientName, invoice.legalEntityName, invoice.counterpartyName]
                        : [invoice.counterpartyName, invoice.expenseLegalEntityName, invoice.expenseClientName, invoice.legalEntityName, invoice.clientName];
                      const name = names.find(value => value?.trim())?.trim();
                      const date = toRuDate(invoice.date);
                      const overdue = invoice.overdueOutstanding ?? 0;
                      const amount = paidOnly ? invoice.paidAmount || Math.max(0, invoice.amount)
                        : debtFilter ? invoice.outstandingAmount ?? null : invoice.amount;
                      return (
                        <li key={invoice.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                          <div className="min-w-0">
                            <button type="button" ref={invoice.id === returnInvoiceId ? invoiceButtonRef : undefined}
                              className="break-words text-left font-medium text-indigo-700 hover:underline"
                              onClick={() => onOpenInvoice(invoice.id, type, listFilter)}>
                              {invoice.number?.trim() ? `Счёт № ${invoice.number.trim()}` : 'Счёт без номера'}
                            </button>
                            <p className="break-words text-xs text-slate-600">
                              <time dateTime={invoice.date.slice(0, 10)}>{date}</time>
                              {name && ` · ${name}`}
                            </p>
                          </div>
                          <div className="whitespace-nowrap text-right tabular-nums">
                            <p>
                              {paidOnly ? 'Оплачено ' : debtFilter ? 'Остаток ' : ''}
                              {money(amount, 'RUB')}
                            </p>
                            {debtFilter && overdue > 0 && (
                              <p className="text-xs text-rose-700">Просрочено {money(overdue, 'RUB')}</p>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {result.data.total > result.data.items.length && (
                    <p className="mt-1 text-xs text-slate-600">Показано {result.data.items.length} из {result.data.total} счетов.</p>
                  )}
                </>}
          {!summaryMismatch && <OverviewPagination label={paidOnly ? 'Страницы полностью оплаченных счетов' : debtFilter === 'overdue' ? 'Страницы просроченных счетов'
            : debtFilter === 'outstanding' ? 'Страницы счетов с остатком' : type === 'Income' ? 'Страницы доходных счетов' : 'Страницы расходных счетов'}
            page={displayedPage} total={data?.total ?? 0}
            pageSize={data?.pageSize ?? recentInvoiceLimit} onPageChange={onPageChange} />}
        </div>
      )}
    </details>
  );
}

function TaxRegisterOverview({ companies, initialYear, refreshCount, view, onViewChange }: {
  companies: OwnCompanyOption[];
  initialYear: number;
  refreshCount: number;
  view?: TaxRegisterView;
  onViewChange: (view: TaxRegisterView) => void;
}) {
  const [retry, setRetry] = useState(0);
  const entriesId = useId();
  const companyId = companies.find(company => company.id === view?.companyId)?.id
    ?? companies.find(company => company.isDefault)?.id ?? companies[0]?.id ?? null;
  const yearValue = view?.year ?? String(initialYear);
  const year = Number(yearValue);
  const validYear = /^\d{4}$/.test(yearValue) && year >= 2000 && year <= 2100;
  const expanded = view?.expanded === true;
  const page = expanded && view && view.companyId === companyId && view.year === yearValue ? view.page ?? 1 : 1;
  const updateView = (changes: TaxRegisterView) => {
    if (companyId !== null) onViewChange({ companyId, year: yearValue, expanded, page, ...changes });
  };
  const bookKey = useMemo(() => ({ companyId, year, refreshCount, retry, page, pageSize: expanded ? taxEntriesPageSize : 1 }),
    [companyId, year, refreshCount, retry, page, expanded]);
  const result = useOverviewData(companyId !== null && validYear, bookKey, loadTaxBook);
  const book = result && 'data' in result ? result.data : null;
  const lastPage = book ? Math.max(1, Math.ceil(book.totals.entries / taxEntriesPageSize)) : page;
  // The server reads totals and rows separately. Keep a page that still contains records.
  const recoverPage = expanded && book?.entries.length === 0 && page > lastPage;
  useEffect(() => {
    if (recoverPage && companyId !== null) {
      onViewChange({ companyId, year: yearValue, expanded, page: lastPage });
    }
  }, [recoverPage, companyId, yearValue, expanded, lastPage, onViewChange]);
  if (companyId === null) return <p className="text-sm text-slate-600">В настройках пока нет активных собственных компаний.</p>;

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="grid min-w-0 gap-1 text-sm text-slate-700">Компания
          <select className="max-w-full rounded-lg border border-slate-300 px-3 py-2" value={companyId} onChange={event => {
            updateView({ companyId: Number(event.target.value), page: 1 });
          }}>
            {companies.map(company => <option key={company.id} value={company.id}>{company.shortName}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm text-slate-700">Год налогового регистра
          <input type="number" min={2000} max={2100} step={1} className="w-32 rounded-lg border border-slate-300 px-3 py-2"
            value={yearValue} onChange={event => updateView({ year: event.target.value, page: 1 })} />
        </label>
      </div>
      {!validYear ? <p role="alert" className="text-sm text-red-700">Укажите год от 2000 до 2100.</p>
        : !result ? <p role="status" className="text-sm text-slate-500">Загрузка налогового регистра…</p>
          : 'error' in result ? <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="text-red-700">{result.error}</p>
              <button type="button" className="font-medium text-indigo-700 underline" onClick={() => setRetry(value => value + 1)}>Повторить</button>
            </div>
            : <>
                <p className="mb-3 text-sm text-slate-600">Данные утверждённых записей за {year} год. Суммы начисленных налогов и сроки уплаты в регистре не отражаются.</p>
                <Metrics rows={[
                  ['Доходы по регистру', money(result.data.totals.income, 'RUB')],
                  ['Расходы по регистру', money(result.data.totals.expense, 'RUB')],
                  ['Разница между доходами и расходами', money(result.data.totals.taxBase, 'RUB')],
                  ['Статус года', result.data.isClosed ? 'Закрыт' : 'Открыт'],
                ]} />
              </>}
      <TaxRegisterExport key={`${companyId}:${yearValue}`} companyId={companyId} year={year}
        enabled={validYear && result !== null && 'data' in result} />
      {validYear && (
        <>
          <button type="button" aria-expanded={expanded} aria-controls={entriesId}
            className="mt-3 text-sm font-medium text-indigo-700 underline"
            onClick={() => updateView({ expanded: !expanded, page: 1 })}>
            {expanded ? 'Скрыть записи регистра' : 'Показать записи регистра'}
          </button>
          <div id={entriesId} hidden={!expanded} className="mt-3">
            {expanded && book && !recoverPage && (
              <>
                {book.entries.length ? <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Утверждённые записи налогового регистра за {year} год</caption>
                    <thead><tr>
                      <th scope="col" className="px-1 py-2">Дата</th>
                      <th scope="col" className="px-1 py-2">Документ или описание</th>
                      <th scope="col" className="px-1 py-2">Статья</th>
                      <th scope="col" className="px-1 py-2">Графа</th>
                      <th scope="col" className="px-1 py-2 text-right">Сумма</th>
                    </tr></thead>
                    <tbody className="divide-y">
                      {book.entries.map(entry => <tr key={entry.id}>
                        <td className="whitespace-nowrap px-1 py-2"><time dateTime={entry.operationDate}>{toRuDate(entry.operationDate)}</time></td>
                        <td className="break-words px-1 py-2">
                          {entry.documentRef || entry.description || `Запись №${entry.id}`}
                          {entry.bankStatementOperationId != null && (
                            <div className="text-xs text-slate-600">Операция выписки №{entry.bankStatementOperationId}</div>
                          )}
                          {entry.correctsEntryId != null && (
                            <div className="text-xs text-slate-600">Исправляет запись №{entry.correctsEntryId}</div>
                          )}
                        </td>
                        <td className="break-words px-1 py-2">{entry.category?.trim() || '—'}</td>
                        <td className="px-1 py-2">{entry.direction === 'Income' ? 'Доход' : 'Расход'}
                          {entry.type === 'Correction' && ' (корректировка)'}</td>
                        <td className="whitespace-nowrap px-1 py-2 text-right">{money(entry.sign * entry.amount, 'RUB')}</td>
                      </tr>)}
                    </tbody>
                  </table>
                </div> : <p className="text-sm text-slate-600">{page === 1
                  ? 'За выбранный год нет утверждённых записей.' : 'На этой странице записей нет.'}</p>}
                <OverviewPagination label="Страницы налогового регистра" page={page} total={book.totals.entries}
                  pageSize={taxEntriesPageSize} onPageChange={page => updateView({ page })} />
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}

function TaxRegisterExport({ companyId, year, enabled }: { companyId: number; year: number; enabled: boolean }) {
  const owner = useDocumentDeliveryOwner(`${companyId}:${year}`);
  const [error, setError] = useState<{ scope: string; message: string } | null>(null);

  const download = async (format: 'csv' | 'xlsx') => {
    const operation = owner.begin(format);
    if (!operation) return;
    setError(null);
    try {
      const blob = await apiService.downloadTaxRegisterExport(companyId, year, format);
      if (operation.isCurrent()) downloadBlob(blob, `kudir-${year}.${format}`);
    } catch (error) {
      if (operation.isCurrent()) {
        setError({ scope: owner.scope, message: extractDisplayErrorMessage(error, 'Не удалось выгрузить регистр.') });
      }
    } finally {
      operation.finish();
    }
  };

  if (!enabled) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <button type="button" className="rounded-lg border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        disabled={owner.busy} onClick={() => void download('csv')}>Выгрузить CSV</button>
      <button type="button" className="rounded-lg border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        disabled={owner.busy} onClick={() => void download('xlsx')}>Выгрузить XLSX</button>
      {owner.busy && <span role="status" className="text-slate-600">Подготовка выгрузки…</span>}
      {error?.scope === owner.scope && <p role="alert" className="text-red-700">{error.message}</p>}
    </div>
  );
}

function balanceCompanyOptions(rows: MoneyOperationAccountSummary[]) {
  const names = new Map<number, string>();
  for (const row of rows) {
    if (row.moneyAccountId == null || row.companyId == null) continue;
    const name = row.companyName?.trim();
    if (name || !names.has(row.companyId)) names.set(row.companyId, name || `Компания №${row.companyId}`);
  }
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return Array.from(names, ([id, name]) => ({
    id, name: (counts.get(name) ?? 0) > 1 ? `${name} · №${id}` : name,
  })).sort((left, right) => left.name.localeCompare(right.name, 'ru'));
}

function BalancesBySource({
  rows, startDate, endDate, companyId, expandedSources = [], returnTo, returnRef, onCompanyChange, onSourceToggle, onOpenSource, onOpenAccount,
}: {
  rows: MoneyOperationAccountSummary[];
  startDate: string;
  endDate: string;
  companyId?: number;
  expandedSources?: MoneyOperationSource[];
  returnTo?: BalanceReturn;
  returnRef: Ref<HTMLButtonElement>;
  onCompanyChange: (id?: number) => void;
  onSourceToggle: (source: MoneyOperationSource, expanded: boolean) => void;
  onOpenSource: (source: MoneyOperationSource) => void;
  onOpenAccount?: (source: MoneyOperationSource, accountId: number) => void;
}) {
  const grouped = new Map<MoneyOperationSource, {
    amounts: Map<string, number>;
    accounts: Array<{ id: number; companyId: number; name: string; currency: string; openingBalance: number | null; balance: number }>;
  }>();
  const totals = new Map<string, number>();
  const openingTotals = new Map<string, number | null>();
  const companies = balanceCompanyOptions(rows);
  const companyNames = new Map(companies.map(company => [company.id, company.name]));
  let excluded = false;
  for (const row of rows) {
    if (companyId !== undefined && row.companyId !== companyId) continue;
    if (!Object.hasOwn(sources, row.source) || row.currencyStatus !== 'single'
      || row.moneyAccountId == null || row.companyId == null
      || !row.currency || !/^[A-Z]{3}$/.test(row.currency)
      || row.endBalance == null || !Number.isFinite(row.endBalance)) {
      excluded = true;
      continue;
    }
    const group = grouped.get(row.source) ?? { amounts: new Map<string, number>(), accounts: [] };
    group.amounts.set(row.currency, (group.amounts.get(row.currency) ?? 0) + row.endBalance);
    group.accounts.push({
      id: row.moneyAccountId, companyId: row.companyId, name: row.accountName, currency: row.currency,
      openingBalance: row.startBalance, balance: row.endBalance,
    });
    grouped.set(row.source, group);
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.endBalance);
    const opening = openingTotals.get(row.currency);
    openingTotals.set(row.currency, opening === null || row.startBalance == null || !Number.isFinite(row.startBalance)
      ? null : (opening ?? 0) + row.startBalance);
  }

  return (
    <>
      <p className="mb-2 text-sm text-slate-600">
        Остатки по привязанным денежным счетам на конец дня <time dateTime={endDate}>{toRuDate(endDate)}</time>.
        Начало периода: <time dateTime={startDate}>{toRuDate(startDate)}</time>.
      </p>
      {(companies.length > 0 || companyId !== undefined) && (
        <label className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          Компания по остаткам
          <select className="rounded border border-slate-300 px-2 py-1" value={companyId ?? ''} onChange={event => {
            const value = event.target.value;
            if (!value || companyNames.has(Number(value))) onCompanyChange(value ? Number(value) : undefined);
          }}>
            <option value="">Все компании</option>
            {companyId !== undefined && !companyNames.has(companyId) && <option value={companyId}>Выбранная компания</option>}
            {companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
          </select>
        </label>
      )}
      {excluded && <p className="mb-2 text-sm text-amber-800">Строки без подтверждённой валюты, источника, остатка или привязки к счёту и компании исключены.</p>}
      {grouped.size === 0 ? <p className="text-sm text-slate-600">Нет остатков с подтверждённой валютой.</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {(Object.keys(sources) as MoneyOperationSource[]).map(source => {
            const group = grouped.get(source);
            if (!group) return null;
            const { amounts, accounts } = group;
            const nameCounts = new Map<string, number>();
            for (const account of accounts) nameCounts.set(account.name, (nameCounts.get(account.name) ?? 0) + 1);
            return (
              <li key={source} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                {companyId === undefined
                  ? <button type="button" ref={returnTo?.source === source && returnTo.accountId === undefined ? returnRef : undefined}
                      className="font-medium text-indigo-700 hover:underline" onClick={() => onOpenSource(source)}>
                    {sources[source].label}
                  </button>
                  : <span className="font-medium text-slate-900">{sources[source].label}</span>}
                <ul aria-label={`Остатки по валютам · ${sources[source].label}`} className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                  {Array.from(amounts).sort(([left], [right]) => left.localeCompare(right)).map(([currency, amount]) => (
                    <li key={currency}>{money(amount, currency)}</li>
                  ))}
                </ul>
                <details className="w-full text-sm" open={expandedSources.includes(source)}
                  onToggle={event => {
                    if (event.currentTarget.open !== expandedSources.includes(source)) {
                      onSourceToggle(source, event.currentTarget.open);
                    }
                  }}>
                  <summary className="cursor-pointer text-slate-700">{`Счета · ${sources[source].label}`} ({accounts.length})</summary>
                  <ul className="mt-1 divide-y rounded border bg-slate-50 px-2">
                    {accounts.map(account => {
                      const label = (nameCounts.get(account.name) ?? 0) > 1
                        ? `${account.name} · №${account.id}` : account.name || `Счёт №${account.id}`;
                      return <li key={`${account.companyId}:${account.id}:${account.currency}`}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                        <div className="min-w-0">
                          {onOpenAccount
                            ? <button type="button"
                                ref={returnTo?.source === source && returnTo.accountId === account.id ? returnRef : undefined}
                                className="break-words text-left font-medium text-indigo-700 hover:underline"
                                onClick={() => onOpenAccount(source, account.id)}>{label}</button>
                            : <span className="break-words">{label}</span>}
                          <p className="break-words text-xs text-slate-600">{companyNames.get(account.companyId)}</p>
                        </div>
                        <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
                          <div><dt className="text-slate-600">На начало</dt><dd>{money(account.openingBalance, account.currency)}</dd></div>
                          <div><dt className="text-slate-600">На конец</dt><dd>{money(account.balance, account.currency)}</dd></div>
                        </dl>
                      </li>;
                    })}
                  </ul>
                </details>
              </li>
            );
          })}
          <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-b-lg bg-slate-50 px-2 py-2 font-semibold text-slate-900">
            <span>На начало по показанным счетам</span>
            <ul aria-label="Итого на начало по валютам" className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              {Array.from(openingTotals).sort(([left], [right]) => left.localeCompare(right)).map(([currency, amount]) => (
                <li key={currency}>{amount === null ? `${currency} · нет подтверждённой суммы` : money(amount, currency)}</li>
              ))}
            </ul>
          </li>
          <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-b-lg bg-slate-50 px-2 py-2 font-semibold text-slate-900">
            <span>Итого по показанным счетам</span>
            <ul aria-label="Итого по валютам" className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
              {Array.from(totals).sort(([left], [right]) => left.localeCompare(right)).map(([currency, amount]) => (
                <li key={currency}>{money(amount, currency)}</li>
              ))}
            </ul>
          </li>
        </ul>
      )}
    </>
  );
}

const loadRecentOperation = async ({ id, plannedTax }: OperationSelection, signal: AbortSignal) => {
  const operation = await apiService.getMoneyOperation(id, signal);
  if (operation?.id !== id) throw new Error('Сервер вернул другую денежную операцию.');
  if (plannedTax && (operation.accountingType !== 'Plan' || operation.direction !== 'Expense'
    || operation.isInternalTransfer || !(operation.amount > 0)
    || (operation.effectiveCategoryName ?? operation.categoryName)?.trim() !== 'Налоги и сборы'
    || operation.date?.slice(0, 10) !== plannedTax.date.slice(0, 10)
    || (plannedTax.companyId !== undefined && (operation.moneyAccount?.companyId ?? null) !== plannedTax.companyId))) {
    throw new Error('Налоговый платёж изменился. Закройте карточку и нажмите «Обновить» в обзоре.');
  }
  return operation;
};

const loadConfirmedTransfer = (id: number, signal: AbortSignal) => apiService.getConfirmedMoneyTransferPair(id, signal);

function RecentOperationDetail({ selection, onClose, onOpenInvoice, onOpenOperation }: {
  selection: OperationSelection;
  onClose: () => void;
  onOpenInvoice?: OverviewProps['onOpenInvoice'];
  onOpenOperation: (id: number) => void;
}) {
  const { id } = selection;
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const timeZoneId = useUserTimeZone();
  const handleKeyDown = useModalFocusTrap(dialogRef, true, onClose, closeRef);
  const result = useOverviewData(true, selection, loadRecentOperation);
  const operation = result && 'data' in result ? result.data : null;
  const confirmedTransfer = operation?.isInternalTransfer === true
    && (operation.direction === 'Expense' || operation.direction === 'Income');
  const transferResult = useOverviewData(confirmedTransfer, id, loadConfirmedTransfer);
  const otherSide = transferResult && 'data' in transferResult && Array.isArray(transferResult.data) && transferResult.data.length === 1
    ? transferResult.data[0] : null;
  const pairedOperation = otherSide?.isInternalTransfer && otherSide.direction === (operation?.direction === 'Income' ? 'Expense' : 'Income')
    && Number.isSafeInteger(otherSide.id) && otherSide.id > 0 && otherSide.id !== id ? otherSide : null;
  const invoiceId = operation?.isInvoiceLinkProtected ? null : operation?.linkedInvoiceId;
  const invoiceType = operation?.direction;
  const canViewAllocation = onOpenInvoice && operation?.matchStatus === 'Matched' && invoiceId && invoiceId > 0
    && (invoiceType === 'Income' || invoiceType === 'Expense');
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Денежная операция"
        onKeyDown={handleKeyDown} className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Денежная операция №{id}</h2>
          <button ref={closeRef} type="button" onClick={onClose}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm">К обзору</button>
        </div>
        {!result ? <p role="status" className="mt-3 text-sm text-slate-600">Загружаем операцию…</p>
          : 'error' in result ? <p role="alert" className="mt-3 text-sm text-red-700">{result.error}</p>
            : <div className="mt-3">
                <Metrics rows={[
                  ['Операция', result.data.isInternalTransfer || result.data.direction === 'Transfer' ? internalTransferLabel
                    : result.data.direction === 'Income' ? 'Поступление' : 'Списание'],
                  ...(result.data.accountingType === 'Plan' ? [['Учёт', 'План'] as [string, ReactNode]] : []),
                  ['Сумма', money(result.data.amount, result.data.currency?.trim().toUpperCase())],
                  ['Дата операции', toRuDate(result.data.date)],
                  ['Денежный счёт', result.data.moneyAccount?.name || result.data.accountName || '—'],
                  ['Контрагент', result.data.counterpartyName || '—'],
                  ['Назначение', result.data.purpose || '—'],
                ]} />
                {confirmedTransfer && (
                  <section aria-label="Вторая операция перевода" className="mt-3 rounded border p-3 text-sm">
                    <h3 className="font-semibold">Вторая операция перевода</h3>
                    {!transferResult ? <p role="status">Загружаем связанную операцию…</p>
                      : 'error' in transferResult ? <p role="alert">{transferResult.error}</p>
                        : pairedOperation ? (
                          <div className="mt-2 space-y-2">
                            <Metrics rows={[
                              ['Денежный счёт', pairedOperation.moneyAccountName || pairedOperation.accountName || '—'],
                              ['Дата операции', toRuDate(pairedOperation.date)],
                              ['Операция', pairedOperation.direction === 'Income' ? 'Зачисление' : 'Списание'],
                            ]} />
                            <button type="button" className="font-medium text-indigo-700 hover:underline"
                              onClick={() => onOpenOperation(pairedOperation.id)}>Открыть операцию №{pairedOperation.id}</button>
                          </div>
                        ) : <p>Связанная операция недоступна.</p>}
                  </section>
                )}
                {!canViewAllocation && onOpenInvoice && invoiceId && invoiceId > 0 && (invoiceType === 'Income' || invoiceType === 'Expense') && (
                  <button type="button" className="mt-3 text-sm font-medium text-indigo-700 hover:underline"
                    onClick={() => { onClose(); onOpenInvoice(invoiceId, invoiceType); }}>
                    Открыть связанный счёт
                  </button>
                )}
                {canViewAllocation && (
                  <InvoiceAllocationHistory operationId={id} invoiceId={invoiceId} timeZoneId={timeZoneId}
                    onOpenInvoice={allocatedInvoiceId => { onClose(); onOpenInvoice(allocatedInvoiceId, invoiceType); }} />
                )}
              </div>}
      </div>
    </div>, document.body,
  );
}

function RecentOperations({ rows, onOpenOperation, onOpenPayment }: {
  rows: MoneyOperation[];
  onOpenOperation: (id: number) => void;
  onOpenPayment?: OverviewProps['onOpenPayment'];
}) {
  if (!rows.length) return <p className="text-sm text-slate-600">За выбранный период операций нет.</p>;

  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {rows.map(row => {
        const currency = row.currency?.trim().toUpperCase();
        const incoming = row.direction === 'Income';
        const internalTransfer = row.isInternalTransfer || row.direction === 'Transfer';
        const amount = money(row.amount, currency);
        const title = row.purpose?.trim()
          || (internalTransfer ? internalTransferLabel : row.categoryName?.trim() || (incoming ? 'Поступление' : 'Расход'));
        const account = row.moneyAccountName?.trim() || row.moneyAccount?.name?.trim() || row.accountName?.trim();
        const paymentId = row.relatedPaymentId;
        const open = row.id > 0 && !row.isReadonly ? () => onOpenOperation(row.id)
          : onOpenPayment && paymentId && paymentId > 0 && !internalTransfer
            ? () => onOpenPayment(paymentId, incoming ? 'Income' : 'Expense') : undefined;
        return (
          <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
            <div className="min-w-0">
              {open ? <button type="button" className="break-words text-left font-medium text-indigo-700 hover:underline" onClick={open}>{title}</button>
                : <p className="break-words font-medium text-slate-900">{title}</p>}
              <p className="break-words text-xs text-slate-600">
                <time dateTime={row.date.slice(0, 10)}>{toRuDate(row.date)}</time>
                {internalTransfer && title !== internalTransferLabel && ` · ${internalTransferLabel}`}
                {internalTransfer ? account && ` · ${account}` : row.counterpartyName && ` · ${row.counterpartyName}`}
              </p>
            </div>
            {amount === '—' ? <span className="text-xs text-slate-600">Валюта не указана</span> : (
              <span className={`whitespace-nowrap font-medium tabular-nums ${incoming && !internalTransfer ? 'text-emerald-800' : 'text-slate-900'}`}>
                {internalTransfer ? '' : incoming ? '+' : '−'}{amount}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function DebtDocuments({ label, rows, totals, onOpen, onOpenExpenseInvoice, expanded, onToggle, page, onPageChange, onRefreshGroups,
  groupKey, supplierId, supplierName, supplierGroup, groupPage, snapshot }: {
  label: string;
  rows: DebtDocument[];
  totals: DebtGroupTotals;
  onOpen: (id: number) => void;
  onOpenExpenseInvoice?: (id: number) => void;
  expanded: boolean;
  onToggle: () => void;
  page?: number | null;
  onPageChange?: (page: number) => void;
  onRefreshGroups: (page?: number) => void;
  groupKey?: string;
  supplierId?: number;
  supplierName?: string;
  supplierGroup?: string;
  groupPage: number;
  snapshot: { from: string; refreshCount: number };
}) {
  const listId = useId();
  const [retry, setRetry] = useState(0);
  const requestedPage = page ?? 1;
  const request = useMemo(() => ({
    groupPage, page: requestedPage, snapshot, retry,
    ...(groupKey === undefined ? { supplierId, supplierName: supplierName ?? '', supplierGroup } : { groupKey }),
  }), [groupPage, requestedPage, snapshot, retry, groupKey, supplierId, supplierName, supplierGroup]);
  const paged = expanded && requestedPage > 1;
  const result = useOverviewData(paged, request, loadDebtDocuments);
  const data = result && 'data' in result ? result.data : null;
  const loaded = data && 'rows' in data ? data : null;
  const missingGroup = data && 'relocatedPage' in data ? data : null;
  const relocatedPage = missingGroup?.relocatedPage;
  const canRelocate = typeof relocatedPage === 'number' && Number.isSafeInteger(relocatedPage)
    && relocatedPage > 0 && relocatedPage !== groupPage;
  const totalsChanged = loaded !== null && !sameDebtGroupTotals(totals, loaded.totals);
  const displayedRows = paged ? (totalsChanged ? [] : loaded?.rows ?? []) : rows;
  const displayedTotal = paged ? (totalsChanged ? 0 : loaded?.totals.count ?? 0) : totals.count;
  if (!rows.length) return null;
  return (
    <div className="w-full">
      <button type="button" aria-expanded={expanded} aria-controls={listId}
        className="text-left text-sm font-medium text-indigo-700 hover:underline" onClick={onToggle}>
        {label}
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded && <>
          {paged && !result && <p role="status">Загрузка документов…</p>}
          {result && 'error' in result && <div role="alert">
            <p>{result.error}</p>
            <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Повторить загрузку документов</button>
          </div>}
          {missingGroup && <div role="status" className="mt-1 text-sm text-slate-700">
            <p>{canRelocate ? 'Контрагент переместился на другую страницу.' : 'Контрагент больше не найден на этой странице.'}</p>
            <button type="button" className="font-medium text-indigo-700 underline"
              onClick={() => onRefreshGroups(canRelocate ? relocatedPage : undefined)}>
              {canRelocate ? 'Открыть актуальную страницу' : 'Обновить список контрагентов'}
            </button>
          </div>}
          {totalsChanged && <div role="alert" className="mt-1 text-sm text-amber-900">
            <p>Задолженность по контрагенту изменилась. Обновите список, чтобы сверить её с документами.</p>
            <button type="button" className="font-medium underline" onClick={() => onRefreshGroups()}>
              Обновить задолженность
            </button>
          </div>}
          {loaded && !totalsChanged && displayedRows.length === 0 && <p>Доступных документов на этой странице нет.</p>}
          <ul className="mt-1 divide-y divide-slate-100 pl-3">
            {displayedRows.map(row => {
              const invoiceId = row.expenseInvoiceId;
              const overdue = row.overdueOutstanding ?? 0;
              return (
                <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <button type="button" className="text-left font-medium text-indigo-700 hover:underline" onClick={() => onOpen(row.id)}>
                      {row.title}
                    </button>
                    {onOpenExpenseInvoice && invoiceId != null && Number.isSafeInteger(invoiceId) && invoiceId > 0 && (
                      <button type="button" className="text-sm font-medium text-indigo-700 hover:underline"
                        onClick={() => onOpenExpenseInvoice(invoiceId)}>Открыть счёт</button>
                    )}
                    {row.descriptionPreview && <p className="basis-full break-words text-xs text-slate-600">{row.descriptionPreview}</p>}
                  </div>
                  <div className="ml-auto text-right tabular-nums">
                    <p className="text-slate-600">{toRuDate(row.date)} · {money(row.outstandingAmount, 'RUB')}</p>
                    {overdue > 0 && <p className="text-xs text-rose-700">Просрочено {money(overdue, 'RUB')}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          {displayedTotal > displayedRows.length && <p className="mt-1 text-xs text-slate-600">Показано {displayedRows.length} из {displayedTotal}.</p>}
          {!missingGroup && !totalsChanged && page != null && onPageChange && <OverviewPagination label={`Страницы документов: ${label}`}
            page={requestedPage} displayedPage={loaded?.page} total={displayedTotal} onPageChange={onPageChange} />}
        </>}
      </div>
    </div>
  );
}

function OverviewPagination({ label, page, displayedPage, total, pageSize = debtPageSize, onPageChange }: {
  label: string;
  page: number;
  displayedPage?: number | null;
  total: number;
  pageSize?: number;
  onPageChange: (page: number) => void;
}) {
  const current = displayedPage ?? page;
  if (page <= 1 && current * pageSize >= total) return null;
  return <nav aria-label={label} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
    <button type="button" className="rounded border px-2 py-1 disabled:opacity-50" disabled={page <= 1}
      onClick={() => onPageChange(Math.max(1, current - 1))}>Предыдущая страница</button>
    <span>Страница {current}</span>
    <button type="button" className="rounded border px-2 py-1 disabled:opacity-50" disabled={current * pageSize >= total}
      onClick={() => onPageChange(current + 1)}>Следующая страница</button>
  </nav>;
}

function useDebtGroupReturnFocus(initialGroup: string | undefined, ready: boolean, heading: RefObject<HTMLHeadingElement>) {
  const pending = useRef(initialGroup);
  useEffect(() => {
    if (!ready || !pending.current || !heading.current) return;
    const groupKey = pending.current;
    pending.current = undefined;
    if (document.activeElement !== document.body) return;

    const rows = heading.current.closest('section')?.querySelectorAll<HTMLElement>('[data-debt-group]');
    const row = rows && Array.from(rows).find(item => item.dataset.debtGroup === groupKey);
    (row ?? heading.current).focus();
  }, [ready, heading]);
}

const supplierKey = (supplier: PayablesSupplierGroup) =>
  supplier.groupKey ?? JSON.stringify([supplier.supplierId ?? null, supplier.supplierName]);

function SupplierDebts({ suppliers, total, asOfDate, onOpenPayment, onOpenInvoice, onLeaveForDocument, expandedGroups, onToggle, onDocumentPage, onRefreshGroups,
  documentPages, groupPage, snapshot }: {
  suppliers: PayablesSupplierGroup[];
  total: number;
  asOfDate?: string;
  onOpenPayment?: OverviewProps['onOpenPayment'];
  onOpenInvoice: OverviewProps['onOpenInvoice'];
  onLeaveForDocument?: (groupKey: string | undefined) => void;
  expandedGroups: string[];
  onToggle: (groupKey: string) => void;
  onDocumentPage: (groupKey: string, page: number) => void;
  onRefreshGroups: (page?: number) => void;
  documentPages?: Record<string, number>;
  groupPage: number;
  snapshot: { from: string; refreshCount: number };
}) {
  if (!suppliers.length) return <p className="text-sm text-slate-600">Открытых долгов перед поставщиками нет.</p>;

  const rows = suppliers.slice(0, debtPageSize);
  return (
    <>
      <ul className="divide-y divide-slate-100 text-sm">
        {rows.map(supplier => {
          const groupKey = supplierKey(supplier);
          return (
              <li key={groupKey} data-debt-group={groupKey} tabIndex={-1}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                <div className="min-w-0">
                  <p className="break-words font-medium text-slate-900">{supplier.supplierName}</p>
                  {supplier.overdueOutstanding > 0 && (
                    <p className="text-xs text-rose-700">Просрочено {money(supplier.overdueOutstanding, 'RUB')}</p>
                  )}
                </div>
                <span className="whitespace-nowrap font-medium tabular-nums">{money(supplier.totalOutstanding, 'RUB')}</span>
                {onOpenPayment && <DebtDocuments label="Платежи поставщику"
                  totals={{ count: supplier.visiblePaymentCount ?? supplier.paymentCount, amount: supplier.totalOutstanding,
                    overdue: supplier.overdueOutstanding, asOfDate }}
                  page={supplier.documentPage == null ? undefined
                    : Math.min(documentPages?.[groupKey] ?? 1, lastDebtPage(supplier.visiblePaymentCount ?? supplier.paymentCount))}
                  onPageChange={page => onDocumentPage(groupKey, page)}
                  onRefreshGroups={onRefreshGroups}
                  supplierId={supplier.supplierId ?? undefined} supplierName={supplier.supplierName}
                  supplierGroup={supplier.groupKey ?? undefined}
                  groupPage={groupPage} snapshot={snapshot}
                  expanded={expandedGroups.includes(groupKey)} onToggle={() => onToggle(groupKey)}
                  rows={mapSupplierPayments(supplier)}
                  onOpen={id => {
                    onLeaveForDocument?.(supplier.groupKey ?? undefined);
                    onOpenPayment(id, 'Expense');
                  }}
                  onOpenExpenseInvoice={id => {
                    onLeaveForDocument?.(supplier.groupKey ?? undefined);
                    onOpenInvoice(id, 'Expense');
                  }} />}
              </li>
          );
        })}
      </ul>
      {total > rows.length && <p className="mt-2 text-xs text-slate-600">Показано {rows.length} из {total} позиций.</p>}
    </>
  );
}

function ExpenseCategories({ rows, selectedCurrency, expanded, onCurrencyChange, onExpandedChange, onOpen, onOpenTotal }: {
  rows: Awaited<ReturnType<typeof loadExpenseCategories>>;
  selectedCurrency?: string;
  expanded: boolean;
  onCurrencyChange: (currency: string) => void;
  onExpandedChange: (expanded: boolean) => void;
  onOpen?: (slice: MoneyExpenseSlice) => void;
  onOpenTotal?: (currency: string) => void;
}) {
  const otherListId = useId();
  const currencies = [...new Set(rows.flatMap(row => row.currency && /^[A-Z]{3}$/.test(row.currency) ? [row.currency] : []))].sort();
  const currency = selectedCurrency && currencies.includes(selectedCurrency) ? selectedCurrency : currencies[0];
  const categories = rows.filter(row => row.currency === currency && row.amount > 0)
    .sort((left, right) => right.amount - left.amount || (left.category ?? '').localeCompare(right.category ?? '', 'ru'));
  const total = categories.reduce((sum, row) => sum + row.amount, 0);
  const shown = categories.slice(0, 6);
  const remaining = categories.slice(6);
  const remainingTotal = remaining.reduce((sum, row) => sum + row.amount, 0);
  const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
  const renderAmount = (amount: number) => (
    <span className="tabular-nums">{money(amount, currency)} · {percent.format(amount / total)}</span>
  );
  const renderBar = (amount: number) => (
    <div aria-hidden="true" className="h-1.5 overflow-hidden rounded bg-slate-100">
      <div className="h-full rounded bg-indigo-600" style={{ width: `${amount / total * 100}%` }} />
    </div>
  );
  const renderCategory = (row: (typeof categories)[number]) => (
    <li key={JSON.stringify(row.category)}>
      <div className="mb-1 flex flex-wrap justify-between gap-x-2">
        {onOpen && currency ? (
          <button type="button" className="min-w-0 break-words text-left font-medium text-indigo-700 hover:underline"
            onClick={() => onOpen({ expenseCurrency: currency, expenseCategory: row.category ?? undefined })}>
            {row.category ?? 'Без категории'}
          </button>
        ) : <span className="min-w-0 break-words">{row.category ?? 'Без категории'}</span>}
        {renderAmount(row.amount)}
      </div>
      {renderBar(row.amount)}
    </li>
  );

  return (
    <>
      {currencies.length > 1 && (
        <label className="mb-2 flex items-center gap-2 text-sm">
          Валюта расходов
          <select className="rounded border border-slate-300 px-2 py-1" value={currency} onChange={event => onCurrencyChange(event.target.value)}>
            {currencies.map(code => <option key={code}>{code}</option>)}
          </select>
        </label>
      )}
      {rows.some(row => !row.currency || !/^[A-Z]{3}$/.test(row.currency)) && (
        <p className="mb-2 text-sm text-amber-800">Расходы без указанной валюты исключены из расчёта долей.</p>
      )}
      {total === 0 ? <p className="text-sm text-slate-600">Нет расходов с указанной валютой за выбранный период.</p> : (
        <>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
            <p className="font-medium text-slate-900">Всего расходов {money(total, currency)}</p>
            {onOpenTotal && currency && (
              <button type="button" className="font-medium text-indigo-700 hover:underline"
                aria-label={`Открыть все расходы в валюте ${currency}`}
                onClick={() => onOpenTotal(currency)}>Открыть все расходы</button>
            )}
          </div>
          <ul className="space-y-2 text-sm">
            {shown.map(renderCategory)}
            {remaining.length > 0 && (
              <li>
                <div className="mb-1 flex flex-wrap justify-between gap-x-2">
                  <button type="button" aria-expanded={expanded} aria-controls={otherListId}
                    className="text-left font-medium text-indigo-700 hover:underline" onClick={() => onExpandedChange(!expanded)}>
                    Остальные категории ({remaining.length})
                  </button>
                  {renderAmount(remainingTotal)}
                </div>
                {renderBar(remainingTotal)}
                <ul id={otherListId} hidden={!expanded} className="mt-2 space-y-2 border-l border-slate-200 pl-3">
                  {expanded && remaining.map(renderCategory)}
                </ul>
              </li>
            )}
          </ul>
        </>
      )}
    </>
  );
}

function Movements({ rows, period, annual, selectedCurrency, onCurrencyChange, onOpen }: {
  rows: MoneyOperationDailyBalance[];
  period: Period;
  annual: boolean;
  selectedCurrency?: string;
  onCurrencyChange: (currency: string) => void;
  onOpen?: (period: AccountingMoneyPeriod) => void;
}) {
  const startDay = Date.parse(`${period.from}T00:00:00Z`);
  const endDay = Date.parse(`${period.to}T00:00:00Z`);
  const dayCount = (endDay - startDay) / millisecondsPerDay + 1;
  const monthly = annual || dayCount > maxContinuousMovementDays;
  const [startYear, startMonth] = period.from.split('-').map(Number);
  const [endYear, endMonth] = period.to.split('-').map(Number);
  const monthCount = (endYear - startYear) * 12 + endMonth - startMonth + 1;
  const sparseMonths = monthly && monthCount > maxContinuousMovementMonths;
  const byCurrency = useMemo(() => {
    const grouped = new Map<string, Map<string, {
      income: number; expense: number; externalIncome: number; externalExpense: number; balanceChange: number;
    }>>();
    const openingByAccount = new Map<string, { date: string; currency: string; amount: number }>();
    const incompleteCurrencies = new Set<string>();
    const unconfirmedTurnoverCurrencies = new Set<string>();
    for (const row of rows) {
      if (!row.currency || !/^[A-Z]{3}$/.test(row.currency)) continue;
      let days = grouped.get(row.currency);
      if (!days) {
        days = new Map();
        grouped.set(row.currency, days);
      }
      const day = monthly ? `${row.date.slice(0, 7)}-01` : row.date.slice(0, 10);
      const totals = days.get(day) ?? { income: 0, expense: 0, externalIncome: 0, externalExpense: 0, balanceChange: 0 };
      totals.income += row.income;
      totals.expense += row.expense;
      if (row.externalIncome != null && Number.isFinite(row.externalIncome)
        && row.externalExpense != null && Number.isFinite(row.externalExpense)) {
        totals.externalIncome += row.externalIncome;
        totals.externalExpense += row.externalExpense;
      } else {
        unconfirmedTurnoverCurrencies.add(row.currency);
      }
      if (row.includesOpeningAccounts !== true || !row.balanceKey
        || !Number.isFinite(row.openingBalance) || !Number.isFinite(row.closingBalance)) {
        incompleteCurrencies.add(row.currency);
      } else {
        const key = JSON.stringify([row.currency, row.balanceKey]);
        const date = row.date.slice(0, 10);
        const first = openingByAccount.get(key);
        if (!first || date < first.date) openingByAccount.set(key, { date, currency: row.currency, amount: row.openingBalance });
        totals.balanceChange += row.closingBalance - row.openingBalance;
      }
      days.set(day, totals);
    }
    const openingByCurrency = new Map<string, number>();
    for (const { currency, amount } of openingByAccount.values()) {
      openingByCurrency.set(currency, (openingByCurrency.get(currency) ?? 0) + amount);
    }
    return { grouped, openingByCurrency, incompleteCurrencies, unconfirmedTurnoverCurrencies };
  }, [monthly, rows]);
  const currencies = Array.from(byCurrency.grouped.keys()).sort();
  const currency = selectedCurrency && byCurrency.grouped.has(selectedCurrency) ? selectedCurrency : currencies[0];
  const totals = byCurrency.grouped.get(currency);
  const externalTurnover = Boolean(currency && !byCurrency.unconfirmedTurnoverCurrencies.has(currency));
  const canOpenTurnover = Boolean(onOpen && externalTurnover);
  const showBalance = Boolean(currency && !byCurrency.incompleteCurrencies.has(currency));
  const dates = !totals ? [] : monthly
    ? sparseMonths
      ? [...new Set([monthOffset(period.from, 0), monthOffset(period.to, 0), ...totals.keys()])].sort()
      : Array.from({ length: monthCount }, (_, index) => monthOffset(period.from, index))
    : Array.from({ length: dayCount }, (_, index) => new Date(startDay + index * millisecondsPerDay).toISOString().slice(0, 10));
  let balance = byCurrency.openingByCurrency.get(currency) ?? 0;
  const chart = dates.map(day => {
    const amounts = totals?.get(day);
    const income = (externalTurnover ? amounts?.externalIncome : amounts?.income) ?? 0;
    const expense = (externalTurnover ? amounts?.externalExpense : amounts?.expense) ?? 0;
    balance += amounts?.balanceChange ?? 0;
    return { day, time: Date.parse(`${day}T00:00:00Z`), income, expense, net: income - expense, balance: showBalance ? balance : null };
  });
  const hasUnclassified = rows.some(row => !row.currency || !/^[A-Z]{3}$/.test(row.currency));
  const formatDate = (date: string) => monthly ? toRuDate(date).slice(3) : toRuDate(date);
  const openDate = (day: string, direction?: AccountingMoneyPeriod['direction']) => {
    if (!onOpen || !currency || !externalTurnover) return;
    const filters = { turnoverCurrency: currency, ...(direction && { direction }) };
    if (!monthly) {
      onOpen({ from: day, to: day, ...filters });
      return;
    }
    const from = day < period.from ? period.from : day;
    if (day === monthOffset(period.to, 0)) {
      onOpen({ from, to: period.to, ...filters });
      return;
    }
    const lastDay = new Date(Date.parse(`${monthOffset(day, 1)}T00:00:00Z`) - millisecondsPerDay).toISOString().slice(0, 10);
    onOpen({ from, to: lastDay, ...filters });
  };
  const turnoverAmount = (day: string, value: number, direction: NonNullable<AccountingMoneyPeriod['direction']>) =>
    canOpenTurnover && value !== 0 ? (
      <button type="button" className="font-medium text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-900"
        aria-label={`${direction === 'Income' ? 'Поступления' : 'Расходы'} за ${formatDate(day)} · ${money(value, currency)}`}
        onClick={() => openDate(day, direction)}>
        {money(value, currency)}
      </button>
    ) : money(value, currency);

  return (
    <>
      {currencies.length > 1 && (
        <label className="mb-3 flex items-center gap-2 text-sm">
          Валюта
          <select className="rounded border border-slate-300 px-2 py-1" value={currency} onChange={event => onCurrencyChange(event.target.value)}>
            {currencies.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
      )}
      {hasUnclassified && <p className="mb-3 text-sm text-amber-800">Операции без указанной валюты в график не входят.</p>}
      {totals && !externalTurnover && (
        <p className="mb-3 text-sm text-amber-800">За выбранный период показаны общие обороты. В них могут учитываться внутренние переводы.</p>
      )}
      {chart.length === 0 ? <p className="text-sm text-slate-500">Нет операций для графика за выбранный период.</p> : (
        <>
          <div className="h-56 min-w-0" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                {sparseMonths
                  ? <XAxis dataKey="time" type="number" scale="utc" domain={['dataMin', 'dataMax']}
                      tickFormatter={time => formatDate(new Date(Number(time)).toISOString().slice(0, 10))} />
                  : <XAxis dataKey="day" tickFormatter={day => monthly ? formatDate(String(day)) : formatDate(String(day)).slice(0, 5)} />}
                <YAxis width={68} />
                <Tooltip labelFormatter={label => formatDate(sparseMonths ? new Date(Number(label)).toISOString().slice(0, 10) : String(label))}
                  formatter={value => money(Number(value), currency)} />
                <Bar dataKey="income" name={movementSeries.income.label} fill={movementSeries.income.color} isAnimationActive={false} />
                <Bar dataKey="expense" name={movementSeries.expense.label} fill={movementSeries.expense.color} isAnimationActive={false} />
                <Line dataKey="net" name={movementSeries.net.label} stroke={movementSeries.net.color} dot={false} isAnimationActive={false} />
                {showBalance && <Line dataKey="balance" type="stepAfter" name={movementSeries.balance.label}
                  stroke={movementSeries.balance.color} dot={chart.length === 1} isAnimationActive={false} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <ul aria-hidden="true" className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-slate-700">
            {Object.entries(movementSeries).map(([key, { label, color }]) => {
              if (key === 'balance' && !showBalance) return null;
              const marker = key === 'net' || key === 'balance' ? 'h-0.5 w-3' : 'h-2.5 w-2.5';
              return <li key={key} className="inline-flex items-center gap-1.5">
                <span className={`shrink-0 rounded-sm ${marker}`} style={{ backgroundColor: color }} />
                {label}
              </li>;
            })}
          </ul>
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer font-medium text-slate-700">{monthly ? 'Суммы по месяцам' : 'Суммы по дням'}</summary>
            <p className="mt-2 text-slate-600">С {toRuDate(period.from)} по {toRuDate(period.to)}</p>
            {sparseMonths && <p className="mt-1 text-slate-600">Показаны месяцы с данными и границы периода.</p>}
            {canOpenTurnover && <p className="mt-1 text-slate-600">Нажмите дату для просмотра всех оборотов или сумму для просмотра поступлений либо расходов. Журнал откроется в выбранной валюте без внутренних переводов.</p>}
            <div className="overflow-x-auto">
              <table className="mt-2 w-full text-right tabular-nums">
              <thead><tr><th className="text-left" scope="col">{monthly ? 'Месяц' : 'Дата'}</th><th scope="col">Поступления</th><th scope="col">Расходы</th><th scope="col">Чистый поток</th>{showBalance && <th scope="col">Остаток</th>}</tr></thead>
              <tbody>{chart.map(day => (
                <tr key={day.day} className="border-t border-slate-100">
                  <th className="text-left font-normal" scope="row">
                    {canOpenTurnover && (monthly || totals?.has(day.day)) ? <button type="button" className="font-medium text-indigo-700 hover:underline"
                      onClick={() => openDate(day.day)}>{formatDate(day.day)}</button> : formatDate(day.day)}
                  </th>
                  <td>{turnoverAmount(day.day, day.income, 'Income')}</td>
                  <td>{turnoverAmount(day.day, day.expense, 'Expense')}</td>
                  <td>{money(day.net, currency)}</td>
                  {showBalance && <td>{money(day.balance, currency)}</td>}
                </tr>
              ))}</tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </>
  );
}

export default function AccountingOverview({
  canViewMoney, canViewAccounts, canViewActs, canViewContracts, canViewTaxRegister, onNavigate, onOpenInvoiceJournal, onOpenActJournal, onOpenMoneyJournal, onOpenContracts, onOpenInvoice, onOpenPayment,
  view, onViewChange,
}: OverviewProps) {
  const timeZone = useUserTimeZone();
  const readToday = useCallback(() => todayYMDInTimeZone(timeZone), [timeZone]);
  const today = useSyncExternalStore(subscribeToProfileDay, readToday);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [localView, setLocalView] = useState(defaultView);
  const operationReturn = useRef(view?.returnToOperation);
  const [selectedOperation, setSelectedOperation] = useState<OperationSelection | null>(() =>
    canViewMoney && canViewAccounts ? view?.returnToOperation ?? null : null);
  const openOperation = (id: number) => setSelectedOperation({ id });
  const receivablesHeading = useRef<HTMLHeadingElement>(null);
  const payablesHeading = useRef<HTMLHeadingElement>(null);
  const currentDebtTitleId = useId();
  const currentView = view ?? localView;
  const latestView = useRef(currentView);
  useLayoutEffect(() => {
    latestView.current = currentView;
  }, [currentView]);
  const [debtorToLocate] = useState(view?.returnToDebtorGroup);
  const [supplierToLocate] = useState(view?.returnToSupplierGroup);
  const [invoiceToRestore] = useState(view?.returnToInvoice);
  const [upcomingPaymentToLocate] = useState(view?.returnToUpcomingPaymentId);
  const upcomingReturn = useRef(view?.returnToUpcomingPaymentId === undefined ? undefined : {
    id: view.returnToUpcomingPaymentId, document: view.returnToUpcomingDocument ?? 'payment',
  });
  const balanceHeading = useRef<HTMLHeadingElement>(null);
  const balanceReturnButton = useRef<HTMLButtonElement>(null);
  const balanceReturn = useRef(view?.returnToBalance);
  const upcomingHeading = useRef<HTMLHeadingElement>(null);
  const upcomingDocumentButton = useRef<HTMLButtonElement>(null);
  const { selection, annualMovements, expandedInvoices, expandedDebtDocuments } = currentView;
  const setView = useCallback((patch: Partial<AccountingOverviewView> | ((previous: AccountingOverviewView) => Partial<AccountingOverviewView>)) => {
    const previous = latestView.current;
    const next = { ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) };
    latestView.current = next;
    if (onViewChange) onViewChange(next);
    else setLocalView(next);
  }, [onViewChange]);
  useEffect(() => {
    if (!operationReturn.current) return;
    operationReturn.current = undefined;
    setView({ returnToOperation: undefined });
  }, [setView]);
  const setWorkflowExpanded = (group: Invoice['type'] | 'Acts', expanded: boolean) => {
    setView({ expandedWorkflow: { ...currentView.expandedWorkflow, [group]: expanded } });
  };
  const setDebtDocumentPage = (key: 'supplierDocuments' | 'debtorDocuments', groupKey: string, page: number) => {
    const pages = { ...currentView[key] };
    if (page <= 1) delete pages[groupKey];
    else pages[groupKey] = page;
    setView({ [key]: pages });
  };
  const toggleDebtDocuments = (type: Invoice['type'], groupKey: string) => {
    const groups = expandedDebtDocuments?.[type] ?? [];
    setView({ expandedDebtDocuments: {
      ...expandedDebtDocuments,
      [type]: groups.includes(groupKey) ? groups.filter(group => group !== groupKey) : [...groups, groupKey].slice(-5),
    } });
  };
  const [refreshCount, setRefreshCount] = useState(0);
  const [moneyRetry, setMoneyRetry] = useState(0);
  const [comparisonRetry, setComparisonRetry] = useState(0);
  const [operationsRetry, setOperationsRetry] = useState(0);
  const [movementsRetry, setMovementsRetry] = useState(0);
  const [expenseCategoriesRetry, setExpenseCategoriesRetry] = useState(0);
  const [accountBalancesRetry, setAccountBalancesRetry] = useState(0);
  const [payablesRetry, setPayablesRetry] = useState(0);
  const [supplierPageRetry, setSupplierPageRetry] = useState(0);
  const [receivablesRetry, setReceivablesRetry] = useState(0);
  const [debtorPageRetry, setDebtorPageRetry] = useState(0);
  const [upcomingPaymentsRetry, setUpcomingPaymentsRetry] = useState(0);
  const [actsRetry, setActsRetry] = useState(0);
  const [contractsRetry, setContractsRetry] = useState(0);
  const [taxCompaniesRetry, setTaxCompaniesRetry] = useState(0);
  const [year, month, day] = today.split('-').map(Number);
  const profileDate = new Date(year, month - 1, day, 12);
  const quickPeriods: Array<Period & { preset: QuickPeriod; label: string }> = [
    { preset: 'today', label: 'Сегодня', from: today, to: today },
    { preset: 'current_week', label: 'Текущая неделя', from: resolvePreset('current_week', profileDate).from, to: today },
    { preset: 'current_month', label: 'Текущий месяц', from: monthStart, to: today },
  ];
  const activePreset = selection === null ? 'current_month' : selection.preset;
  const presetPeriod = quickPeriods.find(quickPeriod => quickPeriod.preset === activePreset);
  const from = presetPeriod?.from ?? selection?.from ?? monthStart;
  const to = presetPeriod?.to ?? selection?.to ?? today;
  const savedInvoicePages = currentView.invoicePages;
  const invoicePages = savedInvoicePages?.from === from && savedInvoicePages.to === to ? savedInvoicePages.pages : undefined;
  const setInvoicePage = (key: 'invoicePages' | 'paidInvoicePages' | 'outstandingInvoicePages' | 'overdueInvoicePages', type: Invoice['type'], page: number) =>
    setView(previous => {
      const saved = previous[key];
      const pages = saved?.from === from && saved.to === to ? saved.pages : undefined;
      return { [key]: { from, to, pages: { ...pages, [type]: page } } };
    });
  const savedOutstandingPages = currentView.outstandingInvoicePages;
  const outstandingPages = savedOutstandingPages?.from === from && savedOutstandingPages.to === to
    ? savedOutstandingPages.pages : undefined;
  const savedOverduePages = currentView.overdueInvoicePages;
  const overduePages = savedOverduePages?.from === from && savedOverduePages.to === to ? savedOverduePages.pages : undefined;
  const savedPaidPages = currentView.paidInvoicePages;
  const paidPages = savedPaidPages?.from === from && savedPaidPages.to === to ? savedPaidPages.pages : undefined;
  const savedOperationPage = currentView.operationPage;
  const operationPage = savedOperationPage?.from === from && savedOperationPage.to === to ? savedOperationPage.page : 1;
  const selectPeriod = (selection: NonNullable<AccountingOverviewView['selection']>) =>
    setView({ selection, invoicePages: undefined, paidInvoicePages: undefined, outstandingInvoicePages: undefined,
      overdueInvoicePages: undefined, operationPage: undefined, returnToInvoice: undefined });
  const clearInvoiceReturn = useCallback(() => setView({ returnToInvoice: undefined }), [setView]);
  const invoiceListNavigation = {
    onOpenInvoice: (id: number, type: Invoice['type'], listFilter?: InvoiceListFilter) => {
      if (onViewChange) setView({ returnToInvoice: { id, type, from, to, listFilter } });
      onOpenInvoice(id, type);
    },
    returnToInvoice: currentView.returnToInvoice === invoiceToRestore ? invoiceToRestore : undefined,
    onInvoiceReturnHandled: clearInvoiceReturn,
  };
  const period = useMemo(() => ({ from, to, refreshCount }), [from, to, refreshCount]);
  const moneySnapshot = useMemo(() => ({ ...period, moneyRetry }), [period, moneyRetry]);
  const operationsSnapshot = useMemo(() => ({ ...period, page: operationPage, operationsRetry }),
    [period, operationPage, operationsRetry]);
  const annualMovementPeriod = useMemo(
    () => ({ from: monthOffset(today, -11), to: today, refreshCount }),
    [today, refreshCount],
  );
  const movementPeriod = annualMovements ? annualMovementPeriod : period;
  const currentSnapshot = useMemo(() => ({ from: today, to: today, refreshCount }), [today, refreshCount]);
  const includeOutstandingPayments = onOpenPayment !== undefined;
  const payablesSnapshot = useMemo(() => ({ ...currentSnapshot, includeOutstandingPayments, payablesRetry }),
    [currentSnapshot, includeOutstandingPayments, payablesRetry]);
  const payablesOverviewSnapshot = useMemo(() => ({ ...payablesSnapshot, locateSupplierGroup: supplierToLocate }),
    [payablesSnapshot, supplierToLocate]);
  const validPeriod = Boolean(from && to && from <= to);
  const moneyResult = useOverviewData(canViewMoney && validPeriod, moneySnapshot, loadMoney);
  const comparisonPeriod = useMemo(() => previousComparisonPeriod(from, to), [from, to]);
  const comparisonSnapshot = useMemo(() => ({
    from: comparisonPeriod?.from ?? '', to: comparisonPeriod?.to ?? '', refreshCount, comparisonRetry,
  }), [comparisonPeriod, refreshCount, comparisonRetry]);
  const comparison = useOverviewData(canViewMoney && validPeriod && currentView.compareTurnover === true && comparisonPeriod !== null,
    comparisonSnapshot, loadMoney);
  const operations = useOverviewData(canViewMoney && validPeriod && operationPage > 1, operationsSnapshot, loadMoney);
  const selectedOperations = operationPage === 1 ? moneyResult : operations;
  const selectedOperationData = selectedOperations && 'data' in selectedOperations ? selectedOperations.data : null;
  const expectedOperationCount = selectedOperationData
    ? Math.min(operationPageSize, Math.max(0, selectedOperationData.total - (operationPage - 1) * operationPageSize))
    : 0;
  const incompleteOperationPage = selectedOperationData !== null && selectedOperationData.items.length !== expectedOperationCount;
  const lastOperationPage = selectedOperationData
    ? Math.max(1, Math.ceil(selectedOperationData.total / selectedOperationData.pageSize)) : operationPage;
  const recoverOperationPage = selectedOperationData !== null && !incompleteOperationPage && operationPage > lastOperationPage;
  useEffect(() => {
    if (recoverOperationPage) setView({ operationPage: { from, to, page: lastOperationPage } });
  }, [recoverOperationPage, lastOperationPage, from, to, setView]);
  const operationResult = recoverOperationPage ? null : incompleteOperationPage ? { error: unconfirmedOperations } : selectedOperations;
  const operationData = recoverOperationPage || incompleteOperationPage ? null : selectedOperationData;
  const movementsSnapshot = useMemo(() => ({ ...movementPeriod, movementsRetry }), [movementPeriod, movementsRetry]);
  const expenseCategoriesSnapshot = useMemo(() => ({ ...period, expenseCategoriesRetry }), [period, expenseCategoriesRetry]);
  const accountBalancesSnapshot = useMemo(() => ({ ...period, accountBalancesRetry }), [period, accountBalancesRetry]);
  const movements = useOverviewData(canViewMoney && validPeriod, movementsSnapshot, loadMovements);
  const expenseCategories = useOverviewData(canViewMoney && validPeriod, expenseCategoriesSnapshot, loadExpenseCategories);
  const accountBalances = useOverviewData(canViewMoney && validPeriod, accountBalancesSnapshot, loadAccountBalances);
  useEffect(() => {
    if (!balanceReturn.current || !accountBalances) return;
    balanceReturn.current = undefined;
    setView({ returnToBalance: undefined });
    if (document.activeElement === document.body) {
      (balanceReturnButton.current ?? balanceHeading.current)?.focus();
    }
  }, [accountBalances, setView]);
  const invoiceDebtPeriod = useMemo(() => ({ ...period, debtAsOf: today }), [period, today]);
  const incomeInvoices = useOverviewData(canViewAccounts && validPeriod, invoiceDebtPeriod, loadIncomeInvoices);
  const expenseInvoices = useOverviewData(canViewAccounts && validPeriod, invoiceDebtPeriod, loadExpenseInvoices);
  const payables = useOverviewData(canViewAccounts, payablesOverviewSnapshot, loadPayables);
  const upcomingPaymentPage = currentView.upcomingPaymentPage ?? 1;
  const upcomingDays = currentView.upcomingDays ?? 7;
  const locateUpcomingPaymentId = currentView.returnToUpcomingPaymentId === upcomingPaymentToLocate ? upcomingPaymentToLocate : undefined;
  const useDefaultUpcoming = upcomingPaymentPage === 1 && upcomingDays === 7 && !locateUpcomingPaymentId;
  const upcomingPaymentSnapshot = useMemo(
    () => ({ ...currentSnapshot, page: upcomingPaymentPage, days: upcomingDays, upcomingPaymentsRetry, includeOutstandingPayments, locateUpcomingPaymentId }),
    [currentSnapshot, upcomingPaymentPage, upcomingDays, upcomingPaymentsRetry, includeOutstandingPayments, locateUpcomingPaymentId],
  );
  const upcomingPayments = useOverviewData(canViewAccounts && !useDefaultUpcoming, upcomingPaymentSnapshot, loadUpcomingPaymentsPage);
  const upcomingSource = useDefaultUpcoming ? payables : upcomingPayments;
  const upcomingResult = useMemo(
    () => confirmUpcomingPayments(upcomingSource, upcomingPaymentPage, upcomingDays, today, locateUpcomingPaymentId),
    [upcomingSource, upcomingPaymentPage, upcomingDays, today, locateUpcomingPaymentId],
  );
  const displayedUpcomingPage = upcomingResult && 'data' in upcomingResult
    ? upcomingResult.data.upcomingPaymentPage ?? 1 : upcomingPaymentPage;
  useEffect(() => {
    if (!upcomingResult || !('data' in upcomingResult)) return;
    const { upcomingPaymentPage: confirmedPage, upcomingPaymentCount: count } = upcomingResult.data;
    if (confirmedPage == null || count == null || !Number.isSafeInteger(count) || count < 0) return;
    const lastPage = Math.max(1, Math.ceil(count / upcomingPaymentPageSize));
    const found = locateUpcomingPaymentId && upcomingResult.data.upcomingPayments?.some(row => row.id === locateUpcomingPaymentId);
    const validPage = Number.isSafeInteger(confirmedPage) && confirmedPage >= 1 && confirmedPage <= lastPage;
    if (locateUpcomingPaymentId || (confirmedPage === lastPage && upcomingPaymentPage > confirmedPage)) {
      setView({
        upcomingPaymentPage: validPage && (found || upcomingPaymentPage > lastPage) ? confirmedPage : upcomingPaymentPage,
        returnToUpcomingPaymentId: undefined,
        returnToUpcomingDocument: undefined,
      });
    }
  }, [locateUpcomingPaymentId, setView, upcomingPaymentPage, upcomingResult]);
  useEffect(() => {
    if (!upcomingReturn.current || locateUpcomingPaymentId || !upcomingResult || !('data' in upcomingResult)) return;
    upcomingReturn.current = undefined;
    if (document.activeElement === document.body) {
      (upcomingDocumentButton.current ?? upcomingHeading.current)?.focus();
    }
  }, [locateUpcomingPaymentId, upcomingResult]);
  const selectUpcomingPage = (page: number, days = upcomingDays) => {
    upcomingReturn.current = undefined;
    setView({ upcomingDays: days, upcomingPaymentPage: page, returnToUpcomingPaymentId: undefined, returnToUpcomingDocument: undefined });
  };
  const hasMoreUpcomingPayments = upcomingResult && 'data' in upcomingResult
    && upcomingResult.data.upcomingPaymentPage != null
    && displayedUpcomingPage * upcomingPaymentPageSize < (upcomingResult.data.upcomingPaymentCount ?? 0);
  const requestedSupplierPage = currentView.supplierPage ?? 1;
  const firstSupplierPage = payables && 'data' in payables ? payables.data : null;
  const restoringSupplier = Boolean(supplierToLocate && currentView.returnToSupplierGroup === supplierToLocate);
  const locatedSupplierPage = restoringSupplier ? firstSupplierPage?.locatedSupplierPage : null;
  const supplierPage = firstSupplierPage?.supplierGroupCount == null ? requestedSupplierPage
    : Math.min(locatedSupplierPage ?? requestedSupplierPage, lastDebtPage(firstSupplierPage.supplierGroupCount));
  const supplierSnapshot = useMemo(() => ({ ...currentSnapshot, includeOutstandingPayments, page: supplierPage, supplierPageRetry }),
    [currentSnapshot, includeOutstandingPayments, supplierPage, supplierPageRetry]);
  const suppliers = useOverviewData(canViewAccounts && supplierPage > 1
    && (firstSupplierPage !== null || (payables !== null && 'error' in payables)), supplierSnapshot, loadSupplierPage);
  const supplierResult = supplierPage === 1 ? payables : suppliers ?? (payables && 'error' in payables ? payables : null);
  const supplierSummary = supplierResult && 'data' in supplierResult ? supplierResult.data : null;
  const supplierDocumentPages = currentView.supplierDocuments;
  useEffect(() => {
    if (!supplierSummary) return;
    const effectivePage = supplierSummary.supplierPage ?? supplierPage;
    const pages = { ...supplierDocumentPages };
    let documentsChanged = false;
    for (const supplier of supplierSummary.suppliers.slice(0, debtPageSize)) {
      if (supplier.documentPage == null) continue;
      const key = supplierKey(supplier);
      const lastPage = lastDebtPage(supplier.visiblePaymentCount ?? supplier.paymentCount);
      if ((pages[key] ?? 1) <= lastPage) continue;
      if (lastPage === 1) delete pages[key];
      else pages[key] = lastPage;
      documentsChanged = true;
    }
    const restoredSupplier = restoringSupplier && firstSupplierPage !== null;
    if (effectivePage !== requestedSupplierPage || documentsChanged || restoredSupplier) {
      setView({ supplierPage: effectivePage, ...(documentsChanged && { supplierDocuments: pages }),
        ...(restoredSupplier && { returnToSupplierGroup: undefined }) });
    }
  }, [firstSupplierPage, requestedSupplierPage, restoringSupplier, setView, supplierDocumentPages, supplierPage, supplierSummary]);
  const requestedDebtorPage = currentView.debtorPage ?? 1;
  const receivablesSnapshot = useMemo(() => ({ ...currentSnapshot, page: 1, locateDebtorGroup: debtorToLocate, receivablesRetry }),
    [currentSnapshot, debtorToLocate, receivablesRetry]);
  const receivablesOverview = useOverviewData(canViewAccounts, receivablesSnapshot, loadReceivables);
  const firstDebtorPage = receivablesOverview && 'data' in receivablesOverview ? receivablesOverview.data : null;
  const restoringDebtor = Boolean(debtorToLocate && currentView.returnToDebtorGroup === debtorToLocate);
  const locatedPage = restoringDebtor ? firstDebtorPage?.locatedDebtorPage : null;
  const debtorPage = firstDebtorPage?.debtorPage === 1
    ? Math.min(locatedPage ?? requestedDebtorPage, lastDebtPage(firstDebtorPage.counterpartyCount)) : requestedDebtorPage;
  const debtorSnapshot = useMemo(() => ({ ...currentSnapshot, page: debtorPage, debtorPageRetry }),
    [currentSnapshot, debtorPage, debtorPageRetry]);
  const debtorPageResult = useOverviewData(canViewAccounts && firstDebtorPage !== null && debtorPage > 1, debtorSnapshot, loadReceivables);
  const receivables = debtorPage === 1 || !firstDebtorPage ? receivablesOverview : debtorPageResult;
  const debtorSummary = receivables && 'data' in receivables ? receivables.data : null;
  useDebtGroupReturnFocus(supplierToLocate, Boolean(firstSupplierPage && supplierSummary), payablesHeading);
  useDebtGroupReturnFocus(debtorToLocate, Boolean(firstDebtorPage && debtorSummary), receivablesHeading);
  const debtorDocumentPages = currentView.debtorDocuments;
  useEffect(() => {
    const effectivePage = Math.min(debtorPage, debtorSummary?.debtorPage ?? debtorPage);
    const pages = { ...debtorDocumentPages };
    let documentsChanged = false;
    for (const debtor of debtorSummary?.debtors ?? []) {
      if (!debtor.groupKey || debtor.documentPage == null) continue;
      const lastPage = lastDebtPage(debtor.invoiceCount);
      if ((pages[debtor.groupKey] ?? 1) <= lastPage) continue;
      if (lastPage === 1) delete pages[debtor.groupKey];
      else pages[debtor.groupKey] = lastPage;
      documentsChanged = true;
    }
    const restoredDebtor = restoringDebtor && firstDebtorPage !== null;
    if (effectivePage !== requestedDebtorPage || documentsChanged || restoredDebtor) {
      setView({ debtorPage: effectivePage, ...(documentsChanged && { debtorDocuments: pages }),
        ...(restoredDebtor && { returnToDebtorGroup: undefined }) });
    }
  }, [debtorSummary, debtorPage, debtorDocumentPages, requestedDebtorPage, firstDebtorPage, restoringDebtor, setView]);
  const actsSnapshot = useMemo(() => ({ ...period, actsRetry }), [period, actsRetry]);
  const acts = useOverviewData(canViewActs && validPeriod, actsSnapshot, loadActs);
  const actWorkflowRows = acts && 'data' in acts ? acts.data.byWorkflowStatus : undefined;
  const actWorkflowExpanded = currentView.expandedWorkflow?.Acts === true;
  const contractsSnapshot = useMemo(() => ({ ...period, contractsRetry }), [period, contractsRetry]);
  const contracts = useOverviewData(canViewContracts && validPeriod, contractsSnapshot, loadContracts);
  const statusSettings = useDocumentStatusSettings({ enabled: (canViewContracts || canViewAccounts || canViewActs) && validPeriod });
  const contractLabels = getDocumentStatusLabels(statusSettings, 'contract', DEFAULT_CONTRACT_STATUS_LABELS);
  const invoiceLabels = getDocumentStatusLabels(statusSettings, 'invoice', DEFAULT_INVOICE_WORKFLOW_STATUS_LABELS);
  const actLabels = getDocumentStatusLabels(statusSettings, 'act', DEFAULT_ACT_WORKFLOW_STATUS_LABELS);
  const taxCompanies = useOverviewData(canViewTaxRegister, taxCompaniesRetry, loadTaxCompanies);

  const open = (tab: Tab, label: string, action = () => onNavigate(tab)) => (
    <button type="button" className="mt-3 text-sm font-medium text-indigo-700 hover:underline" onClick={action}>
      {label}
    </button>
  );
  const openMoney = (tab: AccountingMoneyTab) => {
    if (onOpenMoneyJournal) onOpenMoneyJournal(tab, { from, to });
    else onNavigate(tab);
  };
  const debtMetric = (result: Result<{ totalOutstanding: number }> | null, label: string, heading: RefObject<HTMLHeadingElement>) => {
    if (result === null) return <span className="text-sm font-normal text-slate-500">Загрузка…</span>;
    if ('error' in result) return <span className="text-sm font-normal text-red-700">Не удалось загрузить</span>;
    const amount = money(result.data.totalOutstanding, 'RUB');
    return <button type="button" className="text-left text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-900"
      aria-label={`${label} · ${amount}`} onClick={() => heading.current?.focus()}>{amount}</button>;
  };
  const showInvoiceDebt = (type: Invoice['type'], filter: InvoiceDebtFilter) => setView(previous => ({
    invoiceDebtFilters: { ...previous.invoiceDebtFilters, [type]: filter },
    expandedOutstandingInvoices: { ...previous.expandedOutstandingInvoices, [type]: true },
    ...(previous.returnToInvoice?.type === type && previous.returnToInvoice.listFilter !== filter ? { returnToInvoice: undefined } : {}),
  }));
  const invoiceDebtMetric = (type: Invoice['type'], filter: InvoiceDebtFilter, label: string, value: number | undefined) => {
    const content = filter === 'outstanding' ? value ?? 'Нет данных' : money(value ?? null, 'RUB');
    return value != null && value > 0 ? (
      <button type="button" aria-label={`${label} · ${content}`} className="text-left text-indigo-700 underline decoration-indigo-300 underline-offset-2"
        onClick={() => showInvoiceDebt(type, filter)}>{content}</button>
    ) : content;
  };
  const setPaidInvoicesExpanded = (type: Invoice['type'], expanded: boolean) => setView(previous => ({
    expandedPaidInvoices: { ...previous.expandedPaidInvoices, [type]: expanded },
  }));
  const paidInvoiceMetric = (type: Invoice['type'], count: number) => count > 0 ? (
    <button type="button" aria-expanded={currentView.expandedPaidInvoices?.[type] === true}
      aria-label={`Показать полностью оплаченные ${type === 'Income' ? 'доходные' : 'расходные'} счета · ${count}`}
      className="text-left text-indigo-700 underline decoration-indigo-300 underline-offset-2"
      onClick={() => setPaidInvoicesExpanded(type, true)}>{count}</button>
  ) : count;
  const renderPaidInvoices = (type: Invoice['type'], count: number) =>
    (count > 0 || currentView.expandedPaidInvoices?.[type] === true) && (
      <RecentInvoices type={type} period={period} refreshCount={refreshCount} {...invoiceListNavigation} listFilter="paid"
        expectedSummary={{ count, onRefresh: () => setRefreshCount(value => value + 1) }}
        expanded={currentView.expandedPaidInvoices?.[type] === true}
        onExpandedChange={expanded => setPaidInvoicesExpanded(type, expanded)}
        page={paidPages?.[type] ?? 1} onPageChange={page => setInvoicePage('paidInvoicePages', type, page)} />
    );
  const renderInvoiceDebt = (type: Invoice['type'], summary: InvoiceSummary) => {
    const filter = currentView.invoiceDebtFilters?.[type] ?? 'outstanding';
    const pages = filter === 'overdue' ? overduePages : outstandingPages;
    return <RecentInvoices type={type} period={invoiceDebtPeriod} refreshCount={refreshCount} {...invoiceListNavigation} listFilter={filter}
      expectedSummary={{ count: filter === 'outstanding' ? summary.outstandingInvoiceCount : undefined,
        amount: filter === 'overdue' ? summary.overdueOutstanding : summary.pending.amount + summary.overdue.amount,
        onRefresh: () => setRefreshCount(count => count + 1) }}
      expanded={currentView.expandedOutstandingInvoices?.[type] === true}
      onExpandedChange={expanded => setView(previous => ({
        expandedOutstandingInvoices: { ...previous.expandedOutstandingInvoices, [type]: expanded },
      }))}
      page={pages?.[type] ?? 1}
      onPageChange={page => setInvoicePage(filter === 'overdue' ? 'overdueInvoicePages' : 'outstandingInvoicePages', type, page)} />;
  };
  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Обзор бухгалтерии</h1>
          <div role="group" aria-label="Быстрый выбор периода" className="mt-2 flex flex-wrap gap-2">
            {quickPeriods.map((quickPeriod) => {
              const active = activePreset === quickPeriod.preset;
              return (
                <button key={quickPeriod.preset} type="button" aria-pressed={active}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium ${active
                    ? 'border-indigo-200 bg-indigo-50 text-indigo-800'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
                  onClick={() => {
                    if (!active) selectPeriod({ from: quickPeriod.from, to: quickPeriod.to, preset: quickPeriod.preset });
                  }}>
                  {quickPeriod.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm text-slate-700">Начало периода
            <input type="date" className="rounded-lg border border-slate-300 px-3 py-2" value={from} onChange={event => selectPeriod({ from: event.target.value, to })} />
          </label>
          <label className="grid gap-1 text-sm text-slate-700">Конец периода
            <input type="date" className="rounded-lg border border-slate-300 px-3 py-2" value={to} onChange={event => selectPeriod({ from, to: event.target.value })} />
          </label>
          <button type="button" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium" onClick={() => {
            setRefreshCount(count => count + 1);
            if (taxCompanies && 'error' in taxCompanies) setTaxCompaniesRetry(count => count + 1);
          }}>Обновить</button>
        </div>
      </header>
      {!validPeriod && <p role="alert" className="text-sm text-red-700">Укажите обе даты. Начало периода должно быть не позже окончания.</p>}
      {((canViewMoney && validPeriod) || canViewAccounts) && (
        <div className={`grid gap-4 ${canViewMoney && validPeriod && canViewAccounts ? 'lg:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]' : ''}`}>
          {canViewMoney && validPeriod && (
            <Panel title="Денежные остатки и обороты" result={moneyResult}
              retry={{ label: 'Повторить загрузку оборотов', onClick: () => setMoneyRetry(value => value + 1) }}
              controls={comparisonPeriod && (
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={currentView.compareTurnover === true}
                  onChange={event => setView({ compareTurnover: event.target.checked })} />
                Сравнить с предыдущим периодом
              </label>
            )}>{({ summary }) => {
              const incomparable = summary.currencyStatus === 'mixed' || summary.currencyStatus === 'unknown';
              const balanceCurrency = incomparable ? null : summary.currencyStatus === 'empty' ? 'RUB' : summary.currency;
              const periodTurnover = readTurnover(summary);
              const balanceRows: [string, ReactNode][] = [
                ['Остаток на начало периода', money(summary.startBalance, balanceCurrency)],
                ['Остаток на конец периода', money(summary.endBalance, balanceCurrency)],
              ];
              const balanceNotice = incomparable && (
                <p className="mb-3 text-sm text-amber-800">{summary.periodTurnover
                  ? 'Общий остаток недоступен. В журнале есть разные валюты или операции без валюты.'
                  : 'Общие суммы недоступны. В журнале есть разные валюты или операции без валюты.'}</p>
              );
              if (!periodTurnover) {
                return (
                  <div className="space-y-3">
                    <p role="alert" className="text-sm text-red-700">Не удалось подтвердить обороты за выбранный период.</p>
                    <button type="button" onClick={() => setMoneyRetry(value => value + 1)}
                      className="text-sm font-medium text-indigo-700 underline">Повторить загрузку оборотов</button>
                    {balanceNotice}
                    <Metrics rows={balanceRows} />
                  </div>
                );
              }
              const periodCurrency = turnoverCurrency(periodTurnover);
              const externalTurnover = periodTurnover.income != null && Number.isFinite(periodTurnover.income)
                && periodTurnover.expense != null && Number.isFinite(periodTurnover.expense);
              const currency = summary.periodTurnover
                ? periodCurrency ?? (hasEmptyTurnover(periodTurnover) ? balanceCurrency : null)
                : balanceCurrency;
              const income = externalTurnover ? periodTurnover.income ?? null : summary.periodTurnover ? null : summary.income;
              const expense = externalTurnover ? periodTurnover.expense ?? null : summary.periodTurnover ? null : summary.expense;
              const currencyRows = summary.periodTurnover?.byCurrency;
              const showCurrencyRows = !periodCurrency && !!currencyRows?.length;
              const turnover = (value: number | null, direction: 'Income' | 'Expense', code = periodCurrency ?? undefined) => {
                const amount = money(value, code ?? currency);
                if (value == null || !code || !onOpenMoneyJournal || (!externalTurnover && !showCurrencyRows)) return amount;
                const label = direction === 'Income' ? 'Открыть поступления за период' : 'Открыть расходы за период';
                return <button type="button" className="text-left text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-900"
                  aria-label={showCurrencyRows ? `${label} в ${code}` : label}
                  onClick={() => onOpenMoneyJournal('moneyTotal', { from, to, turnoverCurrency: code, direction })}>
                  {amount}
                </button>;
              };
              return (
                <>
                  {balanceNotice}
                  {summary.periodTurnover && !externalTurnover && !showCurrencyRows && (
                    <p className="mb-3 text-sm text-amber-800">Обороты за период нельзя сложить из-за разных или неизвестных валют.</p>
                  )}
                  {currency && !externalTurnover && (income != null || expense != null) && (
                    <p className="mb-3 text-sm text-amber-800">В общих оборотах могут учитываться внутренние переводы.</p>
                  )}
                  {!showCurrencyRows && <Metrics wide rows={[
                    ['Поступления', turnover(income, 'Income')],
                    ['Расходы', turnover(expense, 'Expense')],
                    [externalTurnover || incomparable ? 'Чистый денежный поток' : 'Разница поступлений и расходов',
                      money(income == null || expense == null ? null : income - expense, currency)],
                  ]} />}
                  {showCurrencyRows && (
                    <div className="mt-3 overflow-x-auto">
                      {summary.periodTurnover?.hasUnknownCurrency &&
                        <p className="mb-2 text-sm text-slate-700">В таблицу вошли только операции с указанной валютой.</p>}
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">Обороты за период по валютам</caption>
                        <thead><tr>
                          <th scope="col" className="px-1 py-2">Валюта</th>
                          <th scope="col" className="px-1 py-2">Поступления</th>
                          <th scope="col" className="px-1 py-2">Расходы</th>
                          <th scope="col" className="px-1 py-2">Чистый денежный поток</th>
                        </tr></thead>
                        <tbody className="divide-y">{currencyRows.map(row => (
                          <tr key={row.currency}>
                            <th scope="row" className="px-1 py-2">{row.currency}</th>
                            <td className="px-1 py-2">{turnover(row.income, 'Income', row.currency)}</td>
                            <td className="px-1 py-2">{turnover(row.expense, 'Expense', row.currency)}</td>
                            <td className="px-1 py-2">{money(row.income - row.expense, row.currency)}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  )}
                  <div className="mt-3"><Metrics rows={balanceRows} /></div>
                  {currentView.compareTurnover && comparisonPeriod &&
                    <TurnoverComparison current={summary} previous={comparison} period={comparisonPeriod}
                      onRetry={() => setComparisonRetry(value => value + 1)} />}
                </>
              );
            }}</Panel>
          )}
          {canViewAccounts && (
            <Panel title="Доходные счета с остатком на сегодня" result={receivablesOverview}>
              {summary => (
                <>
                  <p className="text-2xl font-semibold tabular-nums text-slate-900">{summary.invoiceCount}</p>
                  <button type="button" className="mt-2 text-sm font-medium text-indigo-700 hover:underline"
                    onClick={() => receivablesHeading.current?.focus()}>Посмотреть, кто должен</button>
                </>
              )}
            </Panel>
          )}
        </div>
      )}
      {canViewAccounts && (
        <section aria-labelledby={currentDebtTitleId} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <h2 id={currentDebtTitleId} className="mb-2 text-lg font-semibold text-slate-900">Задолженность на сегодня</h2>
          <Metrics rows={[
            ['Дебиторская задолженность', debtMetric(receivablesOverview, 'Открыть список «Нам должны»', receivablesHeading)],
            ['Кредиторская задолженность', debtMetric(payables, 'Открыть список «Мы должны»', payablesHeading)],
          ]} />
        </section>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {canViewMoney && validPeriod && (
          <Panel title="Динамика операций" result={movements}
            retry={{ label: 'Повторить загрузку графика', onClick: () => setMovementsRetry(value => value + 1) }}
            controls={(
            <label className="flex items-center gap-2 text-sm">
              Период графика
              <select className="rounded border border-slate-300 px-2 py-1" value={annualMovements ? 'annual' : 'selected'}
                onChange={event => setView({ annualMovements: event.target.value === 'annual' })}>
                <option value="selected">Период обзора</option>
                <option value="annual">Последние 12 месяцев</option>
              </select>
            </label>
          )}>
            {rows => <Movements rows={rows} period={movementPeriod} annual={annualMovements}
              selectedCurrency={currentView.movementCurrency}
              onCurrencyChange={movementCurrency => setView({ movementCurrency })}
              onOpen={onOpenMoneyJournal && (range => onOpenMoneyJournal('moneyTotal', range))} />}
          </Panel>
        )}
        {canViewAccounts && (
          <Panel title="Предстоящие расходные платежи" headingRef={upcomingHeading} result={upcomingResult} controls={
            <label className="flex flex-wrap items-center gap-2 text-sm">
              Период ближайших платежей
              <select className="rounded border border-slate-300 px-2 py-1" value={upcomingDays} onChange={event => {
                const days = Number(event.target.value);
                if (days === 0 || days === 7 || days === 30) selectUpcomingPage(1, days);
              }}>
                {Object.entries(upcomingPeriods).map(([days, label]) => <option key={days} value={days}>{label}</option>)}
              </select>
            </label>
          } footer={
            <>
            {upcomingResult && 'error' in upcomingResult && (
              <button type="button" className="mt-2 text-sm font-medium text-blue-700 underline"
                onClick={() => {
                  if (useDefaultUpcoming) setPayablesRetry(value => value + 1);
                  else setUpcomingPaymentsRetry(value => value + 1);
                }}>Повторить загрузку ближайших платежей</button>
            )}
            {(displayedUpcomingPage > 1 || hasMoreUpcomingPayments) && (
              <nav aria-label="Страницы ближайших платежей" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <button type="button" disabled={displayedUpcomingPage <= 1} className="rounded border px-2 py-1 disabled:opacity-50"
                  onClick={() => selectUpcomingPage(Math.max(1, displayedUpcomingPage - 1))}>
                  Предыдущие платежи
                </button>
                <span>Страница {displayedUpcomingPage}</span>
                <button type="button" disabled={!hasMoreUpcomingPayments} className="rounded border px-2 py-1 disabled:opacity-50"
                  onClick={() => selectUpcomingPage(displayedUpcomingPage + 1)}>Следующие платежи</button>
              </nav>
            )}
            </>
          }>{summary => (
            <>
              <Metrics rows={[
                [upcomingDays === 0 ? 'К оплате сегодня' : `К оплате сегодня и в следующие ${upcomingDays} дней`, money(summary.upcomingOutstanding, 'RUB')],
              ]} />
              {summary.upcomingPayments && (
                summary.upcomingPayments.length > 0 ? (
                  <div className="mt-3">
                    <h3 className="text-sm font-semibold text-slate-900">Ближайшие платежи</h3>
                    <ul className="divide-y divide-slate-100 text-sm">
                      {summary.upcomingPayments.map(payment => {
                        const invoiceId = payment.expenseInvoiceId;
                        return <li key={payment.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                          <div className="min-w-0">
                            <p className="break-words font-medium text-slate-900">{payment.supplierName}</p>
                            {payment.descriptionPreview && <p className="break-words text-xs text-slate-700">{payment.descriptionPreview}</p>}
                            <p className="break-words text-xs text-slate-600">
                              <time dateTime={payment.dueDate}>{toRuDate(payment.dueDate)}</time>
                              {payment.accountNumber && ` · Счёт № ${payment.accountNumber}`}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <span className="whitespace-nowrap font-medium tabular-nums">{money(payment.outstandingAmount, 'RUB')}</span>
                            {typeof invoiceId === 'number' && Number.isSafeInteger(invoiceId) && invoiceId > 0 && (
                              <button type="button"
                                ref={upcomingReturn.current?.id === payment.id && upcomingReturn.current.document === 'invoice'
                                  ? upcomingDocumentButton : undefined}
                                aria-label={`Открыть расходный счёт платежа №${payment.id} · ${payment.supplierName}`}
                                className="text-sm font-medium text-blue-700 hover:underline"
                                onClick={() => {
                                  if (onViewChange) setView({ returnToUpcomingPaymentId: payment.id, returnToUpcomingDocument: 'invoice' });
                                  onOpenInvoice(invoiceId, 'Expense');
                                }}>Открыть счёт</button>
                            )}
                            {onOpenPayment && payment.canOpenPayment === true && Number.isSafeInteger(payment.id) && payment.id > 0 && (
                              <button type="button"
                                ref={upcomingReturn.current?.id === payment.id && upcomingReturn.current.document === 'payment'
                                  ? upcomingDocumentButton : undefined}
                                aria-label={`Открыть платёж №${payment.id} · ${payment.supplierName}`}
                                className="text-sm font-medium text-blue-700 hover:underline"
                                onClick={() => {
                                  if (onViewChange) setView({ returnToUpcomingPaymentId: payment.id, returnToUpcomingDocument: 'payment' });
                                  onOpenPayment(payment.id, 'Expense');
                                }}>
                                Открыть платёж
                              </button>
                            )}
                          </div>
                        </li>;
                      })}
                    </ul>
                    {(summary.upcomingPaymentCount ?? 0) > summary.upcomingPayments.length && (
                      <p className="text-xs text-slate-600">
                        {displayedUpcomingPage > 1
                          ? `Платежи ${(displayedUpcomingPage - 1) * upcomingPaymentPageSize + 1}–${(displayedUpcomingPage - 1) * upcomingPaymentPageSize + summary.upcomingPayments.length} из ${summary.upcomingPaymentCount}.`
                          : `Показано ${summary.upcomingPayments.length} из ${summary.upcomingPaymentCount} платежей.`}
                      </p>
                    )}
                  </div>
                ) : <p className="mt-3 text-sm text-slate-600">Нет платежей со сроком в выбранном периоде.</p>
              )}
            </>
          )}</Panel>
        )}
        {canViewMoney && validPeriod && (
          <>
            <Panel title="Структура расходов" result={expenseCategories}
              retry={{ label: 'Повторить загрузку расходов', onClick: () => setExpenseCategoriesRetry(value => value + 1) }}>
              {rows => <ExpenseCategories rows={rows}
              selectedCurrency={currentView.expenseCurrency} expanded={currentView.expandedExpenseCategories ?? false}
              onCurrencyChange={expenseCurrency => setView({ expenseCurrency, expandedExpenseCategories: false })}
              onExpandedChange={expandedExpenseCategories => setView({ expandedExpenseCategories })}
              onOpen={onOpenMoneyJournal && (expenseSlice => onOpenMoneyJournal('moneyTotal', { from, to, expenseSlice }))}
              onOpenTotal={onOpenMoneyJournal && (turnoverCurrency => onOpenMoneyJournal('moneyTotal', {
                from, to, turnoverCurrency, direction: 'Expense',
              }))} />}</Panel>
            <Panel title="Последние операции" result={operationResult} footer={
              <>
                {operationResult && 'error' in operationResult && <button type="button"
                  className="mt-2 text-sm font-medium text-indigo-700 underline"
                  onClick={() => (operationPage === 1 ? setMoneyRetry : setOperationsRetry)(value => value + 1)}>
                  Повторить загрузку операций
                </button>}
                <OverviewPagination label="Страницы последних операций" page={operationPage} displayedPage={operationData?.page}
                  total={operationData?.total ?? 0} pageSize={operationData?.pageSize ?? operationPageSize}
                  onPageChange={page => setView({ operationPage: { from, to, page } })} />
                {open('moneyTotal', 'Открыть журнал операций', () => openMoney('moneyTotal'))}
              </>
            }>{({ items }) => (
              operationPage > 1 && items.length === 0
                ? <p className="text-sm text-slate-600">На этой странице операций нет.</p>
                : <RecentOperations rows={items} onOpenOperation={openOperation} onOpenPayment={onOpenPayment} />
            )}</Panel>
            <Panel title="Остатки по источникам" headingRef={balanceHeading} result={accountBalances}
              retry={{ label: 'Повторить загрузку остатков', onClick: () => setAccountBalancesRetry(value => value + 1) }}>
              {rows => <BalancesBySource rows={rows} startDate={from} endDate={to}
                companyId={currentView.balanceCompanyId} onCompanyChange={balanceCompanyId => setView({ balanceCompanyId })}
                expandedSources={currentView.expandedBalanceSources}
                returnTo={balanceReturn.current} returnRef={balanceReturnButton}
                onSourceToggle={(source, expanded) => setView(previous => ({
                  expandedBalanceSources: expanded
                    ? [...new Set([...(previous.expandedBalanceSources ?? []), source])]
                    : previous.expandedBalanceSources?.filter(item => item !== source),
                }))}
                onOpenSource={source => {
                  if (onViewChange) setView({ returnToBalance: { source } });
                  openMoney(sources[source].tab);
                }}
                onOpenAccount={onOpenMoneyJournal && ((source, moneyAccountId) => {
                  if (onViewChange) setView(previous => ({
                    returnToBalance: { source, accountId: moneyAccountId },
                    expandedBalanceSources: [...new Set([...(previous.expandedBalanceSources ?? []), source])],
                  }));
                  onOpenMoneyJournal(sources[source].tab, { from, to, moneyAccountId });
                })} />}
            </Panel>
          </>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {canViewAccounts && validPeriod && (
          <>
            <Panel title="Доходные счета за период" result={incomeInvoices} footer={(
              <RecentInvoices type="Income" period={period} refreshCount={refreshCount} {...invoiceListNavigation}
                page={invoicePages?.Income ?? 1} onPageChange={page => setInvoicePage('invoicePages', 'Income', page)}
                expanded={expandedInvoices.Income === true} onExpandedChange={expanded => setView({ expandedInvoices: { ...expandedInvoices, Income: expanded } })} />
            )}>{summary => (
              <>
                <Metrics rows={[
                  ['Выставлено счетов', <InvoiceTotal {...summary.total} />],
                  ['Полностью оплачено счетов', paidInvoiceMetric('Income', summary.paid.count)],
                  ['Счетов с остатком', invoiceDebtMetric('Income', 'outstanding', 'Показать доходные счета с остатком', summary.outstandingInvoiceCount)],
                  ['Остаток к получению', money(summary.pending.amount + summary.overdue.amount, 'RUB')],
                  ['Просрочено к получению', invoiceDebtMetric('Income', 'overdue', 'Показать просроченные доходные счета', summary.overdueOutstanding)],
                ]} />
                {renderPaidInvoices('Income', summary.paid.count)}
                {(summary.outstandingInvoiceCount !== undefined || (summary.overdueOutstanding ?? 0) > 0) && renderInvoiceDebt('Income', summary)}
                {open('accountsIncome', 'Открыть доходные счета', onOpenInvoiceJournal && (() => onOpenInvoiceJournal('Income', { from, to })))}
              </>
            )}</Panel>
            <Panel title="Расходные счета за период" result={expenseInvoices} footer={(
              <RecentInvoices type="Expense" period={period} refreshCount={refreshCount} {...invoiceListNavigation}
                page={invoicePages?.Expense ?? 1} onPageChange={page => setInvoicePage('invoicePages', 'Expense', page)}
                expanded={expandedInvoices.Expense === true} onExpandedChange={expanded => setView({ expandedInvoices: { ...expandedInvoices, Expense: expanded } })} />
            )}>{summary => (
              <>
                <Metrics rows={[
                  ['Получено счетов', <InvoiceTotal {...summary.total} />],
                  ['Полностью оплачено счетов', paidInvoiceMetric('Expense', summary.paid.count)],
                  ['Счетов с остатком', invoiceDebtMetric('Expense', 'outstanding', 'Показать расходные счета с остатком', summary.outstandingInvoiceCount)],
                  ['Остаток к оплате', money(summary.pending.amount + summary.overdue.amount, 'RUB')],
                  ['Просрочено к оплате', invoiceDebtMetric('Expense', 'overdue', 'Показать просроченные расходные счета', summary.overdueOutstanding)],
                ]} />
                {renderPaidInvoices('Expense', summary.paid.count)}
                {(summary.outstandingInvoiceCount !== undefined || (summary.overdueOutstanding ?? 0) > 0) && renderInvoiceDebt('Expense', summary)}
                {open('accountsExpense', 'Открыть расходные счета', onOpenInvoiceJournal && (() => onOpenInvoiceJournal('Expense', { from, to })))}
              </>
            )}</Panel>
          </>
        )}
        {validPeriod && (canViewAccounts || canViewActs) && (
          <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">Статусы документов за период</h2>
            {canViewAccounts && (
              <>
                <InvoiceWorkflowCounts type="Income" period={period} labels={invoiceLabels}
                  expanded={currentView.expandedWorkflow?.Income === true} onToggle={value => setWorkflowExpanded('Income', value)}
                  onOpen={onOpenInvoiceJournal && (workflowStatus => onOpenInvoiceJournal('Income', { from, to, workflowStatus }))} />
                <InvoiceWorkflowCounts type="Expense" period={period} labels={invoiceLabels}
                  expanded={currentView.expandedWorkflow?.Expense === true} onToggle={value => setWorkflowExpanded('Expense', value)}
                  onOpen={onOpenInvoiceJournal && (workflowStatus => onOpenInvoiceJournal('Expense', { from, to, workflowStatus }))} />
              </>
            )}
            {canViewActs && (
              <WorkflowCounts<ActWorkflowStatus> title="Статусы актов" rows={actWorkflowRows} labels={actLabels}
                expanded={actWorkflowExpanded} onToggle={value => setWorkflowExpanded('Acts', value)}
                onOpen={onOpenActJournal && (workflowStatus => onOpenActJournal({ from, to, workflowStatus }))}
                status={actWorkflowExpanded && (acts === null ? <p role="status" className="mt-2">Загрузка статусов актов…</p>
                  : actWorkflowRows === undefined && <div className="mt-2 space-y-1">
                    <p role="alert" className="text-red-700">{'error' in acts ? acts.error : 'Статусы актов недоступны.'}</p>
                    <button type="button" className="text-indigo-700 underline" onClick={() => setActsRetry(value => value + 1)}>
                      Повторить загрузку статусов актов
                    </button>
                  </div>)} />
            )}
          </section>
        )}
        {canViewAccounts && (
          <Panel title="Мы должны" headingRef={payablesHeading} result={supplierResult}
            retry={{ label: 'Повторить загрузку поставщиков', onClick: () => {
              if (supplierPage > 1 && suppliers !== null) setSupplierPageRetry(value => value + 1);
              else setPayablesRetry(value => value + 1);
            } }} footer={
            <OverviewPagination label="Страницы поставщиков" page={supplierPage} displayedPage={supplierSummary?.supplierPage}
              total={supplierSummary?.supplierGroupCount ?? 0}
              onPageChange={page => setView({ supplierPage: page })} />
          }>{summary => (
            <>
              <p className="mb-3 text-sm text-slate-600">
                {summary.asOfDate
                  ? `Остаток по доступным расходным платежам на ${toRuDate(summary.asOfDate)}. Платежи со сроком на эту дату ещё не просрочены.`
                  : 'Задолженность на сегодня по всем доступным расходным платежам.'}
              </p>
              <Metrics rows={[
                ['Всего к оплате', money(summary.totalOutstanding, 'RUB')],
                ['Просрочено', money(summary.overdueOutstanding, 'RUB')],
              ]} />
              <div className="mt-3"><SupplierDebts suppliers={summary.suppliers} total={summary.supplierGroupCount ?? summary.suppliers.length}
                asOfDate={summary.asOfDate}
                onOpenPayment={onOpenPayment} onOpenInvoice={onOpenInvoice}
                onLeaveForDocument={onViewChange ? returnToSupplierGroup => setView({ returnToSupplierGroup }) : undefined}
                documentPages={supplierDocumentPages} groupPage={summary.supplierPage ?? supplierPage}
                snapshot={currentSnapshot} onDocumentPage={(key, page) => setDebtDocumentPage('supplierDocuments', key, page)}
                onRefreshGroups={page => {
                  if (page !== undefined) setView({ supplierPage: page });
                  setPayablesRetry(value => value + 1);
                  setSupplierPageRetry(value => value + 1);
                }}
                expandedGroups={expandedDebtDocuments?.Expense ?? []} onToggle={ids => toggleDebtDocuments('Expense', ids)} /></div>
              {open('accountsExpense', 'Перейти к расходным счетам')}
            </>
          )}</Panel>
        )}
        {canViewAccounts && (
          <Panel title="Нам должны" headingRef={receivablesHeading} result={receivables}
            retry={{ label: 'Повторить загрузку должников', onClick: () => {
              if (debtorPage > 1 && firstDebtorPage) setDebtorPageRetry(value => value + 1);
              else setReceivablesRetry(value => value + 1);
            } }} footer={
            <OverviewPagination label="Страницы должников" page={debtorPage} displayedPage={debtorSummary?.debtorPage}
              total={debtorSummary?.debtorPage == null ? 0 : debtorSummary.counterpartyCount}
              onPageChange={page => setView({ debtorPage: page })} />
          }>{summary => (
            <>
              <p className="mb-3 text-sm text-slate-600">
                {summary.asOfDate
                  ? `Остаток по доступным доходным счетам на ${toRuDate(summary.asOfDate)}. Платежи со сроком на эту дату ещё не просрочены.`
                  : 'Текущий остаток по доступным доходным счетам с датой до сегодня включительно.'}
              </p>
              <Metrics rows={[
                ['Всего к получению', money(summary.totalOutstanding, 'RUB')],
                ...(summary.overdueOutstanding === undefined ? [] : [
                  ['Просрочено к получению', money(summary.overdueOutstanding, 'RUB')] as [string, ReactNode],
                ]),
                ['Счетов с остатком', summary.invoiceCount],
              ]} />
              {summary.debtors.length === 0 ? <p className="mt-3 text-sm text-slate-600">Открытых долгов по счетам нет.</p> : (
                <ul className="mt-3 divide-y divide-slate-100 text-sm">
                  {summary.debtors.map((debtor, index) => {
                    const groupKey = debtor.groupKey ?? `invoice:${debtor.invoices?.[0]?.id ?? index}`;
                    const overdue = debtor.overdueOutstanding ?? 0;
                    return (
                        <li key={groupKey} data-debt-group={groupKey} tabIndex={-1}
                          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                          <span className="min-w-0 break-words font-medium text-slate-900">{debtor.name}</span>
                          <div className="text-right tabular-nums">
                            <p className="whitespace-nowrap font-medium">{money(debtor.outstanding, 'RUB')}</p>
                            {overdue > 0 && (
                              <p className="text-xs text-rose-700">Просрочено {money(overdue, 'RUB')}</p>
                            )}
                          </div>
                          <DebtDocuments label="Счета с остатком"
                            totals={{ count: debtor.invoiceCount, amount: debtor.outstanding,
                              overdue: debtor.overdueOutstanding, asOfDate: summary.asOfDate }}
                            page={debtor.documentPage == null ? undefined
                              : Math.min(debtorDocumentPages?.[groupKey] ?? 1, lastDebtPage(debtor.invoiceCount))}
                            onPageChange={debtor.groupKey ? page => setDebtDocumentPage('debtorDocuments', groupKey, page) : undefined}
                            onRefreshGroups={page => {
                              if (page !== undefined) setView({ debtorPage: page });
                              setReceivablesRetry(value => value + 1);
                              setDebtorPageRetry(value => value + 1);
                            }}
                            groupKey={debtor.groupKey ?? undefined} groupPage={summary.debtorPage ?? debtorPage} snapshot={currentSnapshot}
                            expanded={expandedDebtDocuments?.Income?.includes(groupKey) ?? false}
                            onToggle={() => toggleDebtDocuments('Income', groupKey)}
                            rows={(debtor.invoices ?? []).map(invoice => ({ ...invoice, title: `Счёт № ${invoice.number || invoice.id}` }))}
                            onOpen={id => {
                              if (onViewChange) setView({ returnToDebtorGroup: debtor.groupKey ?? undefined });
                              onOpenInvoice(id, 'Income');
                            }} />
                        </li>
                    );
                  })}
                </ul>
              )}
              {summary.counterpartyCount > summary.debtors.length && (
                <p className="mt-2 text-xs text-slate-600">Показано {summary.debtors.length} из {summary.counterpartyCount} позиций.</p>
              )}
              {open('accountsIncome', 'Перейти к доходным счетам')}
            </>
          )}</Panel>
        )}
        {canViewActs && validPeriod && (
          <Panel title="Акты за период" result={acts}
            retry={{ label: 'Повторить загрузку актов', onClick: () => setActsRetry(value => value + 1) }}>{summary => (
            <>
              <p className="mb-2 text-sm text-slate-600">По дате акта и его текущему статусу.</p>
              <Metrics rows={([
                ['Создано', 'Created', 'Открыть созданные акты', summary.created.count],
                ['Передано', 'Transferred', 'Открыть переданные акты', summary.transferred.count],
                ['Подписано', 'Signed', 'Открыть подписанные акты', summary.signed.count],
                ['Расторгнуто', 'Terminated', 'Открыть расторгнутые акты', summary.terminated.count],
              ] as const).map(([label, status, actionLabel, count]) => [label, onOpenActJournal && count > 0 ? (
                <button type="button" aria-label={`${actionLabel} · ${count}`}
                  className="text-left text-indigo-700 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-900"
                  onClick={() => onOpenActJournal({ from, to, status })}>{count}</button>
              ) : count])} />
              {open('acts', 'Открыть акты', onOpenActJournal && (() => onOpenActJournal({ from, to })))}
            </>
          )}</Panel>
        )}
        {canViewContracts && validPeriod && (
          <Panel title="Договоры за период" result={contracts}
            retry={{ label: 'Повторить загрузку договоров', onClick: () => setContractsRetry(value => value + 1) }}
            footer={(
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
                <button type="button" className="text-sm font-medium text-indigo-700 hover:underline"
                  onClick={() => onOpenContracts({ from, to })}>Открыть договоры</button>
                <button type="button" className="text-sm font-medium text-indigo-700 hover:underline"
                  onClick={() => onOpenContracts({ counterpartyRole: 'Unspecified' })}>Договоры без указанной роли за всё время</button>
              </div>
            )}>{summary => (
            <>
              <Metrics rows={[[ 'Всего договоров', summary.total ]]} />
              {(summary.signedInPeriod || summary.terminatedInPeriod) && (
                <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                  {([
                    ['signed', 'Подписано за период', summary.signedInPeriod],
                    ['terminated', 'Расторгнуто за период', summary.terminatedInPeriod],
                  ] as const).map(([dateBasis, label, row]) => row && (
                    <div key={dateBasis} className="rounded-lg bg-slate-50 px-3 py-2">
                      <dt><button type="button" className="text-left font-medium text-indigo-700 hover:underline"
                        onClick={() => onOpenContracts({ from, to, dateBasis })}>{label}</button></dt>
                      <dd className="font-semibold tabular-nums">{row.count}</dd>
                      {row.fixedAmount != null && <dd className="text-xs text-slate-600">
                        {money(row.fixedAmount, 'RUB')} по договорам с фиксированной ценой
                      </dd>}
                    </div>
                  ))}
                </dl>
              )}
              {summary.byCounterpartyRole && <div className="mt-3 grid gap-2 sm:grid-cols-3">
                {summary.byCounterpartyRole.map(({ role, signed, terminated }) => (
                  <section key={role ?? 'Unspecified'} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <h3 className="font-semibold">{role === 'Client' ? 'Договоры с клиентами'
                      : role === 'Supplier' ? 'Договоры с поставщиками' : 'Роль не указана'}</h3>
                    <dl className="mt-1 space-y-1">
                      {([['signed', 'Подписано', signed], ['terminated', 'Расторгнуто', terminated]] as const).map(([dateBasis, label, row]) => (
                        <div key={dateBasis} className="flex flex-wrap justify-between gap-x-2">
                          <dt><button type="button" className="text-indigo-700 hover:underline"
                            onClick={() => onOpenContracts({ from, to, dateBasis, counterpartyRole: role ?? 'Unspecified' })}>{label}</button></dt>
                          <dd className="tabular-nums">{row.count}{row.fixedAmount != null && ` · ${money(row.fixedAmount, 'RUB')}`}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
              </div>}
              {summary.byStatus.some(row => row.fixedAmount != null) && (
                <p className="mt-2 text-xs text-slate-600">Суммы по договорам с фиксированной ценой, у которых указана сумма.</p>
              )}
              {summary.byStatus.length > 0 && (
                <dl className="mt-2 divide-y divide-slate-100 text-sm">
                  {([...Object.keys(DEFAULT_CONTRACT_STATUS_LABELS), null] as (ContractStatus | null)[]).map(status => {
                    const row = summary.byStatus.find(item => item.status === status);
                    return row && row.count > 0 ? (
                      <div key={status ?? 'unknown'} className="flex justify-between gap-2 py-1">
                        <dt>
                          {status === null ? 'Статус не распознан' : (
                            <button type="button" className="text-left font-medium text-indigo-700 hover:underline"
                              onClick={() => onOpenContracts({ from, to, status })}>{contractLabels[status]}</button>
                          )}
                        </dt>
                        <dd className="text-right tabular-nums">
                          <div>{row.count}</div>
                          {row.fixedAmount != null && (
                            <div className="text-xs text-slate-600">
                              {money(row.fixedAmount, 'RUB')}
                              {row.fixedAmountCount !== undefined && row.fixedAmountCount < row.count && (
                                <span className="ml-1">({row.fixedAmountCount} из {row.count})</span>
                              )}
                            </div>
                          )}
                        </dd>
                      </div>
                    ) : null;
                  })}
                </dl>
              )}
            </>
          )}</Panel>
        )}
        {canViewMoney && <PlannedTaxPayments today={today} refreshCount={refreshCount} onOpen={setSelectedOperation}
          view={currentView.plannedTax} onViewChange={plannedTax => setView({ plannedTax })} />}
        {canViewTaxRegister && (
          <Panel title="Налоговый регистр" result={taxCompanies}>{companies => (
            <TaxRegisterOverview companies={companies} initialYear={Number(today.slice(0, 4))} refreshCount={refreshCount}
              view={currentView.taxRegister} onViewChange={taxRegister => setView({ taxRegister })} />
          )}</Panel>
        )}
      </div>
      {canViewMoney && selectedOperation && (
        <RecentOperationDetail key={selectedOperation.id} selection={selectedOperation}
          onClose={() => setSelectedOperation(null)} onOpenOperation={openOperation}
          onOpenInvoice={canViewAccounts ? (id, type) => {
            if (onViewChange) setView({ returnToOperation: selectedOperation });
            onOpenInvoice(id, type);
          } : undefined} />
      )}
    </div>
  );
}
