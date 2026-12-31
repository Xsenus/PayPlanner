import { describe, expect, it } from 'vitest';
import { filterCaseFinance, financePaymentDescription, getPaymentCalendarDate, sortCasePayments } from './caseFinanceFilters';

const payment = {
  id: 21, documentKind: 'Accrual', type: 'Expense', status: 'ClosedByTermination',
  amount: 25.5, paidAmount: 15, outstandingAmount: 0, date: '2026-04-04', paidDate: '2026-05-01',
  plannedDate: '2026-04-01T00:00:00+07:00', paymentOrderNumber: 'ПП-5', invoiceNumber: 'С-9',
  description: '[Этап 1] Возврат', paymentSourceName: 'Наличные',
};
const records = {
  contracts: [{ id: 3, number: 'Д-4', title: 'Ведение  счёта', date: '2026-03-31', status: 'Заключён' }],
  invoices: [{
    id: 9, number: 'С-9', date: '2026-04-01', status: 'Pending', amount: 300, paidAmount: 200,
    outstandingAmount: 100, workflowStatus: 'Active', contractNumber: 'Д-4',
  }],
  payments: [payment, { ...payment, id: 22, date: '', plannedDate: '', description: '{"serviceId":765432}' }],
};
const select = (search = '', from = '', to = '') => filterCaseFinance(records, { search, from, to });

