import type { ClientCaseFinancePayment } from '../types';
import {
  financePaymentDescription,
  formatDocumentKind,
  formatFinanceStatus,
  formatFinanceType,
  getPaymentCalendarDate,
} from './caseFinanceFilters';
import { csvCell } from './csv';
import { toRuDate } from './dateUtils';

const header = [
  'Дата', 'Дата в календаре', 'Дата оплаты', 'Документ', 'Вид', 'Статус', 'Назначение',
  '№ счёта', '№ платёжного документа', 'Источник оплаты', 'Сумма', 'Оплачено', 'Остаток',
].map(csvCell).join(';');

const money = new Intl.NumberFormat('ru-RU', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

// Keep negative amounts numeric. Only validated numbers may bypass text escaping.
function moneyCell(amount: number): string {
  return Number.isFinite(amount) ? `"${money.format(amount)}"` : '""';
}

export function buildCaseFinanceCsv(payments: readonly ClientCaseFinancePayment[]): string {
  const rows = payments.map(payment => [
    csvCell(toRuDate(payment.date)),
    csvCell(toRuDate(getPaymentCalendarDate(payment))),
    csvCell(toRuDate(payment.paidDate)),
    csvCell(formatDocumentKind(payment.documentKind)),
    csvCell(formatFinanceType(payment.type)),
    csvCell(formatFinanceStatus(payment.status)),
    csvCell(financePaymentDescription(payment)),
    csvCell(payment.invoiceNumber),
    csvCell(payment.paymentOrderNumber),
    csvCell(payment.paymentSourceName),
    moneyCell(payment.amount),
    moneyCell(payment.paidAmount),
    moneyCell(payment.outstandingAmount),
  ].join(';'));
  return `\uFEFF${[header, ...rows].join('\r\n')}`;
}
