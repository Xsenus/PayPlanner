import { describe, expect, it } from 'vitest';
import type { ClientCaseFinancePayment } from '../types';
import { buildCaseFinanceCsv } from './caseFinanceCsv';

const payment: ClientCaseFinancePayment = {
  id: 713,
  date: '2026-03-01',
  plannedDate: '2026-03-20',
  paidDate: '2026-03-21',
  type: 'Income',
  documentKind: 'Payment',
  status: 'Completed',
  description: 'Оплата; "А"',
  invoiceNumber: 'Д-16',
  paymentOrderNumber: 'П-5',
  paymentSourceName: 'Касса',
  amount: 12500.5,
  paidAmount: 12500.5,
  outstandingAmount: 0,
};

describe('case finance CSV', () => {
  it('exports localized visible fields with separate document, calendar and paid dates', () => {
    const header = buildCaseFinanceCsv([]);
    expect(header.startsWith('\uFEFF"ID";"Дата";"Дата в календаре";"Дата оплаты"')).toBe(true);
    expect(header.split(';')).toHaveLength(14);
    expect(buildCaseFinanceCsv([payment])).toBe(
      header + '\r\n713;"01.03.2026";"20.03.2026";"21.03.2026";"Оплата";"Доход";"Оплачен";'
      + '"Оплата; ""А""";"Д-16";"П-5";"Касса";"12500,50";"12500,50";"0,00"',
    );
  });

  it('keeps every filtered installment in the given order across page boundaries', () => {
    const rows = Array.from({ length: 51 }, (_, i) => ({
      ...payment, id: 100 - i, description: `Взнос №${100 - i}`, invoiceId: 321,
    }));
    const body = buildCaseFinanceCsv(rows).split('\r\n').slice(1);
    expect(body).toHaveLength(rows.length);
    rows.forEach((row, i) => expect(body[i]).toContain(`;"${row.description}";`));
  });

  it('neutralizes spreadsheet formulas, preserves negative amounts and uses the calendar fallback', () => {
    const csv = buildCaseFinanceCsv([{
      ...payment, plannedDate: '', paidDate: null, type: 'Expense', status: 'ClosedByTermination',
      description: '=1+2', invoiceNumber: '  +A1', paymentOrderNumber: '-1+2',
      paymentSourceName: '@SUM(1)', amount: -15.75, paidAmount: 0, outstandingAmount: 0,
    }]);
    expect(csv).toContain('"01.03.2026";"01.03.2026";"";"Оплата";"Расход";"Закрыт сторно"');
    expect(csv).toContain(`"'=1+2";"'  +A1";"'-1+2";"'@SUM(1)";"-15,75";"0,00";"0,00"`);
  });

  it.each(['\u200B=1', '\u2060＋2', '  ＠3', '－4'])('escapes hidden and full-width formula prefixes %s', description => {
    expect(buildCaseFinanceCsv([{ ...payment, description }])).toContain(`;"'${description.trim()}";`);
  });

  it('excludes service JSON, contract details and internal references', () => {
    const csv = buildCaseFinanceCsv([{
      ...payment, description: '{"serviceId":765432}', contractId: 891234, contractNumber: 'Договор №321',
      invoiceId: 954321,
    }]);
    expect(csv).not.toMatch(/serviceId|765432|Договор №321|891234|954321/);
    expect(csv).toContain('"Д-16"');
  });
});
