import type { ClientCaseFinanceDetail, ClientCaseFinancePayment, DocumentKind } from '../types';
import { getPaymentCalendarState, type PaymentCalendarState } from './casePaymentCalendar';
import { toDateInputValue } from './dateUtils';

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  Pending: 'Ожидает',
  Completed: 'Оплачен',
  Overdue: 'Просрочен',
  Processing: 'В обработке',
  Cancelled: 'Отменен',
  ClosedByTermination: 'Закрыт сторно',
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  Income: 'Доход',
  Expense: 'Расход',
};

const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  Invoice: 'Счет',
  Accrual: 'Начисление',
  Payment: 'Оплата',
};

type PaymentDocument = DocumentKind | 'other';

const paymentDocuments: readonly { value: PaymentDocument; label: string }[] = [
  { value: 'Payment', label: 'Оплаты' },
  { value: 'Accrual', label: 'Начисления' },
  { value: 'Invoice', label: 'Счета' },
  { value: 'other', label: 'Прочие и без вида' },
];

function isDocumentKind(value: string): value is DocumentKind {
  return Object.hasOwn(DOCUMENT_KIND_LABELS, value);
}

function paymentDocumentOf(row: ClientCaseFinancePayment): PaymentDocument {
  return isDocumentKind(row.documentKind) ? row.documentKind : 'other';
}

export function paymentDocumentOptions(rows: readonly ClientCaseFinancePayment[], selected?: PaymentDocument) {
  const available = new Set<PaymentDocument>();
  for (const row of rows) available.add(paymentDocumentOf(row));
  // Keep the selection visible if rechecking the export removed its last row.
  if (selected) available.add(selected);
  if (!selected && available.size < 2) return [];
  return paymentDocuments.filter(option => available.has(option.value));
}

export function formatFinanceStatus(value?: string | null) {
  if (!value) return '—';
  return PAYMENT_STATUS_LABELS[value] ?? value;
}

export function formatFinanceType(value?: string | null) {
  if (!value) return '—';
  return PAYMENT_TYPE_LABELS[value] ?? value;
}

export function formatDocumentKind(value?: string | null) {
  if (!value) return 'Документ';
  return isDocumentKind(value) ? DOCUMENT_KIND_LABELS[value] : value;
}

function financeDate(value?: string | null) {
  const day = toDateInputValue(value);
  return day === '0001-01-01' ? '' : day;
}

export function getPaymentCalendarDate(payment: ClientCaseFinancePayment) {
  return financeDate(payment.plannedDate) || financeDate(payment.date);
}

export function financePaymentDescription(payment: ClientCaseFinancePayment) {
  const text = payment.description?.trim();
  const fallback = payment.invoiceNumber || `Платеж #${payment.id}`;
  if (!text) return fallback;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      JSON.parse(text);
      return fallback;
    } catch {
      // A regular description may start with a bracket, e.g. "[Этап 2]".
    }
  }
  return text;
}

function normalize(value: string) {
  return value.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\s+/gu, ' ');
}

export const paymentOrders = {
  default: 'По умолчанию',
  dateAsc: 'Сначала ранние',
  dateDesc: 'Сначала поздние',
  amountDesc: 'Сначала крупные суммы',
  amountAsc: 'Сначала малые суммы',
  balanceDesc: 'Сначала большой остаток',
};

// Keep the API order for ties. Never mutate the list used for the calendar or reset.
export function sortCasePayments(rows: ClientCaseFinancePayment[], order: string) {
  switch (order) {
    case 'dateAsc':
    case 'dateDesc': {
      const direction = order === 'dateAsc' ? 1 : -1;
      return rows.map(payment => ({ payment, day: getPaymentCalendarDate(payment) }))
        .sort((a, b) => a.day && b.day ? direction * a.day.localeCompare(b.day) : Number(!a.day) - Number(!b.day))
        .map(row => row.payment);
    }
    case 'amountDesc': return [...rows].sort((a, b) => b.amount - a.amount);
    case 'amountAsc': return [...rows].sort((a, b) => a.amount - b.amount);
    case 'balanceDesc': return [...rows].sort((a, b) => b.outstandingAmount - a.outstandingAmount);
    default: return rows;
  }
}

// A partial payment can be either planned or overdue. Use the adjusted case balances.
export function isPartialCasePayment(row: ClientCaseFinancePayment) {
  if (!(row.paidAmount > 0 && row.paidAmount < row.amount && row.outstandingAmount > 0)) return false;
  const state = getPaymentCalendarState(row);
  return state === 'planned' || state === 'overdue';
}

export type CaseFinanceFilters = {
  search: string;
  from: string;
  to: string;
  kind?: '' | 'Income' | 'Expense';
  paymentState?: PaymentCalendarState;
  paymentDocument?: PaymentDocument;
  partialOnly?: boolean;
};

export function filterCaseFinance(
  { contracts, invoices, payments }: Pick<ClientCaseFinanceDetail, 'contracts' | 'invoices' | 'payments'>,
  { search, from, to, kind, paymentState, paymentDocument, partialOnly }: CaseFinanceFilters,
) {
  const query = normalize(search);
  const invalid = Boolean(from && to && from > to);
  const active = Boolean(query || from || to || kind || paymentState || paymentDocument || partialOnly);
  if (!active) return { contracts, invoices, payments, active, invalid };
  if (invalid) return { contracts: [], invoices: [], payments: [], active, invalid };

  const withinPeriod = (day: string) => (!from && !to) || (day !== '' && day >= from && (!to || day <= to));
  const matches = (...fields: (string | null | undefined)[]) =>
    !query || fields.some(field => field && normalize(field).includes(query));

  // Each list is scoped by the API. Never expand matches via related records.
  return {
    active,
    invalid,
    contracts: contracts.filter(row => withinPeriod(financeDate(row.date))
      && matches(row.number, row.title, row.status)),
    invoices: invoices.filter(row => withinPeriod(financeDate(row.date))
      && matches(row.number, row.contractNumber, formatFinanceStatus(row.status))),
    payments: payments.filter(row => (!kind || row.type === kind)
      && (!paymentDocument || paymentDocumentOf(row) === paymentDocument)
      && (!partialOnly || isPartialCasePayment(row))
      && (!paymentState || getPaymentCalendarState(row) === paymentState)
      && withinPeriod(getPaymentCalendarDate(row))
      && matches(`#${row.id}`, financePaymentDescription(row), row.invoiceNumber, row.paymentOrderNumber, row.paymentSourceName,
        formatFinanceStatus(row.status), formatDocumentKind(row.documentKind), formatFinanceType(row.type))),
  };
}
