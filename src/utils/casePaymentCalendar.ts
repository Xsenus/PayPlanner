import type { ClientCaseFinancePayment } from '../types';

export const paymentCalendarStates = ['planned', 'overdue', 'paid', 'cancelled', 'reversed'] as const;
export type PaymentCalendarState = typeof paymentCalendarStates[number];

export function getPaymentCalendarState(payment: ClientCaseFinancePayment): PaymentCalendarState {
  if (payment.status === 'ClosedByTermination') {
    return 'reversed';
  }
  const status = String(payment.status ?? '').toLowerCase();
  if (status.includes('cancel') || status.includes('отмен')) {
    return 'cancelled';
  }

  if (status.includes('complete') || status.includes('paid') || status.includes('оплачен') || payment.outstandingAmount <= 0) {
    return 'paid';
  }

  if (status.includes('overdue') || status.includes('проср')) {
    return 'overdue';
  }

  return 'planned';
}
