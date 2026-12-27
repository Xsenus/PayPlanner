import { describe, expect, it } from 'vitest';
import { filterCaseFinance, financePaymentDescription, getPaymentCalendarDate } from './caseFinanceFilters';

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
