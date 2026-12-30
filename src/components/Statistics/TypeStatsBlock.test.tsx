import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Payment } from '../../types';
import { formatCurrencySmart } from '../../utils/formatters';
import { TypeStatsBlock } from './TypeStatsBlock';
import { TwoTypeStats } from './TwoTypeStats';

const summary = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useSummaryStats', () => ({ useSummaryStats: summary }));

const zero = { completedAmount: 0, pendingAmount: 0, overdueAmount: 0, totalAmount: 0 };
const money = (n: number) => formatCurrencySmart(n).full;
const cardValues = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('span[title]'), node => node.textContent);
const oldPayment = (type: Payment['type']) =>
  ({ type, status: 'Completed', amount: 750, date: '2026-06-30' } as Payment);

describe('TypeStatsBlock', () => {
  it.each([
    ['Income', 'income', 'доходам', 'Expense'],
    ['Expense', 'expense', 'расходам', 'Income'],
  ] as const)('shows the invoice mismatch only in the affected %s block without changing totals', (kind, key, label, other) => {
    const amounts = { ...zero, completedAmount: 4000, pendingAmount: 6000, remainingAmount: 6000, totalAmount: 10000 };
    const data = { income: zero, expense: zero, [key]: { ...amounts, hasInvoicePaymentMismatch: true } };
    summary.mockReturnValue({ loading: false, data });
    const { container, rerender } = render(<TypeStatsBlock kind={kind} invoiceId={7} />);
    expect(screen.getByRole('status').textContent).toContain('Оплаченная сумма по счёту расходится с суммой связанных платежей');
    expect(screen.getByRole('status').textContent).toContain(`В итогах по ${label} используется сумма из счёта`);
    expect(cardValues(container)).toEqual([4000, 6000, 0, 10000, 6000].map(money));

    rerender(<TypeStatsBlock kind={other} invoiceId={7} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(cardValues(container)).toEqual(Array(5).fill(money(0)));

    summary.mockReturnValue({ loading: false, data: { ...data, [key]: { ...amounts, hasInvoicePaymentMismatch: false } } });
    rerender(<TypeStatsBlock kind={kind} invoiceId={7} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(cardValues(container)).toEqual([4000, 6000, 0, 10000, 6000].map(money));
  });

  it('clears the mismatch while changing filters, on failure and for an unflagged response', () => {
    const previous = { income: { ...zero, hasInvoicePaymentMismatch: true }, expense: zero };
    const warning = /Оплаченная сумма по счёту расходится/;
    summary.mockReturnValue({ loading: false, data: previous });
    const { rerender } = render(<TypeStatsBlock kind="Income" invoiceId={7} />);
    expect(screen.getByText(warning)).toBeTruthy();

    summary.mockReturnValue({ loading: true, data: previous });
    rerender(<TypeStatsBlock kind="Income" invoiceId={8} />);
    expect(screen.queryByText(warning)).toBeNull();
    summary.mockReturnValue({ loading: false, data: previous, error: 'Unavailable' });
    rerender(<TypeStatsBlock kind="Income" invoiceId={8} />);
    expect(screen.queryByText(warning)).toBeNull();

    for (const income of [zero, { ...zero, hasInvoicePaymentMismatch: false }, { ...zero, hasInvoicePaymentMismatch: 'false' }]) {
      summary.mockReturnValue({ loading: false, data: { income, expense: zero } });
      rerender(<TypeStatsBlock kind="Income" invoiceId={8} />);
      expect(screen.queryByRole('status')).toBeNull();
    }
  });

  it('passes the same document filters and partial payment status to both layouts', () => {
    summary.mockClear().mockReturnValue({ loading: false, data: { income: zero, expense: zero } });
    const filters = { clientId: 2, caseId: 3, contractId: 4, invoiceId: 5, actId: 6 };
    render(<TwoTypeStats {...filters} filterScope="calendar" statusFilter="Processing" search="  июль  " />);
    const expected = { ...filters, filterScope: 'calendar', status: 'Processing', q: 'июль' };
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ ...expected, type: 'Income' }));
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ ...expected, type: 'Expense' }));
    for (const [params] of summary.mock.calls) expect(params).toMatchObject(expected);

    summary.mockClear();
    fireEvent.click(screen.getByRole('tab', { name: 'Расходы' }));
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ ...expected, type: 'Expense' }));
    for (const [params] of summary.mock.calls) expect(params).toMatchObject(expected);
  });

  it('requests only the selected payment type, even with both saved panels collapsed', () => {
    const storageKey = 'test.stats.fixed-type';
    const saved = JSON.stringify({ Income: true, Expense: true });
    localStorage.setItem(storageKey, saved);
    try {
      summary.mockClear().mockReturnValue({ loading: false, data: { income: zero, expense: zero } });
      const filters = { clientId: 3, filterScope: 'payments' as const, invoiceId: 9 };
      const { rerender } = render(<TwoTypeStats {...filters} type="Expense" storageKey={storageKey} />);
      expect(screen.queryByRole('tablist')).toBeNull();
      expect(screen.queryByText('Доходы')).toBeNull();
      expect(screen.getByRole('button', { name: /Расходы/ }).getAttribute('aria-expanded')).toBe('true');
      expect(summary).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...filters, type: 'Expense' }));

      summary.mockClear();
      rerender(<TwoTypeStats {...filters} type="Income" storageKey={storageKey} />);
      expect(screen.queryByText('Расходы')).toBeNull();
      expect(screen.getByRole('button', { name: /Доходы/ }).getAttribute('aria-expanded')).toBe('true');
      expect(summary).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...filters, type: 'Income' }));
      expect(localStorage.getItem(storageKey)).toBe(saved);
    } finally {
      localStorage.removeItem(storageKey);
    }
  });

  it('shows only outstanding amounts as pending and keeps the full amount of a partial payment', () => {
    summary.mockReturnValue({
      loading: false,
      data: { income: { ...zero, totalAmount: 5000, collectedAmount: 1000, pendingAmount: 4000, remainingAmount: 4000 } },
    });
    const { container } = render(<TypeStatsBlock kind="Income" statusFilter="Processing" />);
    expect(cardValues(container)).toEqual([0, 4000, 0, 5000, 4000].map(money));
    expect(screen.getByText(/Частичные оплаты сюда не входят/)).toBeTruthy();
    expect(screen.getByText(/Неоплаченный остаток по ожидаемым и частично оплаченным/)).toBeTruthy();
    expect(screen.getByText(/включая уже оплаченную часть/)).toBeTruthy();
  });

  it.each(['Income', 'Expense'] as const)('keeps a confirmed zero for %s with limited visibility', kind => {
    summary.mockReturnValue({
      loading: false,
      data: { isPartial: true, income: zero, expense: zero },
    });
    const { container } = render(<TypeStatsBlock kind={kind} rawPayments={[oldPayment(kind)]} />);

    expect(cardValues(container)).toEqual(Array(5).fill(money(0)));
    expect(screen.getByRole('status').textContent).toContain('только доступные вам платежи');
  });

  it('keeps explicit zero amounts ahead of legacy fields and computed debt', () => {
    summary.mockReturnValue({
      loading: false,
      data: {
        overall: 75,
        income: { ...zero, expected: 15, overdue: 25, remainingAmount: 0, remaining: 40 },
      },
    });
    const { container, rerender } = render(<TypeStatsBlock kind="Income" />);
    expect(cardValues(container)).toEqual(Array(5).fill(money(0)));

    summary.mockReturnValue({
      loading: false,
      data: { outgo: { completedAmount: 3, expected: 5, overdue: 7, debtLeft: 0, remaining: 12 }, overall: 15 },
    });
    rerender(<TypeStatsBlock kind="Expense" />);
    expect(cardValues(container)).toEqual([3, 5, 7, 15, 0].map(money));
  });

  it('queries partial balances separately from their due status and reads decimal strings', () => {
    summary.mockClear().mockReturnValue({
      loading: false,
      data: { income: { completedAmount: '0', pendingAmount: '600.00', overdueAmount: '300', totalAmount: '1500.00' } },
    });
    const { container } = render(<TypeStatsBlock kind="Income" filterScope="payments" statusFilter="Partial" />);
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ partialOnly: true, status: undefined }));
    expect(cardValues(container)).toEqual([0, 600, 300, 1500, 900].map(money));
  });

  it('derives debt from known amounts only when no explicit balance is available', () => {
    summary.mockReturnValue({
      loading: false,
      data: { incomeStats: { completedAmount: 3, expected: 5, overdue: 7, totalAmount: 15 } },
    });
    const { container } = render(<TypeStatsBlock kind="Income" />);
    expect(cardValues(container)).toEqual([3, 5, 7, 15, 12].map(money));
  });

  it.each([null, {}, { expense: zero }, { income: { totalAmount: NaN } }, { income: { totalAmount: ' ' } }, { income: { totalAmount: '100 руб.' } }])(
    'marks unavailable income instead of displaying unconfirmed totals for %j',
    data => {
      summary.mockReturnValue({ loading: false, data });
      const { container } = render(<TypeStatsBlock kind="Income" rawPayments={[oldPayment('Income')]} />);
      expect(cardValues(container)).toEqual(Array(5).fill('—'));
      expect(screen.getByRole('status').textContent).toContain('Прочерком');
    },
  );

  it('hides rows from a previous month while loading and after failure', () => {
    summary.mockReturnValue({ loading: true, data: null });
    const props = { from: '2026-07-01', to: '2026-07-31', rawPayments: [oldPayment('Income')] };
    const { container, rerender } = render(<TypeStatsBlock kind="Income" {...props} />);
    expect(cardValues(container)).toEqual([]);
    expect(screen.getByRole('status').textContent).toContain('Загружаются');

    summary.mockReturnValue({ loading: false, data: null, error: 'Unavailable' });
    rerender(<TypeStatsBlock kind="Income" {...props} />);
    expect(cardValues(container)).toEqual(Array(5).fill('—'));
    expect(screen.getByRole('status').textContent).toContain('Не удалось загрузить');
  });
});
