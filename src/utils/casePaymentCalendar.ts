import type { ClientCaseFinancePayment } from '../types';

export const paymentCalendarStates = ['planned', 'overdue', 'paid', 'cancelled', 'reversed'] as const;
export type PaymentCalendarState = typeof paymentCalendarStates[number];

// Match the entire label: "unpaid" and "оплачен частично" still have an open balance.
const paidStatus = /^(?:completed?|(?:fully\s*)?paid|(?:полностью\s+)?оплачен[аоы]?(?:\s+полностью)?)$/u;

export function getPaymentCalendarState(payment: ClientCaseFinancePayment): PaymentCalendarState {
  if (payment.status === 'ClosedByTermination') {
    return 'reversed';
  }
  const status = String(payment.status ?? '').trim().toLowerCase();
  if (status.includes('cancel') || status.includes('отмен')) {
    return 'cancelled';
  }

  if ((Number.isFinite(payment.outstandingAmount) && payment.outstandingAmount <= 0) || paidStatus.test(status)) {
    return 'paid';
  }

  if (status.includes('overdue') || status.includes('проср')) {
    return 'overdue';
  }

  return 'planned';
}
