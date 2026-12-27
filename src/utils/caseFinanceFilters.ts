import type { ClientCaseFinanceDetail, ClientCaseFinancePayment } from '../types';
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

export type CaseFinanceFilters = { search: string; from: string; to: string };

export function filterCaseFinance(
  { contracts, invoices, payments }: Pick<ClientCaseFinanceDetail, 'contracts' | 'invoices' | 'payments'>,
  { search, from, to }: CaseFinanceFilters,
) {
  const query = normalize(search);
  const invalid = Boolean(from && to && from > to);
  const active = Boolean(query || from || to);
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
    payments: payments.filter(row => withinPeriod(getPaymentCalendarDate(row))
      && matches(financePaymentDescription(row), row.invoiceNumber, row.paymentOrderNumber, row.paymentSourceName,
        formatFinanceStatus(row.status), formatDocumentKind(row.documentKind), formatFinanceType(row.type))),
  };
}