describe('case finance filters', () => {
  it('uses adjusted partial balances alongside the calendar state and excludes closed or unpaid rows', () => {
    const open = { ...payment, status: 'Processing', outstandingAmount: 10.5 };
    const rows = [
      open,
      { ...open, id: 22, status: 'Overdue', type: 'Income', documentKind: 'Invoice' },
      { ...open, id: 23, status: 'Pending', paidAmount: 0.01, outstandingAmount: 25.49 },
      { ...open, id: 24, paidAmount: 0 },
      { ...open, id: 25, paidAmount: -1 },
      { ...open, id: 26, status: 'Cancelled' },
      { ...open, id: 27, status: 'ClosedByTermination' },
      { ...open, id: 28, status: 'Completed' },
      { ...open, id: 29, outstandingAmount: 0 },
      { ...open, id: 30, paidAmount: 25.5 },
      { ...open, id: 31, status: 'Partial', paidAmount: 0, description: 'Частичная оплата' },
    ];
    const detail = { ...records, payments: rows };
    const partial = { search: '', from: '', to: '', partialOnly: true };
    const visible = filterCaseFinance(detail, partial);
    expect(visible.active).toBe(true);
    expect(visible.payments.map(row => row.id)).toEqual([21, 22, 23]);
    expect(visible.contracts).toEqual(records.contracts);
    expect(visible.invoices).toEqual(records.invoices);
    expect(filterCaseFinance(detail, { ...partial, paymentState: 'planned' }).payments).toEqual([rows[0], rows[2]]);
    expect(filterCaseFinance(detail, { ...partial, kind: 'Income', paymentDocument: 'Invoice',
      paymentState: 'overdue', search: 'возврат', from: '2026-04-01', to: '2026-04-01' }).payments).toEqual([rows[1]]);
    expect(filterCaseFinance(detail, { ...partial, paymentState: 'paid' }).payments).toEqual([]);
    expect(filterCaseFinance(detail, { ...partial, partialOnly: false }).payments).toBe(rows);
  });

  it('uses the payment document kind, never the invoice number, description or a guessed legacy kind', () => {
    const rows = ['Accrual', 'Invoice', 'Payment', '', 'Legacy'].map((documentKind, i) => ({
      ...payment, id: i + 1, documentKind, description: 'Оплата по счёту', invoiceNumber: 'Д-4',
    }));
    const detail = { ...records, payments: rows };
    const empty = { search: '', from: '', to: '' };
    const expected = { Accrual: [1], Invoice: [2], Payment: [3], other: [4, 5] };
    for (const paymentDocument of Object.keys(expected) as (keyof typeof expected)[]) {
      const selected = filterCaseFinance(detail, { ...empty, paymentDocument });
      expect(selected.active).toBe(true);
      expect(selected.payments.map(row => row.id)).toEqual(expected[paymentDocument]);
      expect(selected.contracts).toEqual(records.contracts);
      expect(selected.invoices).toEqual(records.invoices);
    }
    const combined = { search: 'оплата', from: '2026-04-01', to: '2026-04-01',
      kind: 'Expense', paymentDocument: 'Accrual', paymentState: 'reversed' } as const;
    expect(filterCaseFinance(detail, combined).payments).toEqual([rows[0]]);
    expect(filterCaseFinance(detail, { ...combined, kind: 'Income' }).payments).toEqual([]);
    expect(filterCaseFinance(detail, { ...combined, paymentState: 'paid' }).payments).toEqual([]);
    expect(filterCaseFinance(detail, { ...combined, to: '2026-03-31' }).payments).toEqual([]);
    expect(filterCaseFinance(detail, empty).payments).toBe(rows);
  });

  it('filters by calendar state without changing the related documents or treating a partial payment as paid', () => {
    const rows = [
      payment,
      { ...payment, id: 22, status: 'Cancelled' },
      { ...payment, id: 23, status: 'Processing', outstandingAmount: 10.5 },
      { ...payment, id: 24, status: 'Overdue', outstandingAmount: 10.5 },
      { ...payment, id: 25, status: 'Completed' },
      { ...payment, id: 26, status: 'Overdue', type: 'Income', outstandingAmount: 10.5 },
    ];
    const detail = { ...records, payments: rows };
    const empty = { search: '', from: '', to: '' };
    const expected = { planned: [23], paid: [25], overdue: [24, 26], cancelled: [22], reversed: [21] };
    for (const paymentState of Object.keys(expected) as (keyof typeof expected)[]) {
      const result = filterCaseFinance(detail, { ...empty, paymentState });
      expect(result.active).toBe(true);
      expect(result.payments.map(row => row.id)).toEqual(expected[paymentState]);
      expect(result.contracts).toEqual(records.contracts);
      expect(result.invoices).toEqual(records.invoices);
    }
    const combined = { search: 'Возврат', from: '2026-04-01', to: '2026-04-01', paymentState: 'overdue', kind: 'Expense' } as const;
    expect(filterCaseFinance(detail, combined).payments).toEqual([rows[3]]);
    expect(filterCaseFinance(detail, { ...combined, search: 'другое' }).payments).toEqual([]);
    expect(filterCaseFinance(detail, empty).payments).toBe(rows);
  });

  it('orders all payments stably, keeps missing dates last and applies direction only to payments', () => {
    const rows = [payment, records.payments[1], { ...payment, id: 23, type: 'Income', amount: 10,
      plannedDate: '0001-01-01T00:00:00', outstandingAmount: 7 }, { ...payment, id: 24, type: 'Unknown', amount: 40 }];
    const ids = (order: string) => sortCasePayments(rows, order).map(row => row.id);
    expect(ids('dateAsc')).toEqual([21, 24, 23, 22]);
    expect(ids('dateDesc')).toEqual([23, 21, 24, 22]);
    expect(ids('amountAsc')).toEqual([23, 21, 22, 24]);
    expect(ids('amountDesc')).toEqual([24, 21, 22, 23]);
    expect(ids('balanceDesc')).toEqual([23, 21, 22, 24]);
    expect(ids('default')).toEqual([21, 22, 23, 24]);
    const incoming = filterCaseFinance({ ...records, payments: rows }, { search: '', from: '', to: '', kind: 'Income' });
    expect(incoming.payments).toEqual([rows[2]]);
    expect(incoming.contracts).toEqual(records.contracts);
    expect(incoming.invoices).toEqual(records.invoices);
    expect(select('#21').payments).toEqual([payment]);
  });

  it('uses inclusive civil dates with no timezone shift and never substitutes the actual payment date', () => {
    expect(select('  ').payments).toBe(records.payments);
    expect(select('', '', '2026-03-31').contracts).toEqual(records.contracts);
    const april = select('', '2026-04-01', '2026-04-01');
    expect(april.contracts).toEqual([]);
    expect(april.invoices).toEqual(records.invoices);
    expect(april.payments).toEqual([payment]);
    expect(select('', '2026-04-02').payments).toEqual([]);
    expect(getPaymentCalendarDate({ ...payment, plannedDate: '0001-01-01T00:00:00' })).toBe(payment.date);
    expect(getPaymentCalendarDate({ ...payment, plannedDate: 'invalid' })).toBe(payment.date);
    expect(getPaymentCalendarDate(records.payments[1])).toBe('');
    expect(select('', '2026-05-01', '2026-04-01')).toEqual({
      active: true, invalid: true, payments: [], invoices: [], contracts: [],
    });
  });

  it('matches visible fields independently, ignoring case, extra spaces and ё', () => {
    expect(select(' ВЕДЕНИЕ счета ').contracts).toEqual(records.contracts);
    expect(select('д-4').invoices).toEqual(records.invoices);
    expect(select('д-4').payments).toEqual([]);
    expect(select('ожидает').invoices).toEqual(records.invoices);
    for (const search of ['пп-5', 'с-9', 'сторно', 'расход', 'начисление', 'НАЛИЧНЫЕ']) {
      expect(select(search).payments).toEqual(records.payments);
    }
    expect(select('возврат').payments).toEqual([payment]);
    expect(select('возврат', '2026-04-02').payments).toEqual([]);
    expect(select('765432').payments).toEqual([]);
    expect(financePaymentDescription(payment)).toBe(payment.description);
    expect(financePaymentDescription({ ...payment, description: '[{"internal":1}]' })).toBe('С-9');
    expect(records.payments).toHaveLength(2);
  });
});
