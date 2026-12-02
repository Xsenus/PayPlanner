import { describe, expect, it } from 'vitest';

import type { Payment } from '../types';
import {
  INSTALLMENT_PAYMENT_MARKER,
  buildManualInstallmentPlan,
  deriveInstallmentPlanFromPayments,
} from './installmentPlan';

function createPayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 1,
    date: '2026-05-10',
    plannedDate: '2026-05-10',
    amount: 5600,
    type: 'Income',
    status: 'Pending',
    isPaid: false,
    description: 'Installment payment',
    createdAt: '2026-05-01T00:00:00Z',
    updatedAt: null,
    documentKind: 'Payment',
    systemNotes: '',
    ...overrides,
  } as Payment;
}

describe('installmentPlan', () => {
  it('shows paid installments and the new due date after a schedule replacement', () => {
    function installment(id: number, sequence: number, amount: number, total: number, date: string, status: Payment['status']) {
      return createPayment({
        id, date, plannedDate: date, amount, status,
        systemNotes: INSTALLMENT_PAYMENT_MARKER + ' ' + JSON.stringify({
          sequence, total: 100000, toPay: total, months: total === 120000 ? 3 : 2,
          startDate: '2026-05-10', item: { sequence, date, payment: amount, principal: amount },
        }),
      });
    }
    const paid = installment(20, 1, 40000, 120000, '2026-05-10', 'Completed');
    const removed = installment(21, 2, 80000, 120000, '2026-06-10', 'Cancelled');
    const replacement = installment(22, 2, 60000, 100000, '2026-07-01', 'Pending');
    expect(deriveInstallmentPlanFromPayments([paid, removed, replacement], true)).toMatchObject({
      toPay: 100000,
      months: 2,
      items: [{ sequence: 1, payment: 40000 }, { sequence: 2, payment: 60000, date: '2026-07-01' }],
    });
  });

  it('restores a saved manual plan from the invoice payment metadata', () => {
    const { plan } = buildManualInstallmentPlan('50 000,00', [
      { date: '2026-11-20', amount: '40 000' },
      { date: '2026-12-03', amount: '10 000' },
    ]);
    if (!plan) throw new Error('Expected a valid manual schedule');

    const payments = plan.items.map((item) => createPayment({
      id: item.sequence,
      amount: item.payment,
      date: item.date,
      plannedDate: item.date,
      systemNotes: `${INSTALLMENT_PAYMENT_MARKER} ${JSON.stringify({
        IsManual: true,
        Total: plan.total,
        ToPay: plan.toPay,
        Months: plan.months,
        StartDate: plan.startDate,
        Sequence: item.sequence,
        Item: item,
      })}`,
    }));

    expect(deriveInstallmentPlanFromPayments(payments)).toMatchObject({
      isManual: true,
      total: 50000,
      items: [
        { date: '2026-11-20', payment: 40000 },
        { date: '2026-12-03', payment: 10000 },
      ],
    });
  });

  it('returns null when payments do not contain installment metadata', () => {
    const result = deriveInstallmentPlanFromPayments([
      createPayment({
        id: 10,
        description: 'Regular payment',
      }),
    ]);

    expect(result).toBeNull();
  });

  it('rebuilds the installment plan from sibling installment payments and ignores the invoice record', () => {
    const invoiceRecord = createPayment({
      id: 24,
      documentKind: 'Invoice',
      amount: 10000,
      description: 'Invoice #24',
      systemNotes: `${INSTALLMENT_PAYMENT_MARKER} {"sequence":99}`,
    });

    const firstInstallment = createPayment({
      id: 25,
      date: '2026-05-10',
      plannedDate: '2026-05-10',
      amount: 5600,
      description: 'Installment 1/2',
      systemNotes: `${INSTALLMENT_PAYMENT_MARKER} ${JSON.stringify({
        sequence: 1,
        total: 10000,
        downPayment: 0,
        annualRate: 0,
        months: 2,
        startDate: '2026-05-10',
        roundingMode: 'none',
        roundingStep: null,
        toPay: 11200,
        overpay: 1200,
        loanAmount: 10000,
        baseMonthlyPayment: 5600,
        roundedMonthlyPayment: 5600,
        item: {
          sequence: 1,
          date: '2026-05-10',
          principal: 5000,
          interest: 600,
          payment: 5600,
          balance: 5000,
        },
      })}`,
    });

    const secondInstallment = createPayment({
      id: 26,
      date: '2026-06-10',
      plannedDate: '2026-06-10',
      amount: 5600,
      description: 'Installment 2/2',
      systemNotes: `${INSTALLMENT_PAYMENT_MARKER} ${JSON.stringify({
        sequence: 2,
        total: 10000,
        downPayment: 0,
        annualRate: 0,
        months: 2,
        startDate: '2026-05-10',
        roundingMode: 'none',
        roundingStep: null,
        toPay: 11200,
        overpay: 1200,
        loanAmount: 10000,
        baseMonthlyPayment: 5600,
        roundedMonthlyPayment: 5600,
        item: {
          sequence: 2,
          date: '2026-06-10',
          principal: 5000,
          interest: 600,
          payment: 5600,
          balance: 0,
        },
      })}`,
    });

    const result = deriveInstallmentPlanFromPayments([
      secondInstallment,
      invoiceRecord,
      firstInstallment,
    ]);

    expect(result).not.toBeNull();
    expect(result).toMatchObject({
      total: 10000,
      months: 2,
      startDate: '2026-05-10',
      toPay: 11200,
      overpay: 1200,
      items: [
        expect.objectContaining({
          sequence: 1,
          date: '2026-05-10',
          payment: 5600,
        }),
        expect.objectContaining({
          sequence: 2,
          date: '2026-06-10',
          payment: 5600,
        }),
      ],
    });
  });

  it('rebuilds metadata written by the backend with PascalCase fields and numeric rounding mode', () => {
    const payment = createPayment({
      systemNotes: `${INSTALLMENT_PAYMENT_MARKER} ${JSON.stringify({
        Sequence: 1,
        Total: 100000,
        DownPayment: 0,
        AnnualRate: 0,
        Months: 4,
        StartDate: '2026-07-11',
        RoundingMode: 2,
        RoundingStep: 6000,
        ToPay: 100000,
        Overpay: 0,
        LoanAmount: 100000,
        BaseMonthlyPayment: 25000,
        RoundedMonthlyPayment: 30000,
        Item: {
          Sequence: 1,
          Date: '2026-07-11',
          Principal: 30000,
          Interest: 0,
          Payment: 30000,
          Balance: 70000,
        },
      })}`,
    });

    expect(deriveInstallmentPlanFromPayments([payment])).toMatchObject({
      total: 100000,
      months: 4,
      startDate: '2026-07-11',
      roundingMode: 'up',
      roundingStep: 6000,
      items: [expect.objectContaining({ sequence: 1, payment: 30000, balance: 70000 })],
    });
  });
});
