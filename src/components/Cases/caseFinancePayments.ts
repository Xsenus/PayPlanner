import type { ClientCaseFinancePayment } from '../../types';
import { toDateInputValue, toRuDate } from '../../utils/dateUtils';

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

const DOCUMENT_KIND_LABELS: Record<string, string> = {
  Invoice: 'Счет',
  Accrual: 'Начисление',
  Payment: 'Оплата',
};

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
  return DOCUMENT_KIND_LABELS[value] ?? value;
}

export function getPaymentCalendarDate(payment: ClientCaseFinancePayment) {
  // Match ResolveFinancePaymentCalendarDate when .NET serializes default(DateTime).
  const planned = payment.plannedDate;
  return typeof planned === 'string' && planned && !planned.startsWith('0001-01-01')
    ? planned
    : payment.date || payment.paidDate || '';
}

export function calendarDay(payment: ClientCaseFinancePayment) {
  return toDateInputValue(getPaymentCalendarDate(payment));
}

export const emptyPaymentFilter = { search: '', from: '', to: '', kind: '', order: 'default' };
export const paymentExportLimit = 5000;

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
      return rows.map(payment => ({ payment, day: calendarDay(payment) }))
        .sort((a, b) => a.day && b.day ? direction * a.day.localeCompare(b.day) : Number(!a.day) - Number(!b.day))
        .map(row => row.payment);
    }
    case 'amountDesc': return [...rows].sort((a, b) => b.amount - a.amount);
    case 'amountAsc': return [...rows].sort((a, b) => a.amount - b.amount);
    case 'balanceDesc': return [...rows].sort((a, b) => b.outstandingAmount - a.outstandingAmount);
    default: return rows;
  }
}

function normalizeSearch(value: string) {
  return value.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ');
}

export function selectCasePayments(payments: ClientCaseFinancePayment[], filter: Omit<typeof emptyPaymentFilter, 'order'>) {
  const { from, to, kind } = filter;
  const query = normalizeSearch(filter.search);
  if (!query && !from && !to && !kind) return payments;
  return payments.filter(payment => {
    if (kind && payment.type !== kind) return false;
    if (from || to) {
      const day = calendarDay(payment);
      if (!day || (from && day < from) || (to && day > to)) return false;
    }
    return !query || [
      payment.description, payment.invoiceNumber, payment.paymentOrderNumber, payment.paymentSourceName,
      `#${payment.id}`, formatDocumentKind(payment.documentKind), formatFinanceType(payment.type), formatFinanceStatus(payment.status),
    ].some(value => value && normalizeSearch(value).includes(query));
  });
}

function csvCell(value: string | number | null | undefined) {
  if (typeof value === 'number') return String(value).replace('.', ',');
  // Keep each text field on one line and neutralize spreadsheet formulas, including after whitespace.
  const text = (value ?? '').replace(/[\r\n\t]+/gu, ' ').replaceAll('"', '""');
  return `"${/^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) ? "'" : ''}${text}"`;
}

export function casePaymentsCsv(payments: ClientCaseFinancePayment[]) {
  const header = ['ID', 'Дата', 'Дата в календаре', 'Дата оплаты', 'Документ', 'Тип', 'Статус',
    'Описание', 'Счёт', 'Источник', 'Номер документа', 'План', 'Оплачено', 'Остаток'];
  const rows = payments.map(payment => [
    payment.id, toRuDate(payment.date), toRuDate(getPaymentCalendarDate(payment)), toRuDate(payment.paidDate),
    formatDocumentKind(payment.documentKind), formatFinanceType(payment.type), formatFinanceStatus(payment.status),
    payment.description, payment.invoiceNumber, payment.paymentSourceName, payment.paymentOrderNumber,
    payment.amount, payment.paidAmount, payment.outstandingAmount,
  ]);
  return '\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n');
}
