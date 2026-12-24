import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { CashBookSummary } from '../../types';
import { CashBookVatSummary } from './CashBookVatSummary';

const tableName = 'НДС по ставкам за период (справочно)';
const book: CashBookSummary = {
  from: '2026-05-01', to: '2026-05-03', accountName: 'Учебная касса', currencyStatus: 'single', currency: 'USD',
  openingBalance: 100, income: 600, expense: 244, closingBalance: 456, incomingCount: 5, outgoingCount: 1, days: [],
  vatSummary: {
    rates: [
      { rate: 0, incomeVat: 0, expenseVat: 0, incomingCount: 1, outgoingCount: 0 },
      { rate: 22, incomeVat: 22, expenseVat: 44, incomingCount: 1, outgoingCount: 1 },
    ],
    withoutRateCount: 1, unconfirmedCount: 2,
  },
};

describe('CashBookVatSummary accessible table', () => {
  it('names the table from its existing heading without changing amounts or warnings', () => {
    render(<CashBookVatSummary book={book} />);
    const region = within(screen.getByRole('region', { name: 'НДС по ставкам' }));
    const heading = region.getByRole('heading', { name: tableName });
    const table = region.getByRole('table', { name: tableName });
    expect(table.getAttribute('aria-labelledby')).toBe(heading.id);
    const values = within(table);
    expect(values.getAllByRole('columnheader').map(header => header.textContent)).toEqual([
      'Ставка', 'ПКО', 'НДС с прихода', 'РКО', 'НДС с расхода',
    ]);
    const zero = within(values.getByRole('row', { name: /^0%/ }));
    expect(zero.getByText('0,00 USD')).toBeTruthy();
    expect(zero.getByText('—')).toBeTruthy();
    const standard = within(values.getByRole('row', { name: /^22%/ }));
    expect(standard.getByText('22,00 USD')).toBeTruthy();
    expect(standard.getByText('44,00 USD')).toBeTruthy();
    expect(region.getByText(/без указанной ставки — 1.*без подтверждения данных — 2/)).toBeTruthy();
  });

  it('keeps distinct heading references when two summaries are mounted', () => {
    render(<><CashBookVatSummary book={book} /><CashBookVatSummary book={book} /></>);
    const ids = screen.getAllByRole('region', { name: 'НДС по ставкам' }).map(element => {
      const region = within(element);
      const heading = region.getByRole('heading', { name: tableName });
      const table = region.getByRole('table', { name: tableName });
      expect(heading.id).not.toBe('');
      expect(table.getAttribute('aria-labelledby')).toBe(heading.id);
      return heading.id;
    });
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('preserves the existing visibility gates and warnings during rerender', () => {
    const { rerender } = render(<CashBookVatSummary book={book} />);
    for (const hidden of [
      { ...book, currencyStatus: 'mixed' as const },
      { ...book, currencyStatus: 'unknown' as const },
      { ...book, currency: null },
      { ...book, currency: '  ' },
      { ...book, vatSummary: null },
    ]) {
      rerender(<CashBookVatSummary book={hidden} />);
      expect(screen.queryByRole('region', { name: 'НДС по ставкам' })).toBeNull();
    }
    rerender(<CashBookVatSummary book={{ ...book, vatSummary: { rates: [], withoutRateCount: 1, unconfirmedCount: 2 } }} />);
    const region = within(screen.getByRole('region', { name: 'НДС по ставкам' }));
    expect(region.getByRole('heading', { name: tableName })).toBeTruthy();
    expect(region.queryByRole('table')).toBeNull();
    expect(region.getByText(/без указанной ставки — 1.*без подтверждения данных — 2/)).toBeTruthy();
    rerender(<CashBookVatSummary book={book} />);
    expect(screen.getByRole('table')).toBeTruthy();
  });
});
