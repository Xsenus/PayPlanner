import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CashReportSection } from './Reports';
import type { CashBookSummary } from '../../types';

const report: CashBookSummary = {
  from: '2026-05-01', to: '2026-05-03', accountName: 'Касса', currencyStatus: 'single', currency: 'USD',
  openingBalance: 100, income: 0, expense: 20, closingBalance: 80, incomingCount: 0, outgoingCount: 1,
  days: [{ date: '2026-05-02', openingBalance: 100, income: 0, expense: 20, closingBalance: 80, incomingCount: 0, outgoingCount: 1 }],
};

describe('cash report currency', () => {
  it('keeps explicit zero VAT distinct from missing rates, unconfirmed orders and an absent direction', () => {
    const vatSummary = {
      rates: [
        { rate: 0, incomeVat: 0, expenseVat: 0, incomingCount: 1, outgoingCount: 0 },
        { rate: 22, incomeVat: 22, expenseVat: 44, incomingCount: 1, outgoingCount: 1 },
      ],
      withoutRateCount: 1, unconfirmedCount: 2,
    };
    const book = { ...report, vatSummary, incomingCount: 5, outgoingCount: 1, income: 600, expense: 244, closingBalance: 456, days: [] };
    const { rerender } = render(<CashReportSection report={book} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    const vat = within(screen.getByRole('region', { name: 'НДС по ставкам' }));
    const zero = within(vat.getByRole('row', { name: /^0%/ }));
    expect(zero.getByText('0,00 USD')).toBeTruthy();
    expect(zero.getByText('—')).toBeTruthy();
    const standard = within(vat.getByRole('row', { name: /^22%/ }));
    expect(standard.getByText('22,00 USD')).toBeTruthy();
    expect(standard.getByText('44,00 USD')).toBeTruthy();
    expect(vat.getByText(/без указанной ставки — 1.*без подтверждения данных — 2/)).toBeTruthy();
    rerender(<CashReportSection report={{ ...book, currencyStatus: 'unknown' }} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    expect(screen.queryByRole('region', { name: 'НДС по ставкам' })).toBeNull();
  });

  it('shows only the order counts when no rate can be confirmed', () => {
    const vatSummary = { rates: [], withoutRateCount: 0, unconfirmedCount: 1 };
    render(<CashReportSection report={{ ...report, vatSummary }} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    const vat = within(screen.getByRole('region', { name: 'НДС по ставкам' }));
    expect(vat.queryByRole('table')).toBeNull();
    expect(vat.getByText(/без подтверждения данных — 1/)).toBeTruthy();
  });

  it('drops previously visible VAT on reload when the administrator disables it and keeps the book totals', () => {
    const vatSummary = {
      rates: [{ rate: 22, incomeVat: 0, expenseVat: 3.61, incomingCount: 0, outgoingCount: 1 }],
      withoutRateCount: 0, unconfirmedCount: 0,
    };
    const { rerender } = render(<CashReportSection report={{ ...report, vatSummary }} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    expect(screen.getByText('3,61 USD')).toBeTruthy();
    rerender(<CashReportSection report={{ ...report, vatSummary: null }} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    expect(screen.queryByRole('region', { name: 'НДС по ставкам' })).toBeNull();
    expect(screen.queryByText('3,61 USD')).toBeNull();
    expect(screen.getAllByText('80,00 USD').length).toBeGreaterThan(0);
  });

  it('shows the confirmed currency in metrics and daily balances', () => {
    const { container } = render(<CashReportSection report={report} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    expect(within(container).getAllByText('100,00 USD').length).toBeGreaterThan(0);
    expect(within(container).getAllByText('80,00 USD').length).toBeGreaterThan(0);
    expect(screen.queryByText('80,00 ₽')).toBeNull();
    expect(screen.queryByRole('region', { name: 'НДС по ставкам' })).toBeNull();
  });

  it('does not infer currency from an old response', () => {
    render(<CashReportSection report={{ ...report, currencyStatus: undefined, currency: undefined }} loading={false} error={null} onReload={vi.fn()} canExportPaymentReports />);
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    expect(screen.queryByText('80,00 ₽')).toBeNull();
  });
});
