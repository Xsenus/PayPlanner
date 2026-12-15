// @vitest-environment node

import { describe, expect, it } from 'vitest';

import type { Payment } from '../types';
import {
  INSTALLMENT_PAYMENT_MARKER,
  buildManualInstallmentPlan,
  buildTwiceMonthlyInstallmentPlan,
  deriveInstallmentPlanFromPayments,
  installmentScheduleTotal,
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
  const terms = {
    startDate: '2026-12-13', firstDay: '15', secondDay: '30', firstAmount: '11 500', secondAmount: '10 000',
  };

  it('caps the last payment at the exact cents due and restores the selected day after February', () => {
    const { plan } = buildTwiceMonthlyInstallmentPlan('76 500,01', terms);
    expect(plan?.items.map(item => [item.date, item.payment])).toEqual([
      ['2026-12-15', 11500], ['2026-12-30', 10000],
      ['2027-01-15', 11500], ['2027-01-30', 10000],
      ['2027-02-15', 11500], ['2027-02-28', 10000],
      ['2027-03-15', 11500], ['2027-03-30', 500.01],
    ]);
    expect(plan?.items.at(-1)).toMatchObject({ balance: 0, principal: 500.01, interest: 0 });
    expect(plan).toMatchObject({ isManual: true, total: 76500.01, toPay: 76500.01, months: 8 });
  });

  it('uses the next applicable slot and its own amount in a leap year', () => {
    const { plan } = buildTwiceMonthlyInstallmentPlan('21500', { ...terms, startDate: '2028-02-26' });
    expect(plan?.items.map(item => [item.date, item.payment])).toEqual([
      ['2028-02-29', 10000], ['2028-03-15', 11500],
    ]);
    const partial = buildTwiceMonthlyInstallmentPlan('0,01', { ...terms, startDate: '2026-12-31' });
    expect(partial.plan?.items).toEqual([
      { date: '2027-01-15', sequence: 1, payment: 0.01, principal: 0.01, interest: 0, balance: 0 },
    ]);
  });

  it('does not truncate schedules that exceed the manual payment limit', () => {
    expect(buildTwiceMonthlyInstallmentPlan('645000', terms).plan?.items).toHaveLength(60);
    const overflow = buildTwiceMonthlyInstallmentPlan('645000,01', terms);
    expect(overflow.plan).toBeNull();
    expect(overflow.error).toContain('60');
  });

  it.each([
    { firstDay: '0' }, { firstDay: '30' }, { secondDay: '32' }, { secondDay: '10' },
    { firstAmount: '0' }, { secondAmount: '1,234' }, { firstAmount: '-1' },
    { startDate: '2027-02-29' }, { startDate: '9999-12-31' },
  ])('rejects invalid twice-monthly rules %j', changes => {
    expect(buildTwiceMonthlyInstallmentPlan('20000', { ...terms, ...changes }).plan).toBeNull();
  });

  it('reads calendar edits only from this invoice and retains contractual totals without allocating a discrepancy', () => {
    const first = createPayment({
      invoiceId: 11, id: 41, amount: 11500.25, plannedDate: '2026-05-15', paidAmount: 1000,
      systemNotes: INSTALLMENT_PAYMENT_MARKER + ' ' + JSON.stringify({
        IsManual: true, Sequence: 1, Total: 21500, ToPay: 21500, Months: 2, StartDate: '2026-05-10',
        Item: { Sequence: 1, Payment: 10750, Principal: 10750, Balance: 10750, Date: '2026-05-10' },
      }),
    });
    const second = createPayment({
      invoiceId: 11, id: 42, amount: 10000, plannedDate: '2026-05-30',
      systemNotes: INSTALLMENT_PAYMENT_MARKER + ' ' + JSON.stringify({
        isManual: true, sequence: 2, total: 21500, toPay: 21500, months: 2, startDate: '2026-05-10',
        item: { sequence: 2, payment: 10750, principal: 10750, balance: 0, date: '2026-05-30' },
      }),
    });
    const payments = [second, first, { ...first, id: 43, invoiceId: 12 }, { ...second, id: 44, invoiceId: null }];
    const plan = deriveInstallmentPlanFromPayments(payments, false, 11);
    expect(plan).toMatchObject({
      isManual: true, total: 21500, toPay: 21500, startDate: '2026-05-15',
      items: [
        { payment: 11500.25, principal: 11500.25, date: '2026-05-15', balance: 9999.75 },
        { payment: 10000, principal: 10000, date: '2026-05-30', balance: 0 },
      ],
    });
    expect(installmentScheduleTotal(plan!)).toBe(21500.25);
    expect(first.paidAmount).toBe(1000);
    expect(first.systemNotes).toContain('"Payment":10750');
    expect(deriveInstallmentPlanFromPayments(payments, false, null)).toBeNull();
    const split = { ...first, amount: 1000, systemNotes: first.systemNotes + '\n[pp:partial-remainder-source] {}' };
    expect(deriveInstallmentPlanFromPayments([split, second], false, 11)?.items[0].payment).toBe(10750);
  });

  it('keeps the down payment and interest separate from edited installments', () => {
    const rows = [1, 2].map(sequence => createPayment({
      invoiceId: 45, id: sequence, amount: sequence === 1 ? 6100.15 : 5099.85,
      systemNotes: INSTALLMENT_PAYMENT_MARKER + ' ' + JSON.stringify({
        sequence, total: 12000, downPayment: 2000, toPay: 13200, overpay: 1200, months: 2,
        item: { sequence, payment: 5600, interest: 600, principal: 5000, date: '2026-05-10' },
      }),
    }));
    const plan = deriveInstallmentPlanFromPayments(rows, false, 45);
    expect(plan?.items).toMatchObject([
      { principal: 5500.15, interest: 600, balance: 4499.85 },
      { principal: 4499.85, interest: 600, balance: 0 },
    ]);
    expect(installmentScheduleTotal(plan!)).toBe(13200);
  });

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
