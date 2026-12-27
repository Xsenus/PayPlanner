// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { getContractReconciliationWarnings, installmentSettlementText } from './contracts';

describe('installmentSettlementText', () => {
  const due = { paymentId: 3, dueDate: '2027-02-18', amount: 12.35, paidAmount: 0, outstandingAmount: 12.35, status: 'Pending' as const };
  const invoice = {
    paymentId: 1, date: '2026-12-01', status: 'Pending' as const, amount: 37.35, outstandingAmount: 12.35, needsVerification: false,
    installments: [
      { ...due, paymentId: 2, dueDate: '2026-12-16', amount: 25, paidAmount: 25, outstandingAmount: 0, status: 'Completed' as const },
      due,
      { ...due, paymentId: 4, dueDate: '2027-01-12', outstandingAmount: 0, status: 'Cancelled' as const },
    ],
  };
  const check = { hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 12.35, version: 'v1', invoices: [invoice] };

  it('uses the exact confirmed balance and omits paid and retired dates', () => {
    const terms = installmentSettlementText(check);
    expect(terms?.split('\n')).toHaveLength(2);
    expect(terms).toMatch(/12,35.*\nСрок оплаты 18\.02\.2027 — 12,35/);
  });

  it('never proposes partial, inconsistent, unverified or truncated terms', () => {
    expect(installmentSettlementText({ ...check, unpaidInvoiceAmount: null })).toBeUndefined();
    expect(installmentSettlementText({ ...check, unpaidInvoiceCount: 2 })).toBeUndefined();
    expect(installmentSettlementText({ ...check, unpaidInvoiceAmount: 12.36 })).toBeUndefined();
    for (const changes of [{ needsVerification: true }, { installments: [] }, { outstandingAmount: 12.34 },
      { installments: [{ ...due, status: 'Cancelled' as const }] }, { installments: [{ ...due, dueDate: '' }] }]) {
      expect(installmentSettlementText({ ...check, invoices: [{ ...invoice, ...changes }] })).toBeUndefined();
    }
    const many = Array.from({ length: 70 }, (_, index) => ({ ...due, paymentId: 100 + index }));
    expect(installmentSettlementText({ ...check, unpaidInvoiceAmount: 864.5,
      invoices: [{ ...invoice, outstandingAmount: 864.5, installments: many }] })).toBeUndefined();
  });
});

describe('getContractReconciliationWarnings', () => {
  it('returns warnings when fixed contract differs from invoices or acts by more than five percent', () => {
    const warnings = getContractReconciliationWarnings({
      billingMode: 'Fixed',
      amount: 100_000,
      invoiceAmountTotal: 112_000,
      actAmountTotal: 90_000,
    });

    expect(warnings).toEqual([
      {
        kind: 'invoices',
        label: 'Сумма счетов выше суммы договора на 12%',
        amount: 112_000,
        difference: 12_000,
        percent: 12,
      },
      {
        kind: 'acts',
        label: 'Сумма актов ниже суммы договора на 10%',
        amount: 90_000,
        difference: -10_000,
        percent: 10,
      },
    ]);
  });

  it('does not warn for actual contracts or differences within threshold', () => {
    expect(
      getContractReconciliationWarnings({
        billingMode: 'Actual',
        amount: 100_000,
        invoiceAmountTotal: 200_000,
        actAmountTotal: 0,
      }),
    ).toEqual([]);

    expect(
      getContractReconciliationWarnings({
        billingMode: 'Fixed',
        amount: 100_000,
        invoiceAmountTotal: 105_000,
        actAmountTotal: 95_000,
      }),
    ).toEqual([]);
  });
});
