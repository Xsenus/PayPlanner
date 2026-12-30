import { describe, expect, it } from 'vitest';
import type { ClientCaseFinancePayment } from '../types';
import { filterCaseFinance } from './caseFinanceFilters';
import { getPaymentCalendarState } from './casePaymentCalendar';

function payment(status: string, outstandingAmount = 400): ClientCaseFinancePayment {
  return {
    id: 1, type: 'Income', documentKind: 'Payment', status, amount: 500,
    paidAmount: 500 - outstandingAmount, outstandingAmount, date: '2026-04-15', plannedDate: '2026-04-15',
  };
}

describe('PAY-28 payment calendar states', () => {
  it.each(['unpaid', 'Not Paid', 'incomplete', 'PartiallyPaid', 'неоплачен', 'Не оплачено', 'Оплачен частично'])(
    'keeps %s with an open balance out of the paid filter', status => {
      const row = payment(status);
      const detail = { contracts: [], invoices: [], payments: [row] };
      const empty = { search: '', from: '', to: '' };
      expect(getPaymentCalendarState(row)).toBe('planned');
      expect(filterCaseFinance(detail, { ...empty, paymentState: 'paid' }).payments).toEqual([]);
      expect(filterCaseFinance(detail, { ...empty, paymentState: 'planned' }).payments).toEqual([row]);
    },
  );

  it.each(['Overdue · unpaid', 'Просрочено, не оплачено', 'Partially paid overdue'])(
    'keeps %s overdue when a balance remains', status => {
      expect(getPaymentCalendarState(payment(status))).toBe('overdue');
    },
  );

  it.each(['Completed', 'Complete', 'Paid', ' FULLY PAID ', 'Оплачен', 'оплачено', 'Полностью оплачена'])(
    'honours the explicit settled state %s', status => {
      expect(getPaymentCalendarState(payment(status))).toBe('paid');
    },
  );

  it.each([
    ['unpaid', 'planned'], ['неоплачен', 'planned'], ['Overdue', 'overdue'],
    ['Paid', 'paid'], ['ClosedByTermination', 'reversed'], ['Cancelled', 'cancelled'],
  ])('does not treat a missing balance as a settlement for %s', (status, expected) => {
    const row = payment(status);
    // Model an incomplete payload at the JSON boundary, without changing the DTO.
    Object.assign(row, { outstandingAmount: null });
    expect(getPaymentCalendarState(row)).toBe(expected);
    const detail = { contracts: [], invoices: [], payments: [row] };
    const filters = { search: '', from: '', to: '', paymentState: 'paid' as const };
    expect(filterCaseFinance(detail, filters).payments).toEqual(expected === 'paid' ? [row] : []);
  });

  it('keeps the existing precedence for settled, cancelled and reversed rows', () => {
    expect(getPaymentCalendarState(payment('Overdue', 0))).toBe('paid');
    expect(getPaymentCalendarState(payment('Cancelled', 0))).toBe('cancelled');
    expect(getPaymentCalendarState(payment('ClosedByTermination', 0))).toBe('reversed');
  });
});
