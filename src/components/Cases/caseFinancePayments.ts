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
  return payment.plannedDate || payment.date || payment.paidDate || '';
}

export function calendarDay(payment: ClientCaseFinancePayment) {
  return toDateInputValue(getPaymentCalendarDate(payment));
}

export const emptyPaymentFilter = { search: '', from: '', to: '' };
export const paymentExportLimit = 5000;

function normalizeSearch(value: string) {
  return value.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ');
}

export function selectCasePayments(payments: ClientCaseFinancePayment[], filter: typeof emptyPaymentFilter) {
  const { from, to } = filter;
  const query = normalizeSearch(filter.search);
  if (!query && !from && !to) return payments;
  return payments.filter(payment => {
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
