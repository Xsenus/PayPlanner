// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { getContractReconciliationWarnings, validateContractTerminationCheck } from './contracts';
import type { ContractTerminationCheck } from '../types';

describe('validateContractTerminationCheck', () => {
  const invoice = { id: 8, number: 'Д-8', direction: 'Income' as const, amount: 1120,
    paid: 800, outstanding: 320, ownershipConfirmed: true };
  const check: ContractTerminationCheck = {
    contractId: 77, contractStatus: 'Concluded', financialReviewVersion: 'confirmed',
    hasUnpaidInvoices: true, unpaidInvoiceCount: 1, unpaidInvoiceAmount: 320,
    invoiceCount: 2, invoices: [invoice], standalonePayments: [],
  };

  it('accepts the visible balance when access hides some invoices and accepts a supported legacy response', () => {
    expect(validateContractTerminationCheck(check, 77)).toBe(check);
    const legacy = { hasUnpaidInvoices: false, unpaidInvoiceCount: 0, unpaidInvoiceAmount: 0 };
    expect(validateContractTerminationCheck(legacy, 77)).toBe(legacy);
  });

  it('checks the sum of invoice balances in exact cents', () => {
    const fractional = { ...check, unpaidInvoiceCount: 2, unpaidInvoiceAmount: 0.3,
      invoices: [{ ...invoice, outstanding: 0.1 }, { ...invoice, id: 9, outstanding: 0.2 }] };
    expect(validateContractTerminationCheck(fractional, 77)).toBe(fractional);
    expect(() => validateContractTerminationCheck({ ...fractional, unpaidInvoiceAmount: 0.31 }, 77))
      .toThrow('Не удалось подтвердить сведения');
  });

  it.each<ContractTerminationCheck>([
    { ...check, contractId: 78 },
    { ...check, financialReviewVersion: null },
    { ...check, unpaidInvoiceAmount: 0 },
    { ...check, unpaidInvoiceCount: 0 },
    { ...check, invoices: [invoice, invoice] },
    { ...check, invoices: [{ ...invoice, paid: NaN }] },
    { ...check, unpaidInvoiceAmount: 320.004 },
    { ...check, invoices: [{ ...invoice, outstanding: 320.001 }] },
    { ...check, invoices: [{ ...invoice, paid: 799.999 }] },
    { ...check, invoices: [{ ...invoice, cancelledOutstanding: 0.009 }] },
    { ...check, invoices: [{ ...invoice, installments: [
      { id: 9, dueDate: '2026-11-16', amount: 320, paid: 0, outstanding: 319.995, cancelledAmount: 0 },
    ] }] },
    { ...check, standalonePayments: [
      { id: 1, direction: 'Income', dueDate: '2026-11-16', paid: 0.001, outstanding: 0 },
    ] },
    { ...check, invoices: [{ ...invoice, closableDirectOutstanding: -1 }] },
    { ...check, invoices: undefined },
    { ...check, standalonePayments: undefined },
  ])('rejects an inconsistent financial review %#', response => {
    expect(() => validateContractTerminationCheck(response, 77)).toThrow('Не удалось подтвердить сведения');
  });
});

describe('getContractReconciliationWarnings', () => {
  it('returns warnings when fixed contract differs from invoices or acts by more than five percent', () => {
    const warnings = getContractReconciliationWarnings({
      billingMode: 'Fixed',
      amount: 100_000,
      activeIncomeInvoiceAmountTotal: 112_000,
      actAmountTotal: 90_000,
    });

    expect(warnings).toEqual([
      {
        kind: 'invoices',
        label: 'Сумма действующих доходных счетов выше суммы договора на 12%',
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
        activeIncomeInvoiceAmountTotal: 200_000,
        actAmountTotal: 0,
      }),
    ).toEqual([]);

    expect(
      getContractReconciliationWarnings({
        billingMode: 'Fixed',
        amount: 100_000,
        activeIncomeInvoiceAmountTotal: 105_000,
        actAmountTotal: 95_000,
      }),
    ).toEqual([]);
  });

  it('keeps act warnings when the active invoice total is unavailable', () => {
    expect(getContractReconciliationWarnings({
      billingMode: 'Fixed',
      amount: 100_000,
      actAmountTotal: 90_000,
    }).map(warning => warning.kind)).toEqual(['acts']);
  });
});
