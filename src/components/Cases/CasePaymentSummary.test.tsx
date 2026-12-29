import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ClientCaseFinancePayment } from '../../types';
import { CasePaymentSummary } from './CasePaymentSummary';

const payment = (id: number, patch: Partial<ClientCaseFinancePayment>): ClientCaseFinancePayment => ({
  id, type: 'Income', status: 'Completed', amount: 0, outstandingAmount: 0, paidAmount: 0,
  date: '2021-01-02', plannedDate: '2021-01-02', documentKind: 'Payment', ...patch,
});

function values(name: string) {
  const group = within(screen.getByRole('group', { name }));
  return Object.fromEntries(group.getAllByRole('term').map(term => [
    term.textContent, term.nextElementSibling?.textContent?.replace(/\s/gu, ''),
  ]));
}

describe('PAY-28 payment summary', () => {
  it('uses the server status and outstanding amount for partial payments instead of the browser clock or invoice face value', () => {
    const rows = [
      payment(1, { status: 'Processing', amount: 600, paidAmount: 100, outstandingAmount: 500 }),
      payment(2, { status: 'Overdue', amount: 650, paidAmount: 100, outstandingAmount: 550 }),
      payment(3, { status: 'ClosedByTermination', amount: 250, paidAmount: 250 }),
      payment(4, { status: 'Cancelled' }),
      payment(5, { type: 'Expense', amount: 30.1, paidAmount: 30.1 }),
      payment(6, { type: 'Expense', status: 'Pending', amount: 30.2, paidAmount: 20.1, outstandingAmount: 10.1 }),
    ];
    render(<CasePaymentSummary payments={rows} restricted={false} />);
    expect(values('Доходы')).toEqual({
      'Оплачено': '450₽', 'Ожидается': '500₽', 'Просрочено': '550₽', 'Всего по плану': '1500₽', 'Остаток долга': '1050₽',
    });
    expect(values('Расходы')).toEqual({
      'Оплачено': '50,20₽', 'Ожидается': '10,10₽', 'Просрочено': '0₽', 'Всего по плану': '60,30₽', 'Остаток долга': '10,10₽',
    });
  });

  it('keeps an unknown type separate, preserves an advance and clears absent groups and the empty selection', () => {
    const rows = [
      payment(1, { amount: 500, paidAmount: 650 }),
      payment(2, { type: 'Legacy', amount: 41, paidAmount: 41 }),
    ];
    const { rerender } = render(<CasePaymentSummary payments={rows} restricted />);
    expect(values('Доходы')['Оплачено']).toBe('650₽');
    expect(values('Доходы')['Остаток долга']).toBe('0₽');
    expect(values('Без типа')['Оплачено']).toBe('41₽');
    expect(screen.queryByRole('group', { name: 'Расходы' })).toBeNull();
    rerender(<CasePaymentSummary payments={[rows[0]]} restricted />);
    expect(screen.queryByRole('group', { name: 'Без типа' })).toBeNull();
    rerender(<CasePaymentSummary payments={[]} restricted />);
    expect(screen.queryByRole('region')).toBeNull();
  });
});
