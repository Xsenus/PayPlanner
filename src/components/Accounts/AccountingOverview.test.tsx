import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountingOverview, { type AccountingOverviewView } from './AccountingOverview';
import { apiService } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { Invoice, MoneyOperation, MoneyPeriodTurnover } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';
import { formatCurrencySmart } from '../../utils/formatters';

vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Europe/Moscow' }));
vi.mock('../../hooks/useDocumentStatusSettings', () => ({ useDocumentStatusSettings: () => null }));
vi.mock('../../utils/downloadBlob', () => ({ downloadBlob: vi.fn() }));
vi.mock('../../services/api', () => ({
  apiService: {
    getMoneyOperationsPaged: vi.fn(),
    getMoneyOperation: vi.fn(),
    getConfirmedMoneyTransferPair: vi.fn(),
    getMoneyOperationInvoiceAllocations: vi.fn(),
    getMoneyOperationDailyBalances: vi.fn(),
    getMoneyExpenseCategories: vi.fn(),
    getPlannedTaxPayments: vi.fn(),
    getMoneyOperationAccountSummaries: vi.fn(),
    getInvoicesSummary: vi.fn(),
    getAccountsRegistry: vi.fn(),
    getInvoices: vi.fn(),
    getInvoiceReceivables: vi.fn(),
    getPayablesDashboard: vi.fn(),
    getActsSummary: vi.fn(),
    getContractStatusSummary: vi.fn(),
    getOwnCompanyOptions: vi.fn(),
    getTaxRegisterBook: vi.fn(),
    downloadTaxRegisterExport: vi.fn(),
  },
}));

const props = {
  canViewMoney: false,
  canViewAccounts: false,
  canViewActs: false,
  canViewContracts: false,
  canViewTaxRegister: false,
  onNavigate: vi.fn(),
  onOpenContracts: vi.fn(),
  onOpenInvoice: vi.fn(),
};

function invoicePage(total: number, page: number, first: Invoice) {
  const pageSize = 5;
  const count = Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize));
  const items = Array.from({ length: count }, (_, index) => index === 0 ? first
    : { ...first, id: first.id + 1000 + index, number: `${first.number}-${index}` });
  return { total, page, pageSize, items };
}

function operationRows(total: number, page: number, first: MoneyOperation) {
  const count = Math.min(5, Math.max(0, total - (page - 1) * 5));
  return Array.from({ length: count }, (_, index) => index === 0 ? first
    : { ...first, id: first.id + 1000 + index, purpose: `Операция ${page}-${index}` });
}

describe('AccountingOverview', () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(apiService.getMoneyOperationAccountSummaries).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyExpenseCategories).mockResolvedValue([]);
    vi.mocked(apiService.getPlannedTaxPayments).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
    vi.mocked(apiService.getInvoiceReceivables).mockResolvedValue({
      totalOutstanding: 0, invoiceCount: 0, counterpartyCount: 0, debtors: [],
    });
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, paid: empty, pending: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
  });

  it('loads only authorized sections and opens the matching journal', async () => {
    vi.mocked(apiService.getContractStatusSummary).mockResolvedValue({
      total: 5, byStatus: [
        { status: 'Concluded', count: 3, fixedAmount: 3000.35, fixedAmountCount: 2 },
        { status: 'Terminated', count: 1, fixedAmount: 0, fixedAmountCount: 1 },
        { status: null, count: 1 },
      ],
      signedInPeriod: { count: 2, fixedAmount: 1200, fixedAmountCount: 1 },
      terminatedInPeriod: { count: 4 },
      byCounterpartyRole: [{ role: 'Supplier', signed: { count: 2 }, terminated: { count: 1 } },
        { signed: { count: 0 }, terminated: { count: 3 } }],
    });
    render(<AccountingOverview {...props} canViewContracts />);

    expect(await screen.findByText('5')).toBeTruthy();
    const signedStatus = screen.getByRole('button', { name: 'Подписан клиентом' });
    expect(signedStatus.closest('dt')?.nextElementSibling?.firstElementChild?.textContent).toBe('3');
    expect(screen.getByText('Статус не распознан')).toBeTruthy();
    expect(screen.getByText(/^3 000,35 ₽$/)).toBeTruthy();
    expect(screen.getByText('(2 из 3)')).toBeTruthy();
    expect(screen.getByText(/^0 ₽$/)).toBeTruthy();
    expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled();
    expect(apiService.getMoneyOperationDailyBalances).not.toHaveBeenCalled();
    expect(apiService.getMoneyExpenseCategories).not.toHaveBeenCalled();
    expect(apiService.getPlannedTaxPayments).not.toHaveBeenCalled();
    expect(apiService.getMoneyOperationAccountSummaries).not.toHaveBeenCalled();
    expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    expect(apiService.getInvoiceReceivables).not.toHaveBeenCalled();
    expect(apiService.getPayablesDashboard).not.toHaveBeenCalled();
    expect(apiService.getActsSummary).not.toHaveBeenCalled();
    expect(apiService.getOwnCompanyOptions).not.toHaveBeenCalled();
    expect(apiService.getTaxRegisterBook).not.toHaveBeenCalled();
    const [period] = vi.mocked(apiService.getContractStatusSummary).mock.calls[0];
    fireEvent.click(screen.getByRole('button', { name: 'Подписано за период' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...period, dateBasis: 'signed' });
    fireEvent.click(screen.getByRole('button', { name: 'Расторгнуто за период' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...period, dateBasis: 'terminated' });
    fireEvent.click(within(screen.getByRole('heading', { name: 'Договоры с поставщиками' }).closest('section')!).getByRole('button', { name: 'Подписано' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...period, dateBasis: 'signed', counterpartyRole: 'Supplier' });
    fireEvent.click(within(screen.getByRole('heading', { name: 'Роль не указана' }).closest('section')!).getByRole('button', { name: 'Расторгнуто' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...period, dateBasis: 'terminated', counterpartyRole: 'Unspecified' });
    fireEvent.click(screen.getByRole('button', { name: 'Подписан клиентом' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...period, status: 'Concluded' });
    fireEvent.click(screen.getByRole('button', { name: 'Открыть договоры' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith(period);
    fireEvent.click(screen.getByRole('button', { name: 'Договоры без указанной роли за всё время' }));
    expect(props.onOpenContracts).toHaveBeenLastCalledWith({ counterpartyRole: 'Unspecified' });
    expect(apiService.getContractStatusSummary).toHaveBeenCalledTimes(1);
  });

  it.each(['other period', 'duplicate role', 'wrong total', 'wrong amount', 'missing amount'] as const)(
    'retries the same period when the contract summary has %s', async issue => {
      const load = vi.mocked(apiService.getContractStatusSummary);
      const makeSummary = (period: { from: string; to: string }) => ({
        ...period,
        total: 3,
        byStatus: [{ status: 'Concluded' as const, count: 2, fixedAmount: 100.25, fixedAmountCount: 1 }, { count: 1 }],
        signedInPeriod: { count: 2, fixedAmount: 100.25, fixedAmountCount: 1 },
        terminatedInPeriod: { count: 0 },
        byCounterpartyRole: [
          { role: 'Client' as const, signed: { count: 1, fixedAmount: 100.25, fixedAmountCount: 1 }, terminated: { count: 0 } },
          { role: 'Supplier' as const, signed: { count: 0 }, terminated: { count: 0 } },
          { role: null, signed: { count: 1 }, terminated: { count: 0 } },
        ],
      });
      load.mockImplementationOnce(async (period) => {
        const summary = makeSummary(period);
        if (issue === 'other period') return { ...summary, from: '2025-01-01' };
        if (issue === 'duplicate role') return { ...summary, byCounterpartyRole: [summary.byCounterpartyRole[0],
          summary.byCounterpartyRole[1], { ...summary.byCounterpartyRole[2], role: 'Supplier' }] };
        if (issue === 'wrong total') return { ...summary, total: 4 };
        return { ...summary, signedInPeriod: { ...summary.signedInPeriod,
          fixedAmount: issue === 'missing amount' ? null : 100.26 } };
      }).mockImplementationOnce(async (period) => makeSummary(period));
      render(<AccountingOverview {...props} canViewContracts />);

      const panel = within(screen.getByRole('heading', { name: 'Договоры за период' }).closest('section')!);
      expect((await panel.findByRole('alert')).textContent).toContain('Не удалось подтвердить сводку договоров за выбранный период.');
      expect(panel.queryByRole('button', { name: 'Подписано за период' })).toBeNull();
      expect(panel.queryByRole('heading', { name: 'Договоры с клиентами' })).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку договоров' }));
      expect(await panel.findByRole('heading', { name: 'Договоры с клиентами' })).toBeTruthy();
      expect(panel.getByText('Статус не распознан')).toBeTruthy();
      expect(panel.queryByRole('alert')).toBeNull();
      expect(load).toHaveBeenCalledTimes(2);
      expect(load.mock.calls[1][0]).toEqual(load.mock.calls[0][0]);
      fireEvent.click(within(panel.getByRole('heading', { name: 'Роль не указана' }).closest('section')!)
        .getByRole('button', { name: 'Подписано' }));
      expect(props.onOpenContracts).toHaveBeenLastCalledWith({ ...load.mock.calls[0][0], dateBasis: 'signed', counterpartyRole: 'Unspecified' });
    });

  it('uses recorded plans for the tax payment dates and opens the selected operation', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
        currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const first = { id: 91, date: '2026-11-24T09:00:00Z', purpose: 'Налоговый платёж', amount: 25_000, currency: 'RUB' };
    const second = { id: 92, date: '2026-12-02T09:00:00Z', purpose: 'Взносы', amount: 3_000, currency: 'RUB', companyId: null };
    const byCurrency = [
      { currency: 'RUB', amount: 29_000, count: 3 },
      { currency: 'USD', amount: 750, count: 1 },
      { currency: null, amount: null, count: 2 },
    ];
    const firstPage = [first,
      { ...first, id: 93, amount: 1_000, purpose: 'Прочий налог' },
      { ...first, id: 94, amount: 750, currency: 'USD', purpose: 'Валютный платёж' },
      { ...first, id: 95, amount: 800, currency: null, purpose: 'Платёж без валюты' },
      { ...first, id: 96, amount: 900, currency: null, purpose: 'Ещё платёж без валюты' },
    ];
    vi.mocked(apiService.getPlannedTaxPayments)
      .mockResolvedValueOnce({ items: firstPage, total: 6, page: 1, pageSize: 5, byCurrency })
      .mockRejectedValueOnce(new Error('Планы временно недоступны'))
      .mockResolvedValueOnce({ items: [second], total: 6, page: 2, pageSize: 5, byCurrency });
    vi.mocked(apiService.getMoneyOperation).mockResolvedValue({
      ...second, source: 'Bank', direction: 'Expense', accountingType: 'Plan', isAdvancePayment: false,
      createdAt: '2026-11-14T11:00:00Z', categoryName: 'Старая категория', effectiveCategoryName: 'Налоги и сборы',
    });
    function OverviewWithPeriod() {
      const [view, setView] = useState<AccountingOverviewView>({
        selection: { from: '2026-10-01', to: '2026-10-31' }, annualMovements: false, expandedInvoices: {},
      });
      return <AccountingOverview {...props} canViewMoney view={view} onViewChange={setView} />;
    }
    render(<OverviewWithPeriod />);

    const panel = within(screen.getByRole('heading', { name: 'Плановые налоговые платежи' }).closest('section')!);
    expect(await panel.findByText('Плановая дата 24.11.2026')).toBeTruthy();
    expect(panel.getByText(formatCurrencySmart(first.amount).full, { normalizer: value => value })).toBeTruthy();
    const totalRub = formatCurrencySmart(29_000, { currency: 'RUB' }).full;
    const totalUsd = formatCurrencySmart(750, { currency: 'USD' }).full;
    expect(panel.getByRole('heading', { name: 'Итого за весь период' })).toBeTruthy();
    expect(panel.getByText(totalRub, { normalizer: value => value })).toBeTruthy();
    expect(panel.getByText(totalUsd, { normalizer: value => value })).toBeTruthy();
    expect(panel.getByText('Платежей без указанной валюты: 2')).toBeTruthy();
    const bounds = { from: '2026-11-15', to: '2026-12-15', pageSize: 5 };
    expect(apiService.getPlannedTaxPayments).toHaveBeenCalledExactlyOnceWith({ ...bounds, page: 1 }, { signal: expect.any(AbortSignal) });
    fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
    expect((await panel.findByRole('alert')).textContent).toContain('Планы временно недоступны');
    fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку налоговых платежей' }));
    expect(await panel.findByText('Плановая дата 02.12.2026')).toBeTruthy();
    expect(panel.getByText('Компания не указана')).toBeTruthy();
    expect(panel.getByText(totalRub, { normalizer: value => value })).toBeTruthy();
    expect(panel.getByText(totalUsd, { normalizer: value => value })).toBeTruthy();
    expect(apiService.getPlannedTaxPayments).toHaveBeenLastCalledWith({ ...bounds, page: 2 }, { signal: expect.any(AbortSignal) });
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();

    fireEvent.click(panel.getByRole('button', { name: 'Взносы' }));
    const detail = within(await screen.findByRole('dialog', { name: 'Денежная операция' }));
    expect(detail.getByRole('heading', { name: 'Денежная операция №92' })).toBeTruthy();
    expect(await detail.findByText('План', { exact: true })).toBeTruthy();
    expect(apiService.getMoneyOperation).toHaveBeenCalledExactlyOnceWith(92, expect.any(AbortSignal));
    expect(apiService.getTaxRegisterBook).not.toHaveBeenCalled();
  });

  it.each(['учёт', 'дата', 'категория', 'компания'])('keeps a changed tax payment out of its detail (%s)', async change => {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
        currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const row = { id: 91, date: '2026-11-24', companyId: 12, purpose: 'Налоговый платёж', amount: 6_000, currency: 'RUB' };
    vi.mocked(apiService.getPlannedTaxPayments)
      .mockResolvedValueOnce({ items: [row], total: 1, page: 1, pageSize: 5 })
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
    vi.mocked(apiService.getMoneyOperation).mockResolvedValue({
      ...row, source: 'Bank', direction: 'Expense', accountingType: change === 'учёт' ? 'Fact' : 'Plan',
      date: change === 'дата' ? '2026-11-25T09:00:00Z' : '2026-11-24T09:00:00Z',
      categoryName: 'Налоги и сборы', effectiveCategoryName: change === 'категория' ? 'Аренда' : 'Налоги и сборы',
      moneyAccount: {
        id: 6, companyId: change === 'компания' ? 13 : 12, name: 'Расчётный счёт', source: 'Bank',
        currency: 'RUB', isDefault: false, isActive: true, createdAt: '2026-11-14T11:00:00Z',
      },
      purpose: 'Текущее назначение', isAdvancePayment: false, createdAt: '2026-11-14T11:00:00Z',
    });
    render(<AccountingOverview {...props} canViewMoney />);

    const panel = within(screen.getByRole('heading', { name: 'Плановые налоговые платежи' }).closest('section')!);
    fireEvent.click(await panel.findByRole('button', { name: 'Налоговый платёж' }));
    const detail = within(await screen.findByRole('dialog', { name: 'Денежная операция' }));
    expect(await detail.findByRole('alert')).toHaveProperty('textContent',
      'Налоговый платёж изменился. Закройте карточку и нажмите «Обновить» в обзоре.');
    expect(detail.queryByText('Текущее назначение')).toBeNull();
    fireEvent.click(detail.getByRole('button', { name: 'К обзору' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await panel.findByText('На этот период налоговых платежей в плане нет.')).toBeTruthy();
  });

  it('filters planned tax rows and totals by company and rejects an unconfirmed selection', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
        currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const companies = [{ id: 12, name: 'Первая компания' }, { id: 13, name: 'Вторая компания' }];
    const first = { id: 91, companyId: 12, date: '2026-11-24', purpose: 'Налог первой компании', amount: 6_000, currency: 'RUB' };
    const second = { ...first, id: 92, companyId: 13, purpose: 'Налог второй компании', amount: 2_000 };
    const unknown = { ...first, id: 93, companyId: null, purpose: 'Налог без привязки' };
    const all = { items: [first, second, unknown, { ...unknown, id: 94, purpose: 'Прочий налог' },
      { ...unknown, id: 95, purpose: 'Взносы' }], companies, total: 6, page: 1, pageSize: 5,
      byCurrency: [{ currency: 'RUB', amount: 28_000, count: 6 }] };
    vi.mocked(apiService.getPlannedTaxPayments)
      .mockResolvedValueOnce(all)
      .mockResolvedValueOnce({ ...all, items: [second], page: 2 })
      .mockResolvedValueOnce(all)
      .mockResolvedValueOnce({ ...all, companyId: 13, items: [second], total: 1,
        byCurrency: [{ currency: 'RUB', amount: 2_000, count: 1 }] });
    render(<AccountingOverview {...props} canViewMoney />);

    const panel = within(screen.getByRole('heading', { name: 'Плановые налоговые платежи' }).closest('section')!);
    expect(await panel.findByText('Компания не указана')).toBeTruthy();
    expect(within(panel.getByRole('button', { name: 'Налог первой компании' }).closest('li')!)
      .getByText('Первая компания')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
    await waitFor(() => expect(panel.queryByRole('button', { name: 'Налог первой компании' })).toBeNull());
    fireEvent.change(panel.getByRole('combobox', { name: 'Компания по налоговым платежам' }), { target: { value: '13' } });

    expect((await panel.findByRole('alert')).textContent).toContain('Сервер не подтвердил выбор компании');
    expect(panel.queryByRole('button', { name: 'Налог первой компании' })).toBeNull();
    expect(panel.getByRole('option', { name: 'Первая компания' })).toBeTruthy();
    const selected = { from: '2026-11-15', to: '2026-12-15', page: 1, pageSize: 5, companyId: 13 };
    expect(apiService.getPlannedTaxPayments).toHaveBeenLastCalledWith(selected, { signal: expect.any(AbortSignal) });
    fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку налоговых платежей' }));

    expect(await panel.findByRole('button', { name: 'Налог второй компании' })).toBeTruthy();
    expect(panel.getByRole('combobox', { name: 'Компания по налоговым платежам' })).toHaveProperty('value', '13');
    expect(panel.queryByRole('button', { name: 'Налог без привязки' })).toBeNull();
    const totals = within(panel.getByRole('heading', { name: 'Итого за весь период' }).parentElement!);
    expect(totals.getByText(formatCurrencySmart(2_000).full, { normalizer: value => value })).toBeTruthy();
    expect(apiService.getOwnCompanyOptions).not.toHaveBeenCalled();
  });

  it.each(['from another period', 'incomplete page', 'incorrect total'] as const)(
    'retries plan data that cannot be confirmed (%s)', async issue => {
      vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
      vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
        items: [], total: 0, page: 1, pageSize: 5,
        summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
          currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
      });
      vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
      const payment = { id: 91, date: '2026-11-24', purpose: 'Налоговый платёж', amount: 6_000, currency: 'RUB' };
      const valid = { items: [payment], total: 1, page: 1, pageSize: 5,
        byCurrency: [{ currency: 'RUB', count: 1, amount: 6_000 }] };
      const invalid = issue === 'from another period' ? { ...valid, items: [{ ...payment, date: '2026-12-16' }] }
        : issue === 'incomplete page' ? { ...valid, items: [] }
          : { ...valid, byCurrency: [{ currency: 'RUB', count: 2, amount: 12_000 }] };
      vi.mocked(apiService.getPlannedTaxPayments).mockResolvedValueOnce(invalid).mockResolvedValueOnce(valid);
      render(<AccountingOverview {...props} canViewMoney />);

      const panel = within(screen.getByRole('heading', { name: 'Плановые налоговые платежи' }).closest('section')!);
      await panel.findByRole('alert');
      expect(panel.queryByRole('heading', { name: 'Итого за весь период' })).toBeNull();
      expect(panel.queryByRole('button', { name: 'Налоговый платёж' })).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку налоговых платежей' }));
      expect(await panel.findByRole('button', { name: 'Налоговый платёж' })).toBeTruthy();
      expect(panel.getByRole('heading', { name: 'Итого за весь период' })).toBeTruthy();
      expect(panel.queryByRole('alert')).toBeNull();
      expect(apiService.getMoneyOperation).not.toHaveBeenCalled();
    });

  it('retries each financial panel separately with its original reporting period', async () => {
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
        currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    const chart = vi.mocked(apiService.getMoneyOperationDailyBalances);
    const expense = vi.mocked(apiService.getMoneyExpenseCategories);
    const balances = vi.mocked(apiService.getMoneyOperationAccountSummaries);
    chart.mockRejectedValueOnce(new Error('График временно недоступен')).mockResolvedValue([]);
    expense.mockRejectedValueOnce(new Error('Расходы временно недоступны'));
    balances.mockRejectedValueOnce(new Error('Остатки временно недоступны'));
    render(<AccountingOverview {...props} canViewMoney view={{
      selection: { from: '2026-11-02', to: '2026-11-06' }, annualMovements: true, expandedInvoices: {},
    }} />);

    const chartPanel = within(screen.getByRole('heading', { name: 'Динамика операций' }).closest('section')!);
    const expensePanel = within(screen.getByRole('heading', { name: 'Структура расходов' }).closest('section')!);
    const balancesPanel = within(screen.getByRole('heading', { name: 'Остатки по источникам' }).closest('section')!);
    expect((await chartPanel.findByRole('alert')).textContent).toContain('График временно недоступен');
    expect((await expensePanel.findByRole('alert')).textContent).toContain('Расходы временно недоступны');
    expect((await balancesPanel.findByRole('alert')).textContent).toContain('Остатки временно недоступны');

    fireEvent.click(chartPanel.getByRole('button', { name: 'Повторить загрузку графика' }));
    await chartPanel.findByText('Нет операций для графика за выбранный период.');
    expect(chart).toHaveBeenCalledTimes(2);
    expect(chart).toHaveBeenLastCalledWith({ from: '2025-12-01', to: '2026-11-15', includeOpeningAccounts: true },
      { signal: expect.any(AbortSignal) });
    expect(chartPanel.getByLabelText('Период графика')).toHaveProperty('value', 'annual');
    expect(expense).toHaveBeenCalledOnce();
    expect(balances).toHaveBeenCalledOnce();

    fireEvent.click(expensePanel.getByRole('button', { name: 'Повторить загрузку расходов' }));
    expect(await expensePanel.findByText('Нет расходов с указанной валютой за выбранный период.')).toBeTruthy();
    expect(expense).toHaveBeenCalledTimes(2);
    expect(expense).toHaveBeenLastCalledWith({ from: '2026-11-02', to: '2026-11-06' }, { signal: expect.any(AbortSignal) });
    expect(balances).toHaveBeenCalledOnce();

    fireEvent.click(balancesPanel.getByRole('button', { name: 'Повторить загрузку остатков' }));
    expect(await balancesPanel.findByText('Нет остатков с подтверждённой валютой.')).toBeTruthy();
    expect(balances).toHaveBeenCalledTimes(2);
    expect(balances).toHaveBeenLastCalledWith({ from: '2026-11-02', to: '2026-11-06' }, { signal: expect.any(AbortSignal) });
    expect(chart).toHaveBeenCalledTimes(2);
    expect(expense).toHaveBeenCalledTimes(2);
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();
  });

  it.each(['available', 'removed', 'already focused'] as const)('restores the balance context on return (%s)', async scenario => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currency: 'RUB',
        currencyStatus: 'single', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const first = {
      accountName: 'Банк-партнёр', source: 'Bank', currencyStatus: 'single', currency: 'RUB',
      moneyAccountId: 11, companyId: 1, companyName: 'Первая компания', startBalance: 100, income: 200,
      expense: 0, endBalance: 300, incomeCount: 1, expenseCount: 0,
    } as const;
    const second = {
      ...first, moneyAccountId: 22, companyId: 2, companyName: 'Вторая компания', startBalance: 400, endBalance: 600,
    };
    const summary = vi.mocked(apiService.getMoneyOperationAccountSummaries);
    summary.mockResolvedValue([first, second]);
    const open = vi.fn();
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>({
        selection: { from: '2026-11-03', to: '2026-11-09' }, annualMovements: false, expandedInvoices: {},
      });
      const [inJournal, setInJournal] = useState(false);
      return inJournal ? <button type="button" onClick={() => setInJournal(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewMoney view={view} onViewChange={setView}
          onOpenMoneyJournal={(...args) => { open(...args); setInJournal(true); }} />;
    }
    render(<OverviewRoute />);
    const panel = () => within(screen.getByRole('heading', { name: 'Остатки по источникам' }).closest('section')!);
    const select = await panel().findByRole('combobox', { name: 'Компания по остаткам' });
    fireEvent.change(select, { target: { value: '2' } });
    expect(summary).toHaveBeenCalledOnce();
    expect(within(panel().getByRole('list', { name: 'Итого на начало по валютам' })).getByRole('listitem').textContent)
      .toBe(formatCurrencySmart(400).full);
    expect(within(panel().getByRole('list', { name: 'Итого по валютам' })).getByRole('listitem').textContent)
      .toBe(formatCurrencySmart(600).full);
    expect(panel().queryByRole('button', { name: 'Банк' })).toBeNull();

    fireEvent.click(panel().getByText('Счета · Банк (1)'));
    expect(panel().queryByText('Первая компания', { selector: 'p' })).toBeNull();
    expect(panel().getByText('Вторая компания', { selector: 'p' })).toBeTruthy();
    fireEvent.click(panel().getByRole('button', { name: 'Банк-партнёр' }));
    expect(open).toHaveBeenCalledExactlyOnceWith('moneyBank', { from: '2026-11-03', to: '2026-11-09', moneyAccountId: 22 });

    let finishReturn!: (rows: Array<typeof first | typeof second>) => void;
    summary.mockImplementationOnce(() => new Promise(resolve => { finishReturn = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    const periodStart = screen.getByLabelText('Начало периода');
    if (scenario === 'already focused') periodStart.focus();
    await waitFor(() => expect(finishReturn).toBeTypeOf('function'));
    await act(async () => finishReturn(scenario === 'removed' ? [first] : [first, second]));

    expect(await panel().findByRole('combobox', { name: 'Компания по остаткам' })).toHaveProperty('value', '2');
    expect(periodStart).toHaveProperty('value', '2026-11-03');
    expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', '2026-11-09');
    if (scenario === 'removed') {
      expect(panel().getByText('Нет остатков с подтверждённой валютой.')).toBeTruthy();
      expect(panel().queryByRole('list', { name: 'Итого по валютам' })).toBeNull();
      expect(document.activeElement).toBe(panel().getByRole('heading', { name: 'Остатки по источникам' }));
      fireEvent.change(panel().getByRole('combobox', { name: 'Компания по остаткам' }), { target: { value: '' } });
      expect(within(panel().getByRole('list', { name: 'Итого по валютам' })).getByRole('listitem').textContent)
        .toBe(formatCurrencySmart(300).full);
      return;
    }

    expect(panel().getByText('Счета · Банк (1)').closest('details')).toHaveProperty('open', true);
    const account = panel().getByRole('button', { name: 'Банк-партнёр' });
    expect(document.activeElement).toBe(scenario === 'already focused' ? periodStart : account);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('shows confirmed balances by source and currency even when the journal totals are mixed', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 4, page: 1, pageSize: 5,
      summary: { startBalance: null, endBalance: null, income: null, expense: null, currencyStatus: 'mixed', incomeCount: 4, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const account = {
      accountName: 'Расчётный счёт', source: 'Bank', currencyStatus: 'single', currency: 'RUB',
      moneyAccountId: 10, companyId: 1, startBalance: 0, income: 200, expense: 0, endBalance: 200, incomeCount: 1, expenseCount: 0,
    } as const;
    vi.mocked(apiService.getMoneyOperationAccountSummaries).mockResolvedValue([
      account,
      { ...account, moneyAccountId: 11, startBalance: -50, endBalance: 100 },
      { ...account, moneyAccountId: 12, currency: 'USD', startBalance: null, endBalance: 45 },
      { ...account, source: 'Cash', moneyAccountId: 13, endBalance: -40.75 },
      { ...account, source: 'Card', moneyAccountId: 14, currency: 'USD', endBalance: -5 },
      { ...account, source: 'EMoney', moneyAccountId: 15, endBalance: 0 },
      { ...account, moneyAccountId: null, currencyStatus: 'unattributed', endBalance: 999 },
      { ...account, companyId: null, endBalance: 888 },
      { ...account, moneyAccountId: 17, currency: null, currencyStatus: 'unknown', endBalance: 777 },
    ]);
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const bank = await screen.findByRole('button', { name: 'Банк' });
    const row = within(screen.getByRole('list', { name: 'Остатки по валютам · Банк' }));
    expect(row.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      formatCurrencySmart(300, { currency: 'RUB' }).full,
      formatCurrencySmart(45, { currency: 'USD' }).full,
    ]);
    const balances = within(screen.getByRole('heading', { name: 'Остатки по источникам' }).closest('section')!);
    expect(balances.getByText('13.11.2026', { selector: 'time' }).getAttribute('datetime')).toBe('2026-11-13');
    expect(balances.getByText('01.11.2026', { selector: 'time' }).getAttribute('datetime')).toBe('2026-11-01');
    expect(balances.getByRole('button', { name: 'Электронные деньги' })).toBeTruthy();
    const opening = within(balances.getByRole('list', { name: 'Итого на начало по валютам' }));
    expect(opening.getByText('USD · нет подтверждённой суммы')).toBeTruthy();
    const total = within(balances.getByRole('list', { name: 'Итого по валютам' }));
    expect(total.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      formatCurrencySmart(259.25, { currency: 'RUB' }).full,
      formatCurrencySmart(40, { currency: 'USD' }).full,
    ]);
    expect(balances.queryByText(/999|888|777/)).toBeNull();
    expect(screen.getByText(/Строки без подтверждённой валюты/)).toBeTruthy();
    expect(apiService.getMoneyOperationAccountSummaries).toHaveBeenCalledWith(
      { from: '2026-11-01', to: '2026-11-13' }, { signal: expect.any(AbortSignal) });
    fireEvent.click(bank);
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyBank', { from: '2026-11-01', to: '2026-11-13' });
    const accounts = balances.getByText('Счета · Банк (3)').closest('details')!;
    expect(accounts.open).toBe(false);
    fireEvent.click(within(accounts).getByText('Счета · Банк (3)'));
    const accountLink = within(accounts).getByRole('button', { name: 'Расчётный счёт · №11' });
    const ownBalances = within(accountLink.closest('li')!);
    expect(ownBalances.getByText('На начало').nextElementSibling?.textContent).toBe(formatCurrencySmart(-50).full);
    expect(ownBalances.getByText('На конец').nextElementSibling?.textContent).toBe(formatCurrencySmart(100).full);
    const usdAccount = within(within(accounts).getByRole('button', { name: 'Расчётный счёт · №12' }).closest('li')!);
    expect(usdAccount.getByText('На начало').nextElementSibling?.textContent).toBe('—');
    expect(usdAccount.getByText('На конец').nextElementSibling?.textContent).toBe(formatCurrencySmart(45, { currency: 'USD' }).full);
    fireEvent.click(accountLink);
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyBank', {
      from: '2026-11-01', to: '2026-11-13', moneyAccountId: 11,
    });

    vi.mocked(apiService.getMoneyOperationAccountSummaries).mockResolvedValueOnce([
      { ...account, currencyStatus: 'unknown', currency: null, endBalance: null },
    ]);
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-11-12' } });
    expect(balances.queryByRole('list', { name: 'Итого по валютам' })).toBeNull();
    expect(await balances.findByText('Нет остатков с подтверждённой валютой.')).toBeTruthy();
    expect(balances.getByText('12.11.2026', { selector: 'time' })).toBeTruthy();
  });

  it('keeps unrelated panels usable when one request fails and never displays mixed-currency totals', async () => {
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: null, income: 500, expense: 70, endBalance: 430,
        currency: 'RUB', currencyStatus: 'mixed', incomeCount: 1, expenseCount: 1, bySource: [],
      },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockRejectedValue(new Error('График недоступен'));
    render(<AccountingOverview {...props} canViewMoney />);

    expect(await screen.findByText(/Общие суммы недоступны/)).toBeTruthy();
    const balances = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    expect(balances.getAllByRole('definition').map(value => value.textContent)).toEqual(Array(5).fill('—'));
    expect(screen.queryByRole('button', { name: 'Открыть поступления за период' })).toBeNull();
    expect(await screen.findByText('График недоступен')).toHaveProperty('role', 'alert');
    expect(screen.getByRole('button', { name: 'Открыть журнал операций' })).toBeTruthy();
  });

  it.each([undefined, null])('uses both gross totals when one external total is unavailable (%s)', async missing => {
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: 10, endBalance: 85, income: 200, expense: 125, externalIncome: 100, externalExpense: missing,
        currency: 'RUB', currencyStatus: 'single', incomeCount: 1, expenseCount: 1, bySource: [],
      },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);

    const panel = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    expect(await panel.findByText(/могут учитываться внутренние переводы/)).toBeTruthy();
    for (const [label, amount] of [
      ['Поступления', 200], ['Расходы', 125], ['Разница поступлений и расходов', 75],
      ['Остаток на начало периода', 10], ['Остаток на конец периода', 85],
    ] as const) {
      expect(panel.getByText(label).nextElementSibling?.textContent).toBe(formatCurrencySmart(amount).full);
    }
    expect(panel.queryByRole('button', { name: /Открыть (поступления|расходы) за период/ })).toBeNull();
  });

  it('compares external cash turnover over equally long calendar periods on demand', async () => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => ({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: 0, endBalance: 200, income: 1_000, expense: 800,
        externalIncome: from === '2026-02-25' ? 200 : 250, externalExpense: from === '2026-02-25' ? 0 : 50,
        currency: 'RUB', currencyStatus: 'single', incomeCount: 1, expenseCount: 1, bySource: [],
      },
    }));
    render(<AccountingOverview {...props} canViewMoney />);
    const panel = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    await panel.findByText('Поступления');
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledTimes(1);
    fireEvent.click(panel.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    await panel.findByText('Изменение поступлений');
    expect(apiService.getMoneyOperationsPaged).toHaveBeenLastCalledWith({
      from: '2026-02-25', to: '2026-02-28', accountingType: 'Fact', pageSize: 5, includePeriodTurnover: true,
    }, { signal: expect.any(AbortSignal) });
    expect(panel.getByText('Изменение поступлений').nextElementSibling?.textContent).toContain('(+25');
    expect(panel.getByText('Изменение расходов').nextElementSibling?.textContent).toBe(`+${formatCurrencySmart(50).full}`);
    fireEvent.click(panel.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    expect(panel.queryByText('Изменение поступлений')).toBeNull();
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledTimes(2);
  });

  it.each(['previous', 'current', 'both'] as const)('compares periods with confirmed absence of turnover (%s)', async empty => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => {
      const previous = from === '2026-02-25';
      const noOperations = empty === 'both' || (previous ? empty === 'previous' : empty === 'current');
      return {
        items: [], total: noOperations ? 0 : 2, page: 1, pageSize: 5,
        summary: {
          startBalance: 0, endBalance: noOperations ? 0 : 100, income: noOperations ? 0 : 250, expense: noOperations ? 0 : 150,
          externalIncome: noOperations ? 0 : 250, externalExpense: noOperations ? 0 : 150,
          currency: noOperations ? null : 'EUR', currencyStatus: noOperations ? 'empty' : 'single',
          incomeCount: noOperations ? 0 : 1, expenseCount: noOperations ? 0 : 1, bySource: [],
        },
      };
    });
    render(<AccountingOverview {...props} canViewMoney />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    if (empty === 'both') {
      expect(await screen.findByText('В обоих периодах нет фактических поступлений и расходов.')).toBeTruthy();
      expect(screen.queryByText('Изменение поступлений')).toBeNull();
      return;
    }
    const value = (await screen.findByText('Изменение поступлений')).nextElementSibling?.textContent;
    expect(value).toContain(formatCurrencySmart(empty === 'current' ? -250 : 250, { currency: 'EUR' }).full);
    if (empty === 'current') expect(value).toContain('-100');
    else expect(value).not.toContain('%');
  });

  it('shows and compares period turnover when older balances include other currencies', async () => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => ({
      items: [], total: 1, page: 1, pageSize: 5,
      summary: {
        startBalance: null, endBalance: null, income: null, expense: null, externalIncome: null, externalExpense: null,
        currency: null, currencyStatus: 'mixed', incomeCount: 1, expenseCount: 0, bySource: [],
        periodTurnover: { currencyStatus: 'single', currency: 'EUR', income: from === '2026-02-25' ? 150 : 300, expense: 0 },
      },
    }));
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const panel = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    const turnover = await panel.findByRole('button', { name: 'Открыть поступления за период' });
    expect(turnover.textContent).toBe(formatCurrencySmart(300, { currency: 'EUR' }).full);
    expect(panel.getByText('Остаток на начало периода').nextElementSibling?.textContent).toBe('—');
    expect(panel.getByText('Остаток на конец периода').nextElementSibling?.textContent).toBe('—');
    expect(panel.getByText(/Общий остаток недоступен/)).toBeTruthy();
    fireEvent.click(turnover);
    expect(onOpenMoneyJournal).toHaveBeenCalledWith('moneyTotal', {
      from: '2026-03-01', to: '2026-03-04', turnoverCurrency: 'EUR', direction: 'Income',
    });
    fireEvent.click(panel.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    expect((await panel.findByText('Изменение поступлений')).nextElementSibling?.textContent).toContain('(+100');
  });

  it('displays and compares mixed turnover in separate currencies', async () => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => ({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: null, endBalance: null, income: null, expense: null, currencyStatus: 'mixed',
        incomeCount: 2, expenseCount: 1, bySource: [],
        periodTurnover: { currencyStatus: 'mixed', currency: null, income: null, expense: null,
          hasUnknownCurrency: from !== '2026-02-25',
          byCurrency: from === '2026-02-25'
            ? [{ currency: 'EUR', income: 100, expense: 20 }, { currency: 'USD', income: 40, expense: 0 }]
            : [{ currency: 'EUR', income: 150, expense: 30 }, { currency: 'RUB', income: 500, expense: 0 }],
        },
      },
    }));
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const turnover = await screen.findByRole('table', { name: 'Обороты за период по валютам' });
    expect(within(turnover).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['EUR', 'RUB']);
    fireEvent.click(within(turnover).getByRole('button', { name: 'Открыть расходы за период в EUR' }));
    expect(onOpenMoneyJournal).toHaveBeenCalledWith('moneyTotal', {
      from: '2026-03-01', to: '2026-03-04', turnoverCurrency: 'EUR', direction: 'Expense',
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    const comparison = await screen.findByRole('table', { name: 'Изменение оборотов по валютам' });
    const cells = (currency: string) => within(within(comparison).getByRole('rowheader', { name: currency }).closest('tr')!).getAllByRole('cell');
    expect(cells('EUR')[0].textContent).toContain('(+50');
    expect(cells('RUB')[0].textContent).toBe(`+${formatCurrencySmart(500).full}`);
    expect(cells('USD')[0].textContent).toContain('-100');
    expect(screen.getByText(/Сравнение охватывает только операции с указанной валютой/)).toBeTruthy();
  });

  it.each([
    { currencyStatus: 'mixed', currency: null, income: null, expense: null,
      byCurrency: [{ currency: 'EUR', income: 300, expense: 50 }, { currency: 'EUR', income: 400, expense: 0 }] },
    { currencyStatus: 'single', currency: 'EUR', income: 300, expense: 50,
      byCurrency: [{ currency: 'USD', income: 300, expense: 50 }] },
    { currencyStatus: 'empty', currency: null, income: 100, expense: 0 },
  ] satisfies MoneyPeriodTurnover[])('keeps balances usable while unconfirmed turnover awaits retry (%j)', async periodTurnover => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const page = {
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 100, endBalance: 350, income: 300, expense: 50, currency: 'EUR',
        currencyStatus: 'single' as const, incomeCount: 1, expenseCount: 1, bySource: [], periodTurnover },
    };
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValueOnce(page).mockResolvedValueOnce({
      ...page, summary: { ...page.summary, periodTurnover: { currencyStatus: 'single', currency: 'EUR', income: 300, expense: 50 } },
    });
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const panel = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    expect(await panel.findByText('Не удалось подтвердить обороты за выбранный период.')).toBeTruthy();
    expect(panel.getByText('Остаток на конец периода').nextElementSibling?.textContent).toBe(formatCurrencySmart(350, { currency: 'EUR' }).full);
    expect(panel.queryByRole('button', { name: /Открыть (поступления|расходы)/ })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку оборотов' }));
    fireEvent.click(await panel.findByRole('button', { name: 'Открыть поступления за период' }));
    expect(onOpenMoneyJournal).toHaveBeenCalledExactlyOnceWith('moneyTotal', {
      from: '2026-03-01', to: '2026-03-04', turnoverCurrency: 'EUR', direction: 'Income',
    });
  });

  it('retries an unconfirmed previous turnover independently of the current reporting period', async () => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    let previousReads = 0;
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => {
      const previous = from === '2026-02-25';
      return {
        items: [], total: 0, page: 1, pageSize: 5,
        summary: {
          startBalance: 0, endBalance: 100, income: 100, expense: 0, currency: 'EUR', currencyStatus: 'single',
          incomeCount: 1, expenseCount: 0, bySource: [],
          periodTurnover: { currencyStatus: 'single', currency: 'EUR', income: previous ? 50 : 100, expense: 0,
            ...(previous && ++previousReads === 1 && { byCurrency: [{ currency: 'EUR', income: 75, expense: 0 }] }) },
        },
      };
    });
    render(<AccountingOverview {...props} canViewMoney />);
    const panel = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    fireEvent.click(panel.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    expect(await panel.findByText('Не удалось подтвердить обороты за предыдущий период.')).toBeTruthy();
    expect(panel.queryByText('Изменение поступлений')).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Повторить сравнение оборотов' }));
    expect((await panel.findByText('Изменение поступлений')).nextElementSibling?.textContent).toContain('(+100');
    expect(vi.mocked(apiService.getMoneyOperationsPaged).mock.calls.map(([filters]) => filters?.from)).toEqual([
      '2026-03-01', '2026-02-25', '2026-02-25',
    ]);
  });

  it.each(['EUR', 'mixed', 'missingExternal', 'invalidEmpty'] as const)('does not compare incompatible turnover (%s)', async scenario => {
    vi.setSystemTime(new Date('2026-03-04T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async ({ from } = {}) => ({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: 0, endBalance: 100, income: 200, expense: 100,
        externalIncome: from === '2026-02-25' && scenario === 'missingExternal' ? undefined : 200, externalExpense: 100,
        currency: from === '2026-02-25' && scenario === 'EUR' ? 'EUR' : 'RUB',
        currencyStatus: from === '2026-02-25' && scenario === 'mixed' ? 'mixed'
          : from === '2026-02-25' && scenario === 'invalidEmpty' ? 'empty' : 'single',
        incomeCount: 1, expenseCount: 1, bySource: [],
      },
    }));
    render(<AccountingOverview {...props} canViewMoney />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Сравнить с предыдущим периодом' }));
    expect(await screen.findByText(scenario === 'missingExternal'
      ? /известны обороты без внутренних переводов за оба периода/ : /нужны обороты в одной валюте/)).toBeTruthy();
    expect(screen.queryByText('Изменение поступлений')).toBeNull();
  });

  it('shows 12 calendar months independently of the overview period and keeps currencies separate', async () => {
    vi.setSystemTime(new Date('2026-01-15T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: {
        startBalance: 0, endBalance: 320, income: 1_025, expense: 705, externalIncome: 325, externalExpense: 5,
        currency: 'RUB', currencyStatus: 'single', incomeCount: 2, expenseCount: 2, bySource: [],
      },
    });
    const row = {
      date: '2025-02-01', currency: 'RUB', accountName: 'Расчётный счёт', source: 'Bank',
      openingBalance: 0, closingBalance: 300, income: 300, expense: 0, incomeCount: 1, expenseCount: 0, isBalanced: true,
    } as const;
    vi.mocked(apiService.getMoneyOperationDailyBalances)
      .mockResolvedValueOnce([
        { ...row, date: '2026-01-07', externalIncome: 300, externalExpense: 0 },
        { ...row, date: '2026-01-08', externalIncome: 0, externalExpense: 0 },
      ])
      .mockResolvedValueOnce([
        { ...row, balanceKey: 'bank-1', includesOpeningAccounts: true, openingBalance: 100, closingBalance: 400, externalIncome: 300, externalExpense: 0 },
        { ...row, balanceKey: 'bank-2', includesOpeningAccounts: true, openingBalance: 45, closingBalance: 45, income: 0, expense: 0, externalIncome: 0, externalExpense: 0 },
        { ...row, balanceKey: 'bank-1', includesOpeningAccounts: true, openingBalance: 400, closingBalance: 410, date: '2025-02-28', income: 725, expense: 715, externalIncome: 25, externalExpense: 15 },
        { ...row, balanceKey: 'bank-1', includesOpeningAccounts: true, openingBalance: 410, closingBalance: 390, date: '2025-04-08', income: 0, expense: 20, externalIncome: 0, externalExpense: 20 },
        { ...row, currency: 'USD', income: 12, expense: 2 },
        { ...row, currency: null, income: 999 },
      ])
      .mockResolvedValueOnce([
        { ...row, date: '2026-01-07', income: 650, expense: 120, externalIncome: 300, externalExpense: 0 },
        { ...row, date: '2026-01-07', income: 20, expense: 5 },
        { ...row, date: '2026-01-08', income: 320, expense: 300, externalIncome: 20, externalExpense: 0 },
      ]);
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const turnover = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    expect((await turnover.findByText('Поступления')).nextElementSibling?.textContent).toBe(formatCurrencySmart(325).full);
    expect(turnover.getByText('Расходы').nextElementSibling?.textContent).toBe(formatCurrencySmart(5).full);
    expect(turnover.getByText('Остаток на конец периода').nextElementSibling?.textContent).toBe(formatCurrencySmart(320).full);
    fireEvent.click(turnover.getByRole('button', { name: 'Открыть поступления за период' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2026-01-01', to: '2026-01-15', turnoverCurrency: 'RUB', direction: 'Income',
    });
    fireEvent.click(turnover.getByRole('button', { name: 'Открыть расходы за период' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2026-01-01', to: '2026-01-15', turnoverCurrency: 'RUB', direction: 'Expense',
    });

    const panel = within(screen.getByRole('heading', { name: 'Динамика операций' }).closest('section')!);
    const period = panel.getByLabelText('Период графика');
    fireEvent.click(await panel.findByText('Суммы по дням'));
    expect(panel.getByRole('rowheader', { name: '07.01.2026' })).toBeTruthy();
    expect(panel.queryByRole('columnheader', { name: 'Остаток' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: '07.01.2026' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', { from: '2026-01-07', to: '2026-01-07', turnoverCurrency: 'RUB' });
    fireEvent.click(panel.getByRole('button', { name: /^Поступления за 07.01.2026/ }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2026-01-07', to: '2026-01-07', turnoverCurrency: 'RUB', direction: 'Income',
    });
    expect(panel.queryByRole('button', { name: /^Расходы за 07.01.2026/ })).toBeNull();
    expect(panel.queryByRole('button', { name: /^Поступления за 08.01.2026/ })).toBeNull();
    fireEvent.change(period, { target: { value: 'annual' } });
    fireEvent.click(await panel.findByText('Суммы по месяцам'));
    expect(apiService.getMoneyOperationDailyBalances).toHaveBeenNthCalledWith(
      2, { from: '2025-02-01', to: '2026-01-15', includeOpeningAccounts: true }, { signal: expect.any(AbortSignal) });
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();
    expect(panel.getAllByRole('rowheader')).toHaveLength(12);
    const february = () => within(panel.getByRole('rowheader', { name: '02.2025' }).closest('tr')!);
    expect(february().getAllByRole('cell').map(cell => cell.textContent)).toEqual(
      [325, 15, 310, 455].map(value => formatCurrencySmart(value, { currency: 'RUB' }).full));
    const periodBalance = (name: string) => within(panel.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').at(-1)?.textContent;
    expect(periodBalance('03.2025')).toBe(formatCurrencySmart(455).full);
    expect(periodBalance('04.2025')).toBe(formatCurrencySmart(435).full);
    expect(periodBalance('01.2026')).toBe(formatCurrencySmart(435).full);
    expect(panel.getByRole('rowheader', { name: '01.2026' })).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: '02.2025' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', { from: '2025-02-01', to: '2025-02-28', turnoverCurrency: 'RUB' });
    fireEvent.click(february().getByRole('button', { name: /^Расходы за 02.2025/ }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2025-02-01', to: '2025-02-28', turnoverCurrency: 'RUB', direction: 'Expense',
    });
    fireEvent.click(panel.getByRole('button', { name: '01.2026' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', { from: '2026-01-01', to: '2026-01-15', turnoverCurrency: 'RUB' });
    expect(panel.getByText(/без указанной валюты в график не входят/)).toBeTruthy();
    fireEvent.change(panel.getByLabelText('Валюта'), { target: { value: 'USD' } });
    expect(panel.getByText(/могут учитываться внутренние переводы/)).toBeTruthy();
    expect(panel.queryByRole('columnheader', { name: 'Остаток' })).toBeNull();
    expect(february().getAllByRole('cell').map(cell => cell.textContent)).toEqual(
      [12, 2, 10].map(value => formatCurrencySmart(value, { currency: 'USD' }).full));
    expect(february().queryByRole('button', { name: /^Расходы за/ })).toBeNull();
    expect(panel.queryByRole('button', { name: '02.2025' })).toBeNull();

    fireEvent.change(period, { target: { value: 'selected' } });
    fireEvent.click(await panel.findByText('Суммы по дням'));
    const dayAmounts = (name: string) => within(panel.getByRole('rowheader', { name }).closest('tr')!)
      .getAllByRole('cell').map(cell => cell.textContent);
    expect(dayAmounts('07.01.2026')).toEqual([670, 125, 545].map(value => formatCurrencySmart(value).full));
    expect(dayAmounts('08.01.2026')).toEqual([320, 300, 20].map(value => formatCurrencySmart(value).full));
    expect(panel.queryByRole('button', { name: '08.01.2026' })).toBeNull();
    expect(panel.queryByRole('button', { name: /^Поступления за/ })).toBeNull();
    expect(apiService.getMoneyOperationDailyBalances).toHaveBeenNthCalledWith(
      3, { from: '2026-01-01', to: '2026-01-15', includeOpeningAccounts: true }, { signal: expect.any(AbortSignal) });
  });

  it('shows zero turnover and carries the closing balance across days without movements', async () => {
    vi.setSystemTime(new Date('2026-01-05T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 100, endBalance: 130, income: 50, expense: 20, incomeCount: 1, expenseCount: 1,
        currency: 'RUB', currencyStatus: 'single', bySource: [] },
    });
    const row = {
      currency: 'RUB', source: 'Bank', accountName: 'Расчётный счёт', balanceKey: 'bank-1',
      includesOpeningAccounts: true, openingBalance: 100, closingBalance: 150, income: 50, expense: 0,
      externalIncome: 50, externalExpense: 0, incomeCount: 1, expenseCount: 0, isBalanced: true,
    } as const;
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([
      { ...row, date: '2026-01-02' },
      { ...row, date: '2026-01-04', openingBalance: 150, closingBalance: 130, income: 0, expense: 20,
        externalIncome: 0, externalExpense: 20, incomeCount: 0, expenseCount: 1 },
    ]);
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const panel = within(screen.getByRole('heading', { name: 'Динамика операций' }).closest('section')!);
    fireEvent.click(await panel.findByText('Суммы по дням'));

    const amounts = (date: string) => within(panel.getByRole('rowheader', { name: date }).closest('tr')!)
      .getAllByRole('cell').map(cell => cell.textContent);
    expect(panel.getAllByRole('rowheader')).toHaveLength(5);
    expect(amounts('01.01.2026')).toEqual([0, 0, 0, 100].map(value => formatCurrencySmart(value).full));
    expect(amounts('03.01.2026')).toEqual([0, 0, 0, 150].map(value => formatCurrencySmart(value).full));
    expect(amounts('05.01.2026')).toEqual([0, 0, 0, 130].map(value => formatCurrencySmart(value).full));
    expect(panel.queryByRole('button', { name: '03.01.2026' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: /^Расходы за 04.01.2026/ }));
    expect(onOpenMoneyJournal).toHaveBeenCalledWith('moneyTotal', {
      from: '2026-01-04', to: '2026-01-04', turnoverCurrency: 'RUB', direction: 'Expense',
    });

    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2024-12-15' } });
    fireEvent.click(await panel.findByText('Суммы по месяцам'));
    expect(panel.getAllByRole('rowheader')).toHaveLength(14);
    expect(amounts('12.2024')).toEqual([0, 0, 0, 100].map(value => formatCurrencySmart(value).full));
    expect(amounts('12.2025')).toEqual([0, 0, 0, 100].map(value => formatCurrencySmart(value).full));
    expect(amounts('01.2026')).toEqual([50, 20, 30, 130].map(value => formatCurrencySmart(value).full));
    fireEvent.click(panel.getByRole('button', { name: '12.2024' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2024-12-15', to: '2024-12-31', turnoverCurrency: 'RUB',
    });
    fireEvent.click(panel.getByRole('button', { name: /^Расходы за 01.2026/ }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal', {
      from: '2026-01-01', to: '2026-01-05', turnoverCurrency: 'RUB', direction: 'Expense',
    });

    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2010-01-01' } });
    expect(await panel.findByText('Показаны месяцы с данными и границы периода.')).toBeTruthy();
    expect(panel.getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['01.2010', '01.2026']);
    expect(amounts('01.2026')).toEqual([50, 20, 30, 130].map(value => formatCurrencySmart(value).full));
  });

  it('shows recent facts from the same request as the totals with their own currencies', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [
        { id: 15, source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 900,
          currency: 'RUB', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12',
          purpose: 'Оплата по договору', counterpartyName: 'Компания' },
        { id: 14, source: 'Cash', direction: 'Expense', accountingType: 'Fact', amount: 80,
          currency: 'USD', date: '2026-11-11', isAdvancePayment: false, createdAt: '2026-11-11', categoryName: 'Аренда' },
        { id: 13, source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 500,
          date: '2026-11-10', isAdvancePayment: false, createdAt: '2026-11-10' },
        { id: 12, source: 'Bank', direction: 'Transfer', accountingType: 'Fact', amount: 400,
          currency: 'RUB', date: '2026-11-09', isAdvancePayment: false, createdAt: '2026-11-09',
          moneyAccountName: 'Основной счёт' },
        { id: -19, source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 300,
          currency: 'RUB', date: '2026-11-08', isAdvancePayment: false, createdAt: '2026-11-08',
          purpose: 'Из банковской выписки', isInternalTransfer: true, isReadonly: true, relatedPaymentId: 19 },
      ],
      total: 5, page: 1, pageSize: 5,
      summary: { startBalance: null, endBalance: null, income: null, expense: null, currencyStatus: 'mixed', incomeCount: 2, expenseCount: 1, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    render(<AccountingOverview {...props} canViewMoney onOpenPayment={vi.fn()} />);

    const income = within((await screen.findByText('Оплата по договору')).closest('li')!);
    expect(income.getByText('12.11.2026')).toBeTruthy();
    expect(income.getByText(/Компания/)).toBeTruthy();
    expect(income.getByText(/^\+900 ₽$/)).toBeTruthy();
    const expense = within(screen.getByText('Аренда').closest('li')!);
    expect(expense.getByText(/^−80 \$$/)).toBeTruthy();
    const transfer = within(screen.getByRole('button', { name: 'Внутренний перевод' }).closest('li')!);
    expect(transfer.getByText(/Основной счёт/)).toBeTruthy();
    expect(transfer.getByText(/^400 ₽$/)).toBeTruthy();
    const imported = within(screen.getByText('Из банковской выписки').closest('li')!);
    expect(imported.getByText(/Внутренний перевод/)).toBeTruthy();
    expect(imported.getByText(/^300 ₽$/)).toBeTruthy();
    expect(imported.queryByRole('button')).toBeNull();
    expect(screen.getByText('Валюта не указана')).toBeTruthy();
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledWith(
      { from: expect.any(String), to: expect.any(String), accountingType: 'Fact', pageSize: 5, includePeriodTurnover: true },
      { signal: expect.any(AbortSignal) },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Открыть журнал операций' }));
    expect(props.onNavigate).toHaveBeenCalledWith('moneyTotal');
  });

  it('opens the confirmed second side of a transfer from the overview', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const expense = { id: 12, source: 'Bank', direction: 'Expense', accountingType: 'Fact', amount: 400, currency: 'RUB',
      date: '2026-11-09', isAdvancePayment: false, createdAt: '2026-11-09', isInternalTransfer: true,
      moneyAccountName: 'Основной счёт' } as const;
    const income = { ...expense, id: 16, direction: 'Income', moneyAccountName: 'Резервный счёт' } as const;
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [expense], total: 1, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperation).mockImplementation(async id => id === income.id ? income : expense);
    vi.mocked(apiService.getConfirmedMoneyTransferPair).mockImplementation(async id => id === expense.id ? [income] : [expense]);
    render(<AccountingOverview {...props} canViewMoney />);
    fireEvent.click(await screen.findByRole('button', { name: 'Внутренний перевод' }));
    const pair = within(await screen.findByRole('region', { name: 'Вторая операция перевода' }));
    expect(await pair.findByText('Резервный счёт')).toBeTruthy();
    expect(pair.getByText('Зачисление')).toBeTruthy();
    const [, signal] = vi.mocked(apiService.getConfirmedMoneyTransferPair).mock.calls[0];
    fireEvent.click(pair.getByRole('button', { name: 'Открыть операцию №16' }));
    expect(signal.aborted).toBe(true);
    expect(await screen.findByRole('heading', { name: 'Денежная операция №16' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Открыть операцию №12' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'К обзору' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vi.mocked(apiService.getConfirmedMoneyTransferPair).mock.calls[1][1].aborted).toBe(true);
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledOnce();
  });

  it('pages recent operations without replacing totals and restores the page after opening a payment', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    let failNextPage = true;
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async query => {
      const page = query?.page ?? 1;
      if (page === 2 && failNextPage) {
        failNextPage = false;
        throw new Error('Операции временно недоступны.');
      }
      return {
        items: operationRows(6, page, {
          id: page === 1 ? 15 : -22, relatedPaymentId: page === 2 ? 22 : undefined, isReadonly: page === 2,
          source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 900,
          currency: 'RUB', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12',
          purpose: page === 1 ? 'Новая операция' : 'Исходный платёж',
        }),
        total: 6, page, pageSize: 5,
        summary: { startBalance: 200, endBalance: page === 1 ? 1100 : 2200, income: page === 1 ? 900 : 2000,
          expense: 0, incomeCount: 6, expenseCount: 0, bySource: [] },
      };
    });
    const openPayment = vi.fn();
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewMoney view={view} onViewChange={setView}
          onOpenPayment={(id, type) => { openPayment(id, type); setOpened(true); }} />;
    }
    render(<OverviewRoute />);
    const totals = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    await screen.findByRole('button', { name: 'Новая операция' });
    const balances = totals.getAllByRole('definition').map(value => value.textContent);
    expect(balances.length).toBeGreaterThan(0);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Страницы последних операций' }))
      .getByRole('button', { name: 'Следующая страница' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку операций' }));
    const payment = await screen.findByRole('button', { name: 'Исходный платёж' });
    expect(totals.getAllByRole('definition').map(value => value.textContent)).toEqual(balances);
    expect(vi.mocked(apiService.getMoneyOperationsPaged).mock.calls.map(([query]) => query?.page ?? 1)).toEqual([1, 2, 2]);
    fireEvent.click(payment);
    expect(openPayment).toHaveBeenCalledWith(22, 'Income');
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    await screen.findByRole('button', { name: 'Исходный платёж' });
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-11-12' } });
    await screen.findByRole('button', { name: 'Новая операция' });
    expect(vi.mocked(apiService.getMoneyOperationsPaged).mock.calls.map(([query]) => [query?.page ?? 1, query?.to])).toEqual([
      [1, '2026-11-13'], [2, '2026-11-13'], [2, '2026-11-13'],
      [1, '2026-11-13'], [2, '2026-11-13'], [1, '2026-11-12'],
    ]);
  });

  it.each(['page', 'period', 'plan', 'duplicate', 'short', 'extra'] as const)(
    'rejects an unexpected recent operations page (%s) without replacing the turnover', async mismatch => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const operation = { id: 15, amount: 900, currency: 'RUB', source: 'Bank', direction: 'Income',
      accountingType: 'Fact', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12', purpose: 'Первая операция' } as const;
    const next = { ...operation, id: 16, purpose: 'Операция после повтора' };
    const summary = { startBalance: 200, endBalance: 1100, income: 900, expense: 0, currency: 'RUB',
      currencyStatus: 'single' as const, incomeCount: 6, expenseCount: 0, bySource: [] };
    const first = { items: operationRows(7, 1, operation), total: 7, page: 1, pageSize: 5, summary };
    const tail = { ...next, id: 17, purpose: 'Ещё одна операция' };
    const second = { ...first, items: [next, tail], page: 2, summary: { ...summary, income: 5000 } };
    const wrong = { ...next, purpose: 'Неподтверждённая операция' };
    const unexpected = {
      page: { ...second, page: 1, items: [wrong, tail] },
      period: { ...second, items: [{ ...wrong, date: '2026-11-14' }, tail] },
      plan: { ...second, items: [{ ...wrong, accountingType: 'Plan' as const }, tail] },
      duplicate: { ...second, items: [wrong, wrong] },
      short: { ...second, items: [wrong] },
      extra: { ...second, items: [wrong, tail, { ...tail, id: 18 }] },
    };
    const read = vi.mocked(apiService.getMoneyOperationsPaged);
    read.mockResolvedValueOnce(first).mockResolvedValueOnce(unexpected[mismatch]).mockResolvedValueOnce(second);
    const openJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={openJournal} />);
    await screen.findByRole('button', { name: 'Первая операция' });
    const totals = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    const readTotals = () => totals.getAllByRole('definition').map(value => value.textContent);
    const confirmed = readTotals();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Страницы последних операций' }))
      .getByRole('button', { name: 'Следующая страница' }));
    expect(await screen.findByText('Сервер не подтвердил список операций за выбранный период.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: wrong.purpose })).toBeNull();
    expect(readTotals()).toEqual(confirmed);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку операций' }));
    expect(await screen.findByRole('button', { name: next.purpose })).toBeTruthy();
    expect(readTotals()).toEqual(confirmed);
    expect(read).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13',
      accountingType: 'Fact', page: 2, pageSize: 5 }, { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: 'Открыть журнал операций' }));
    expect(openJournal).toHaveBeenCalledExactlyOnceWith('moneyTotal', { from: '2026-11-01', to: '2026-11-13' });
  });

  it('keeps period totals visible when the first operations page is incomplete', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const row = { id: 15, source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 900,
      currency: 'RUB', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12',
      purpose: 'Первая операция периода' } as const;
    const page = { items: [row], total: 2, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 1800, income: 1800, expense: 0, currency: 'RUB',
        currencyStatus: 'single' as const, incomeCount: 2, expenseCount: 0, bySource: [] } };
    const read = vi.mocked(apiService.getMoneyOperationsPaged);
    read.mockResolvedValueOnce(page).mockResolvedValue({ ...page, items: operationRows(2, 1, row) });
    render(<AccountingOverview {...props} canViewMoney />);

    const operations = within(screen.getByRole('heading', { name: 'Последние операции' }).closest('section')!);
    expect((await operations.findByRole('alert')).textContent).toContain('Сервер не подтвердил список операций');
    expect(operations.queryByRole('button', { name: row.purpose })).toBeNull();
    const totals = within(screen.getByRole('heading', { name: 'Денежные остатки и обороты' }).closest('section')!);
    const readTotals = () => totals.getAllByRole('definition').map(value => value.textContent);
    const confirmed = readTotals();
    expect(confirmed).toContain(formatCurrencySmart(1800, { currency: 'RUB' }).full);

    fireEvent.click(operations.getByRole('button', { name: 'Повторить загрузку операций' }));
    expect(await operations.findByRole('button', { name: row.purpose })).toBeTruthy();
    expect(operations.queryByRole('alert')).toBeNull();
    expect(readTotals()).toEqual(confirmed);
    expect(read.mock.calls.map(([query]) => query)).toEqual(Array(2).fill({
      from: '2026-11-01', to: '2026-11-13', accountingType: 'Fact', includePeriodTurnover: true, pageSize: 5,
    }));
  });

  it.each([1, 2])('recovers an empty saved operations page to the available page %s', async lastPage => {
    const period = { from: '2026-10-01', to: '2026-10-31' };
    const returnView: AccountingOverviewView = {
      selection: period, annualMovements: false, expandedInvoices: {}, operationPage: { ...period, page: 3 },
    };
    const onViewChange = vi.fn();
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const paged = vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async query => {
      const page = query?.page ?? 1;
      return {
        items: operationRows((lastPage - 1) * 5 + 1, page, {
          id: page, source: 'Bank', direction: 'Income', accountingType: 'Fact', amount: 900,
          currency: 'RUB', date: '2026-10-12', isAdvancePayment: false, createdAt: '2026-10-12',
          purpose: `Операция со страницы ${page}`,
        }),
        total: (lastPage - 1) * 5 + 1, page, pageSize: 5,
        summary: { startBalance: 200, endBalance: 1100, income: 900,
          expense: 0, incomeCount: 1, expenseCount: 0, bySource: [] },
      };
    });
    function OverviewRoute() {
      const [view, setView] = useState(returnView);
      return <AccountingOverview {...props} canViewMoney view={view} onViewChange={next => {
        onViewChange(next);
        setView(next);
      }} />;
    }
    render(<OverviewRoute />);

    const panel = within(screen.getByRole('heading', { name: 'Последние операции' }).closest('section')!);
    expect(await panel.findByRole('button', { name: `Операция со страницы ${lastPage}` })).toBeTruthy();
    expect(panel.queryByText('Страница 3')).toBeNull();
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith({ ...returnView, operationPage: { ...period, page: lastPage } });
    expect(paged.mock.calls.map(([query]) => [query?.page ?? 1, query?.from, query?.to])).toEqual(
      (lastPage === 1 ? [1, 3] : [1, 3, 2]).map(page => [page, period.from, period.to]),
    );
  });

  it.each([false, true])('opens the current operation and source payment with invoice protection %s', async (protectedInvoice) => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const base = { source: 'Bank', direction: 'Expense', accountingType: 'Fact', amount: 900,
      currency: 'RUB', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12' } as const;
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [{ ...base, id: 15, purpose: 'Исходное назначение' },
        { ...base, id: -77, relatedPaymentId: 77, isReadonly: true, purpose: 'Платёж из журнала' }],
      total: 2, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currencyStatus: 'empty', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyOperation).mockResolvedValue({
      ...base, id: 15, purpose: 'Уточнённое назначение', linkedInvoiceId: 19, matchStatus: 'Matched', isInvoiceLinkProtected: protectedInvoice,
    });
    vi.mocked(apiService.getMoneyOperationInvoiceAllocations).mockResolvedValue({
      invoiceId: 19, canReverse: true, items: [
        { invoiceId: 19, invoiceNumber: 'Р-19', paymentId: 41, amount: 400.25, currency: 'RUB', plannedDate: base.date, createdAtUtc: base.date },
        { invoiceId: 20, invoiceNumber: 'Р-20', paymentId: 42, amount: 300.75, currency: 'RUB', plannedDate: base.date, createdAtUtc: base.date },
        { invoiceId: 20, invoiceNumber: 'Р-20', paymentId: 43, amount: 199, currency: 'RUB', plannedDate: base.date, createdAtUtc: base.date },
      ],
    });
    const onOpenPayment = vi.fn();
    render(<AccountingOverview {...props} canViewMoney canViewAccounts onOpenPayment={onOpenPayment} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Исходное назначение' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Денежная операция' }));
    expect(await dialog.findByText('Уточнённое назначение')).toBeTruthy();
    expect(apiService.getMoneyOperation).toHaveBeenCalledExactlyOnceWith(15, expect.any(AbortSignal));
    if (protectedInvoice) {
      expect(dialog.queryByRole('button', { name: 'Открыть связанный счёт' })).toBeNull();
      expect(dialog.queryByRole('region', { name: 'История распределения' })).toBeNull();
      expect(apiService.getMoneyOperationInvoiceAllocations).not.toHaveBeenCalled();
    } else {
      const history = within(await dialog.findByRole('region', { name: 'История распределения' }));
      const first = within((await history.findByText(/Счёт Р-19.*Платёж №41/)).closest('li')!);
      expect(first.getByText('400,25 ₽')).toBeTruthy();
      expect(history.getByText(/Счёт Р-20.*Платёж №42/)).toBeTruthy();
      expect(history.queryByRole('button', { name: 'Отменить распределение' })).toBeNull();
      expect(apiService.getMoneyOperationInvoiceAllocations).toHaveBeenCalledExactlyOnceWith(15, expect.any(AbortSignal));
      expect(history.getByRole('button', { name: 'Открыть счёт Р-19' })).toBeTruthy();
      fireEvent.click(history.getByRole('button', { name: 'Открыть счёт Р-20' }));
      expect(vi.mocked(apiService.getMoneyOperationInvoiceAllocations).mock.calls[0][1].aborted).toBe(true);
      expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(20, 'Expense');
      fireEvent.click(screen.getByRole('button', { name: 'Исходное назначение' }));
      await within(screen.getByRole('dialog', { name: 'Денежная операция' })).findByText('Уточнённое назначение');
    }
    fireEvent.keyDown(screen.getByRole('button', { name: 'К обзору' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(vi.mocked(apiService.getMoneyOperation).mock.calls[0][1]?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Платёж из журнала' }));
    expect(onOpenPayment).toHaveBeenCalledExactlyOnceWith(77, 'Expense');
    expect(apiService.getMoneyOperation).toHaveBeenCalledTimes(protectedInvoice ? 1 : 2);
  });

  it('calculates expense shares within the selected currency and includes uncategorized expenses', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currencyStatus: 'empty', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyExpenseCategories).mockResolvedValue([
      { currency: 'RUB', category: 'Аренда', amount: 750 },
      { currency: 'RUB', category: null, amount: 250 },
      { currency: 'USD', category: 'Подписки', amount: 5 },
      { currency: null, category: 'Без валюты', amount: 5000 },
    ]);
    const onOpenMoneyJournal = vi.fn();
    render(<AccountingOverview {...props} canViewMoney onOpenMoneyJournal={onOpenMoneyJournal} />);
    const panel = within(screen.getByRole('heading', { name: 'Структура расходов' }).closest('section')!);
    expect(await panel.findByText(/^Всего расходов 1 000 ₽$/)).toBeTruthy();
    expect(within(panel.getByText('Аренда').closest('li')!).getByText(/^750 ₽ · 75 %$/)).toBeTruthy();
    expect(within(panel.getByText('Без категории').closest('li')!).getByText(/^250 ₽ · 25 %$/)).toBeTruthy();
    expect(panel.getByText(/без указанной валюты исключены/)).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Открыть все расходы в валюте RUB' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal',
      { from: '2026-11-01', to: '2026-11-13', turnoverCurrency: 'RUB', direction: 'Expense' });
    fireEvent.click(panel.getByRole('button', { name: 'Без категории' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal',
      { from: expect.any(String), to: expect.any(String), expenseSlice: { expenseCurrency: 'RUB' } });
    fireEvent.change(panel.getByLabelText('Валюта расходов'), { target: { value: 'USD' } });
    expect(panel.queryByText('Аренда')).toBeNull();
    expect(within(panel.getByText('Подписки').closest('li')!).getByText(/^5 \$ · 100 %$/)).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Открыть все расходы в валюте USD' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal',
      { from: '2026-11-01', to: '2026-11-13', turnoverCurrency: 'USD', direction: 'Expense' });
    fireEvent.click(panel.getByRole('button', { name: 'Подписки' }));
    expect(onOpenMoneyJournal).toHaveBeenLastCalledWith('moneyTotal',
      { from: expect.any(String), to: expect.any(String), expenseSlice: { expenseCurrency: 'USD', expenseCategory: 'Подписки' } });
    expect(apiService.getMoneyExpenseCategories).toHaveBeenCalledWith(
      { from: expect.any(String), to: expect.any(String) }, { signal: expect.any(AbortSignal) },
    );
  });

  it.each(['current', 'unavailable', 'permissions changed'] as const)('returns from an invoice to its operation in the overview (%s)', async outcome => {
    const period = { from: '2026-11-01', to: '2026-11-15' };
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const operation = { id: 15, source: 'Bank', direction: 'Expense', accountingType: 'Fact', amount: 900,
      currency: 'RUB', date: '2026-11-12', isAdvancePayment: false, createdAt: '2026-11-12',
      purpose: 'Оплата поставщику', linkedInvoiceId: 19 } as const;
    const summary = { startBalance: 0, endBalance: 0, income: 0, expense: 0, currencyStatus: 'empty' as const,
      incomeCount: 0, expenseCount: 0, bySource: [] };
    vi.mocked(apiService.getMoneyOperationsPaged).mockImplementation(async options => ({
      items: options?.page === 2 ? [operation] : [], total: 6, page: options?.page ?? 1, pageSize: 5, summary,
    }));
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    const read = vi.mocked(apiService.getMoneyOperation).mockResolvedValueOnce(operation);
    if (outcome === 'unavailable') read.mockRejectedValueOnce(new Error('Операция больше недоступна.'));
    else read.mockResolvedValueOnce({ ...operation, purpose: 'Уточнённая оплата поставщику' });

    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>({
        selection: period, annualMovements: false, expandedInvoices: {}, operationPage: { ...period, page: 2 },
      });
      const [invoiceOpen, setInvoiceOpen] = useState(false);
      const [accountsVisible, setAccountsVisible] = useState(true);
      return invoiceOpen ? <button type="button" onClick={() => {
        if (outcome === 'permissions changed') setAccountsVisible(false);
        setInvoiceOpen(false);
      }}>Назад в бухгалтерию</button> : <AccountingOverview {...props} canViewMoney canViewAccounts={accountsVisible}
        view={view} onViewChange={setView} onOpenInvoice={(id, type) => {
          props.onOpenInvoice(id, type);
          setInvoiceOpen(true);
        }} />;
    }

    render(<OverviewRoute />);
    fireEvent.click(await screen.findByRole('button', { name: operation.purpose }));
    const initial = within(await screen.findByRole('dialog', { name: 'Денежная операция' }));
    fireEvent.click(await initial.findByRole('button', { name: 'Открыть связанный счёт' }));
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(19, 'Expense');
    const previousSignal = read.mock.calls[0][1];
    expect(previousSignal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Назад в бухгалтерию' }));

    if (outcome === 'permissions changed') {
      expect(screen.queryByRole('dialog', { name: 'Денежная операция' })).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    } else {
      const restored = within(await screen.findByRole('dialog', { name: 'Денежная операция' }));
      expect(restored.getByRole('heading', { name: 'Денежная операция №15' })).toBeTruthy();
      if (outcome === 'unavailable') {
        expect((await restored.findByRole('alert')).textContent).toBe('Операция больше недоступна.');
        expect(restored.queryByRole('button', { name: 'Открыть связанный счёт' })).toBeNull();
      } else {
        expect(await restored.findByText('Уточнённая оплата поставщику')).toBeTruthy();
      }
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith(15, expect.any(AbortSignal));
      expect(read.mock.lastCall?.[1]).not.toBe(previousSignal);
      fireEvent.click(restored.getByRole('button', { name: 'К обзору' }));
    }
    const panel = within(screen.getByRole('heading', { name: 'Последние операции' }).closest('section')!);
    expect(await panel.findByText('Страница 2')).toBeTruthy();
    expect(apiService.getMoneyOperationsPaged).toHaveBeenCalledWith(expect.objectContaining({ ...period, page: 2 }), expect.anything());
  });

  it('restores the selected currency and remaining expense categories after opening the journal', async () => {
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 0, page: 1, pageSize: 5,
      summary: { startBalance: 0, endBalance: 0, income: 0, expense: 0, currencyStatus: 'empty', incomeCount: 0, expenseCount: 0, bySource: [] },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockResolvedValue([]);
    vi.mocked(apiService.getMoneyExpenseCategories).mockResolvedValue([
      { currency: 'RUB', category: 'Аренда', amount: 1000 },
      ...Array.from({ length: 7 }, (_, index) => ({
        currency: 'USD', category: `Статья ${index + 1}`, amount: 7 - index,
      })),
      { currency: 'USD', category: null, amount: 1 },
    ]);
    const openJournal = vi.fn();
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewMoney view={view} onViewChange={setView}
          onOpenMoneyJournal={(tab, period) => { openJournal(tab, period); setOpened(true); }} />;
    }
    render(<OverviewRoute />);
    const currency = await screen.findByLabelText('Валюта расходов');
    fireEvent.change(currency, { target: { value: 'USD' } });
    const remaining = screen.getByRole('button', { name: 'Остальные категории (2)' });
    expect(remaining.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Статья 7' })).toBeNull();
    fireEvent.click(remaining);
    const category = screen.getByRole('button', { name: 'Статья 7' });
    expect(within(category.closest('li')!).getByText(/^1 \$ · 3,4 %$/)).toBeTruthy();
    fireEvent.click(category);
    expect(openJournal).toHaveBeenCalledExactlyOnceWith('moneyTotal', {
      from: expect.any(String), to: expect.any(String),
      expenseSlice: { expenseCurrency: 'USD', expenseCategory: 'Статья 7' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    expect(await screen.findByLabelText('Валюта расходов')).toHaveProperty('value', 'USD');
    expect(screen.getByRole('button', { name: 'Остальные категории (2)' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Без категории' })).toBeTruthy();
  });

  it('aborts old period requests and rejects an inverted date range', async () => {
    vi.mocked(apiService.getContractStatusSummary).mockImplementation(() => new Promise(() => {}));
    render(<AccountingOverview {...props} canViewContracts />);
    await waitFor(() => expect(apiService.getContractStatusSummary).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getContractStatusSummary).mock.calls[0][1]?.signal;
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '9999-01-01' } });

    expect(screen.getByRole('alert').textContent).toContain('Начало периода должно быть не позже окончания');
    expect(signal?.aborted).toBe(true);
    expect(apiService.getContractStatusSummary).toHaveBeenCalledTimes(1);
  });

  it('switches the overview to the profile day or week without reloading current debt', async () => {
    vi.setSystemTime(new Date('2026-11-01T22:30:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    vi.mocked(apiService.getContractStatusSummary).mockResolvedValue({ total: 0, byStatus: [] });
    render(<AccountingOverview {...props} canViewAccounts canViewContracts />);
    const buttons = within(screen.getByRole('group', { name: 'Быстрый выбор периода' }));
    const week = buttons.getByRole('button', { name: 'Текущая неделя' });
    const month = buttons.getByRole('button', { name: 'Текущий месяц' });
    const today = buttons.getByRole('button', { name: 'Сегодня' });
    expect(month.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(week);
    expect(week.getAttribute('aria-pressed')).toBe('true');
    expect(today.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByLabelText('Начало периода')).toHaveProperty('value', '2026-11-02');
    expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', '2026-11-02');
    expect(apiService.getContractStatusSummary).toHaveBeenLastCalledWith(
      { from: '2026-11-02', to: '2026-11-02' }, { signal: expect.any(AbortSignal) },
    );
    fireEvent.click(today);
    expect(today.getAttribute('aria-pressed')).toBe('true');
    expect(week.getAttribute('aria-pressed')).toBe('false');
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-10-25' } });
    expect(today.getAttribute('aria-pressed')).toBe('false');
    expect(apiService.getInvoicesSummary).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-10-25', to: '2026-11-02' }),
      { signal: expect.any(AbortSignal), cache: 'no-store' },
    );
    expect(apiService.getPayablesDashboard).toHaveBeenCalledOnce();
    expect(apiService.getInvoiceReceivables).toHaveBeenCalledOnce();
    await screen.findByText('Открытых долгов по счетам нет.');
  });

  it('changes the default period after midnight in the profile time zone without user action', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T20:58:30Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      vi.mocked(apiService.getContractStatusSummary).mockResolvedValue({ total: 0, byStatus: [] });
      await act(async () => { render(<AccountingOverview {...props} canViewContracts />); });
      const previous = vi.mocked(apiService.getContractStatusSummary).mock.calls[0]?.[1]?.signal;
      expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', '2026-11-30');
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(apiService.getContractStatusSummary).toHaveBeenCalledOnce();

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.getByLabelText('Начало периода')).toHaveProperty('value', '2026-12-01');
      expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', '2026-12-01');
      expect(apiService.getContractStatusSummary).toHaveBeenCalledTimes(2);
      expect(apiService.getContractStatusSummary).toHaveBeenLastCalledWith(
        { from: '2026-12-01', to: '2026-12-01' }, { signal: expect.any(AbortSignal) },
      );
      expect(previous?.aborted).toBe(true);
    } finally {
      visibility.mockRestore();
    }
  });

  it('refreshes current debt and open invoice balances on return to the tab while retaining a manual period', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T20:59:30Z'));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const empty = { amount: 0, count: 0 };
      vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
        total: empty, pending: empty, paid: empty, overdue: empty, outstandingInvoiceCount: 0,
      });
      vi.mocked(apiService.getInvoices).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 5 });
      vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
        totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
        supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
      });
      vi.mocked(apiService.getContractStatusSummary).mockResolvedValue({ total: 0, byStatus: [] });
      const selection = { from: '2026-11-01', to: '2026-11-15' };
      await act(async () => {
        render(<AccountingOverview {...props} canViewAccounts canViewContracts view={{
          selection, annualMovements: false, expandedInvoices: {}, expandedOutstandingInvoices: { Income: true },
        }} />);
      });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(apiService.getInvoiceReceivables).toHaveBeenCalledOnce();
      expect(apiService.getInvoices).toHaveBeenCalledOnce();
      expect(apiService.getInvoicesSummary).toHaveBeenCalledTimes(2);

      visibility.mockReturnValue('visible');
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
      expect(screen.getByLabelText('Начало периода')).toHaveProperty('value', selection.from);
      expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', selection.to);
      expect(apiService.getContractStatusSummary).toHaveBeenCalledOnce();
      expect(apiService.getInvoiceReceivables).toHaveBeenCalledTimes(2);
      expect(apiService.getPayablesDashboard).toHaveBeenCalledTimes(2);
      expect(apiService.getInvoicesSummary).toHaveBeenCalledTimes(4);
      expect(apiService.getInvoicesSummary).toHaveBeenLastCalledWith(
        { ...selection, type: 'Expense' }, { signal: expect.any(AbortSignal), cache: 'no-store' },
      );
      expect(apiService.getInvoices).toHaveBeenCalledTimes(2);
      expect(apiService.getInvoices).toHaveBeenLastCalledWith(
        { ...selection, type: 'Income', outstandingOnly: true, page: 1, pageSize: 5, sortBy: 'date', sortDir: 'desc' },
        { signal: expect.any(AbortSignal), cache: 'no-store' },
      );
    } finally {
      visibility.mockRestore();
    }
  });

  it('shows document totals separately from outstanding balances for each invoice direction and period', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    vi.mocked(apiService.getInvoicesSummary).mockImplementation(async query => {
      if (query?.from === query?.to) return {
        total: { amount: 0, count: 0 }, paid: { amount: 0, count: 0 },
        pending: { amount: 0, count: 0 }, overdue: { amount: 0, count: 0 },
        outstandingInvoiceCount: 0,
      };
      if (query?.type === 'Income') return {
        total: { amount: 8500.15, count: 3 }, paid: { amount: 3000, count: 1 },
        pending: { amount: 1240, count: 1 }, overdue: { amount: 500, count: 1 },
        outstandingInvoiceCount: 2, overdueOutstanding: 650,
      };
      return {
        total: { amount: 4200, count: 2 }, paid: { amount: 2000, count: 1 },
        pending: { amount: 700, count: 1 }, overdue: { amount: 0, count: 0 },
        outstandingInvoiceCount: 2, overdueOutstanding: 250,
      };
    });
    const openJournal = vi.fn();
    render(<AccountingOverview {...props} canViewAccounts onOpenInvoiceJournal={openJournal} />);
    const income = within(screen.getByRole('heading', { name: 'Доходные счета за период' }).closest('section')!);
    const expense = within(screen.getByRole('heading', { name: 'Расходные счета за период' }).closest('section')!);

    const issued = (await income.findByText('Выставлено счетов')).nextElementSibling!;
    expect(within(issued as HTMLElement).getByText('3')).toBeTruthy();
    expect(within(issued as HTMLElement).getByText(/^8 500,15 ₽$/)).toBeTruthy();
    expect(income.getByText('Остаток к получению').nextElementSibling?.textContent).toBe(formatCurrencySmart(1740).full);
    expect(income.getByText('Просрочено к получению').nextElementSibling?.textContent).toBe(formatCurrencySmart(650).full);
    expect(income.getByText('Счетов с остатком').nextElementSibling?.textContent).toBe('2');
    expect(income.getByText('Полностью оплачено счетов').nextElementSibling?.textContent).toBe('1');
    const received = (await expense.findByText('Получено счетов')).nextElementSibling!;
    expect(within(received as HTMLElement).getByText('2')).toBeTruthy();
    expect(within(received as HTMLElement).getByText(/^4 200 ₽$/)).toBeTruthy();
    expect(expense.getByText('Остаток к оплате').nextElementSibling?.textContent).toBe(formatCurrencySmart(700).full);
    expect(expense.getByText('Просрочено к оплате').nextElementSibling?.textContent).toBe(formatCurrencySmart(250).full);
    expect(expense.getByText('Счетов с остатком').nextElementSibling?.textContent).toBe('2');

    expect(apiService.getInvoices).not.toHaveBeenCalled();
    vi.mocked(apiService.getInvoices).mockResolvedValueOnce({
      total: 2, page: 1, pageSize: 5,
      items: [{ id: 48, number: 'Р-48', date: '2026-11-12', createdAt: '2026-11-12',
        amount: 1250, outstandingAmount: 500, overdueOutstanding: 250, type: 'Expense', status: 'Processing', isPaid: false },
      { id: 49, number: 'Р-49', date: '2026-11-11', createdAt: '2026-11-11',
        amount: 200, outstandingAmount: 200, overdueOutstanding: 0, type: 'Expense', status: 'Pending', isPaid: false }],
    });
    const outstandingToggle = expense.getByText('Посмотреть счета с остатком');
    fireEvent.click(outstandingToggle);
    const overdueInvoice = await expense.findByRole('button', { name: 'Счёт № Р-48' });
    fireEvent.click(overdueInvoice);
    expect(props.onOpenInvoice).toHaveBeenCalledWith(48, 'Expense');
    const overdueRow = within(overdueInvoice.closest('li')!);
    expect(overdueRow.getByText(/^Остаток 500 ₽$/)).toBeTruthy();
    expect(overdueRow.getByText(/^Просрочено 250 ₽$/)).toBeTruthy();
    const currentRow = within(expense.getByRole('button', { name: 'Счёт № Р-49' }).closest('li')!);
    expect(currentRow.getByText(/^Остаток 200 ₽$/)).toBeTruthy();
    expect(currentRow.queryByText(/^Просрочено/)).toBeNull();
    expect(apiService.getInvoices).toHaveBeenCalledExactlyOnceWith(
      { from: '2026-11-01', to: '2026-11-13', type: 'Expense', outstandingOnly: true, page: 1,
        pageSize: 5, sortBy: 'date', sortDir: 'desc' },
      { signal: expect.any(AbortSignal), cache: 'no-store' },
    );
    fireEvent.click(outstandingToggle);
    await waitFor(() => expect(expense.queryByRole('button', { name: 'Счёт № Р-48' })).toBeNull());

    fireEvent.click(expense.getByRole('button', { name: 'Открыть расходные счета' }));
    expect(openJournal).toHaveBeenCalledExactlyOnceWith('Expense', { from: '2026-11-01', to: '2026-11-13' });
    fireEvent.click(screen.getByRole('button', { name: 'Сегодня' }));
    expect(income.queryByText(/^8 500,15 ₽$/)).toBeNull();
    expect(expense.queryByText(/^4 200 ₽$/)).toBeNull();
    const emptyIssued = (await income.findByText('Выставлено счетов')).nextElementSibling!;
    expect(within(emptyIssued as HTMLElement).getByText(/^0 ₽$/)).toBeTruthy();
    expect(income.getByText('Счетов с остатком').nextElementSibling?.textContent).toBe('0');
    expect(income.getByText('Просрочено к получению').nextElementSibling?.textContent).toBe('—');
    expect(apiService.getInvoicesSummary).toHaveBeenCalledTimes(4);
    expect(apiService.getInvoices).toHaveBeenCalledOnce();
  });

  it.each(['Income', 'Expense'] as const)('opens only confirmed fully paid %s invoices for the selected period', async type => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockImplementation(async query => ({
      total: { amount: 1200, count: 12 }, paid: query?.type === type ? { amount: 700, count: 7 } : empty,
      pending: empty, overdue: empty,
    }));
    const paid = { id: 41, number: 'О-41', date: '2026-11-11', createdAt: '2026-11-11',
      amount: 100, paidAmount: 96.25, type, status: 'Completed', isPaid: true } as const;
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockResolvedValueOnce(invoicePage(7, 1, { ...paid, workflowStatus: 'Cancelled' }))
      .mockResolvedValueOnce(invoicePage(6, 1, paid))
      .mockImplementation(async query => invoicePage(7, query?.page ?? 1, query?.page === 2
        ? { ...paid, id: 42, number: 'О-42', paidAmount: 100 } : paid));
    function PaidInvoiceRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView}
            onOpenInvoice={(id, direction) => { props.onOpenInvoice(id, direction); setOpened(true); }} />;
    }
    render(<PaidInvoiceRoute />);
    const panelName = type === 'Income' ? 'Доходные счета за период' : 'Расходные счета за период';
    const panel = within(screen.getByRole('heading', { name: panelName }).closest('section')!);
    const metric = await panel.findByRole('button', { name: /Показать полностью оплаченные .* счета · 7/ });
    expect(invoices).not.toHaveBeenCalled();
    fireEvent.click(metric);
    expect(await panel.findByText('Не удалось подтвердить список оплаченных счетов. Повторите загрузку.')).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Счёт № О-41' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку счетов' }));
    expect(await panel.findByText('Сводка и список счетов расходятся. Обновите обзор.')).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Счёт № О-41' })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Обновить обзор' }));
    const invoice = await panel.findByRole('button', { name: 'Счёт № О-41' });
    expect(within(invoice.closest('li')!).getByText(/^Оплачено 96,25 ₽$/)).toBeTruthy();
    fireEvent.click(invoice);
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(41, type);
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    const returnedPanel = within(screen.getByRole('heading', { name: panelName }).closest('section')!);
    const returnedInvoice = await returnedPanel.findByRole('button', { name: 'Счёт № О-41' });
    expect(document.activeElement).toBe(returnedInvoice);
    const pagination = within(returnedPanel.getByRole('navigation', { name: 'Страницы полностью оплаченных счетов' }));
    fireEvent.click(pagination.getByRole('button', { name: 'Следующая страница' }));
    expect(await returnedPanel.findByRole('button', { name: 'Счёт № О-42' })).toBeTruthy();
    expect(invoices).toHaveBeenLastCalledWith({
      from: '2026-11-01', to: '2026-11-13', type, status: 'Completed', activeOnly: true,
      page: 2, pageSize: 5, sortBy: 'date', sortDir: 'desc',
    }, { signal: expect.any(AbortSignal), cache: 'no-store' });
  });

  it('opens exactly the overdue invoices for each direction with separate outstanding pagination', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      total: { amount: 2000, count: 12 }, paid: empty, pending: { amount: 1200, count: 12 },
      overdue: empty, overdueOutstanding: 400, outstandingInvoiceCount: 12,
    });
    const list = vi.mocked(apiService.getInvoices);
    list.mockImplementation(async query => invoicePage(query?.overdueOnly ? 6 : 12, query?.page ?? 1, {
      id: query?.page ?? 1, number: `${query?.type}-${query?.overdueOnly ? 'просрочка' : 'остаток'}-${query?.page}`,
      date: '2026-11-11', createdAt: '2026-11-11', amount: 500, type: query?.type ?? 'Income', status: 'Processing',
      isPaid: false, outstandingAmount: 250, overdueOutstanding: query?.overdueOnly ? 100 : 0,
    }));
    render(<AccountingOverview {...props} canViewAccounts />);
    const income = within(screen.getByRole('heading', { name: 'Доходные счета за период' }).closest('section')!);
    const expense = within(screen.getByRole('heading', { name: 'Расходные счета за период' }).closest('section')!);
    fireEvent.click(await income.findByRole('button', { name: /^Показать просроченные доходные счета/ }));
    const overdueRow = await income.findByRole('button', { name: 'Счёт № Income-просрочка-1' });
    expect(within(overdueRow.closest('li')!).getByText('Просрочено 100 ₽')).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith({
      from: '2026-11-01', to: '2026-11-13', type: 'Income', overdueOnly: true, page: 1, pageSize: 5, sortBy: 'date', sortDir: 'desc',
    }, { signal: expect.any(AbortSignal), cache: 'no-store' });
    const pages = within(income.getByRole('navigation', { name: 'Страницы просроченных счетов' }));
    fireEvent.click(pages.getByRole('button', { name: 'Следующая страница' }));
    await income.findByRole('button', { name: 'Счёт № Income-просрочка-2' });

    fireEvent.click(income.getByRole('button', { name: /^Показать доходные счета с остатком/ }));
    await income.findByRole('button', { name: 'Счёт № Income-остаток-1' });
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'Income', outstandingOnly: true, page: 1 }), expect.anything());
    fireEvent.click(income.getByRole('button', { name: /^Показать просроченные доходные счета/ }));
    await income.findByRole('button', { name: 'Счёт № Income-просрочка-2' });

    fireEvent.click(expense.getByRole('button', { name: /^Показать просроченные расходные счета/ }));
    fireEvent.click(await expense.findByRole('button', { name: 'Счёт № Expense-просрочка-1' }));
    expect(props.onOpenInvoice).toHaveBeenCalledWith(1, 'Expense');
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'Expense', overdueOnly: true, page: 1 }), expect.anything());
    expect(income.getByRole('button', { name: 'Счёт № Income-просрочка-2' })).toBeTruthy();
  });

  it.each(['outstanding', 'overdue'] as const)('refreshes the overview when the %s invoice list no longer matches it', async filter => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    let settled = false;
    vi.mocked(apiService.getInvoicesSummary).mockImplementation(async () => ({
      total: { amount: 1000, count: 2 }, paid: empty, pending: { amount: settled ? 250 : 500, count: 2 },
      overdue: empty, outstandingInvoiceCount: 2, overdueOutstanding: settled ? 100 : 200,
    }));
    const row = { id: 48, number: 'Д-48', date: '2026-11-12', createdAt: '2026-11-12', type: 'Income' as const,
      amount: 500, outstandingAmount: 125, overdueOutstanding: 50, status: 'Processing' as const, isPaid: false };
    const page = { total: 2, page: 1, pageSize: 5, debtAmount: filter === 'overdue' ? 100 : 250,
      items: [row, { ...row, id: 49, number: 'Д-49' }] };
    const list = vi.mocked(apiService.getInvoices);
    list.mockResolvedValueOnce({ ...page, items: [{ ...row, date: '2026-10-31' }, page.items[1]] }).mockResolvedValue(page);

    render(<AccountingOverview {...props} canViewAccounts />);
    const income = within(screen.getByRole('heading', { name: 'Доходные счета за период' }).closest('section')!);
    fireEvent.click(await income.findByRole('button', {
      name: filter === 'overdue' ? /^Показать просроченные доходные счета/ : /^Показать доходные счета с остатком/,
    }));
    await income.findByRole('button', { name: 'Повторить загрузку счетов' });
    expect(income.queryByRole('button', { name: 'Счёт № Д-48' })).toBeNull();
    fireEvent.click(income.getByRole('button', { name: 'Повторить загрузку счетов' }));
    const refresh = await income.findByRole('button', { name: 'Обновить обзор' });
    expect(income.getByText('Сводка и список счетов расходятся. Обновите обзор.')).toBeTruthy();
    expect(income.queryByRole('button', { name: 'Счёт № Д-48' })).toBeNull();

    settled = true;
    fireEvent.click(refresh);
    fireEvent.click(await income.findByRole('button', { name: 'Счёт № Д-48' }));
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(48, 'Income');
    expect(list).toHaveBeenCalledTimes(3);
    expect(list.mock.calls.map(([query]) => [query?.type, query?.outstandingOnly, query?.overdueOnly]))
      .toEqual(Array.from({ length: 3 }, () => ['Income', filter === 'outstanding' ? true : undefined, filter === 'overdue' ? true : undefined]));
  });

  it.each([[false, true], [true, false], [true, undefined], [true, true]])('requires a payment handler (%s) and confirmed access (%s)', async (hasHandler, canOpenPayment) => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 10_000, overdueOutstanding: 3000, upcomingOutstanding: 7000,
      supplierCount: 2, paymentCount: 8, dueBuckets: [], suppliers: [], upcomingPaymentCount: 6, upcomingPaymentPage: 1,
      upcomingPayments: [
        { id: 77, supplierName: 'Поставщик услуг', accountNumber: 'А-52', dueDate: '2026-11-18', outstandingAmount: 1250,
          canOpenPayment, expenseInvoiceId: 52, descriptionPreview: canOpenPayment ? 'Взнос за бухгалтерское сопровождение' : null },
        ...Array.from({ length: 4 }, (_, index) => ({
          id: 80 + index, supplierName: 'Ещё поставщик', dueDate: '2026-11-19', outstandingAmount: 100,
        })),
      ],
    });
    const onOpenPayment = vi.fn();
    render(<AccountingOverview {...props} canViewAccounts onOpenPayment={hasHandler ? onOpenPayment : undefined} />);

    const row = within((await screen.findByText('Поставщик услуг')).closest('li')!);
    expect(row.getByText('18.11.2026')).toBeTruthy();
    expect(row.getByText(/Счёт № А-52/)).toBeTruthy();
    expect(row.getByText(/^1 250 ₽$/)).toBeTruthy();
    expect(Boolean(row.queryByText('Взнос за бухгалтерское сопровождение'))).toBe(Boolean(canOpenPayment));
    expect(screen.getByText('Показано 5 из 6 платежей.')).toBeTruthy();
    const action = row.queryByRole('button', { name: 'Открыть платёж №77 · Поставщик услуг' });
    if (hasHandler && canOpenPayment) {
      fireEvent.click(action!);
      expect(onOpenPayment).toHaveBeenCalledExactlyOnceWith(77, 'Expense');
      expect(props.onOpenInvoice).not.toHaveBeenCalled();
    } else {
      expect(action).toBeNull();
    }
    fireEvent.click(row.getByRole('button', { name: 'Открыть расходный счёт платежа №77 · Поставщик услуг' }));
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(52, 'Expense');
  });

  it.each(['payment', 'invoice'] as const)('locates the upcoming payment on its new page after returning from a %s', async documentType => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    let rejectNextPage = true;
    let moved = false;
    vi.mocked(apiService.getPayablesDashboard).mockImplementation(async params => {
      const page = moved && params?.locateUpcomingPaymentId === 75 ? 1 : params?.upcomingPage ?? 1;
      if (page === 2 && rejectNextPage) {
        rejectNextPage = false;
        throw new Error('Платежи временно недоступны');
      }
      return {
        totalOutstanding: 6000, overdueOutstanding: 0, upcomingOutstanding: 6000,
        supplierCount: 6, paymentCount: 6, dueBuckets: [], suppliers: [],
        upcomingPaymentPage: page, upcomingPaymentCount: 6,
        upcomingPayments: [{ id: (page === 2) !== moved ? 75 : 70, supplierName: (page === 2) !== moved ? 'Последний поставщик' : 'Первый поставщик',
          accountNumber: null, dueDate: '2026-11-18', outstandingAmount: 1000, canOpenPayment: true,
          ...(documentType === 'invoice' && { expenseInvoiceId: 52 }) },
          ...Array.from({ length: page === 1 ? 4 : 0 }, (_, index) => ({
            id: 100 + index, supplierName: 'Ещё поставщик', dueDate: '2026-11-19', outstandingAmount: 1000,
          })),
        ],
      };
    });
    function Harness() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [documentId, setDocumentId] = useState<number | null>(null);
      return documentId !== null ? <button onClick={() => { moved = true; setDocumentId(null); }}>Вернуться из документа {documentId}</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView}
          onOpenPayment={setDocumentId} onOpenInvoice={setDocumentId} />;
    }
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Следующие платежи' }));
    const debt = within(screen.getByRole('heading', { name: 'Мы должны' }).closest('section')!);
    expect(debt.getByText('Всего к оплате')).toBeTruthy();
    expect(screen.getByText('Страница 2')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку ближайших платежей' }));
    expect(await screen.findByText('Последний поставщик')).toBeTruthy();
    expect(screen.getByText('Платежи 6–6 из 6.')).toBeTruthy();
    if (documentType === 'payment') expect(screen.queryByRole('button', { name: /Открыть расходный счёт платежа №75/ })).toBeNull();
    expect(vi.mocked(apiService.getPayablesDashboard).mock.calls.map(([params]) => params?.upcomingPage ?? 1))
      .toEqual([1, 2, 2]);
    expect(screen.getByRole('button', { name: 'Следующие платежи' })).toHaveProperty('disabled', true);
    const action = documentType === 'invoice' ? 'Открыть расходный счёт платежа №75' : 'Открыть платёж №75';
    fireEvent.click(screen.getByRole('button', { name: `${action} · Последний поставщик` }));
    fireEvent.click(screen.getByRole('button', { name: `Вернуться из документа ${documentType === 'invoice' ? 52 : 75}` }));
    await waitFor(() => expect(apiService.getPayablesDashboard).toHaveBeenCalledWith(
      { upcomingPage: 2, locateUpcomingPaymentId: 75, includeUpcomingPaymentAccess: true }, expect.anything()));
    expect(await screen.findByText('Страница 1')).toBeTruthy();
    expect(await screen.findByText('Последний поставщик')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: `${action} · Последний поставщик` })));
    expect(screen.queryByText('Страница 2')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Следующие платежи' }));
    expect(await screen.findByText('Первый поставщик')).toBeTruthy();
    expect(apiService.getPayablesDashboard).toHaveBeenCalledWith({ upcomingPage: 2, includeUpcomingPaymentAccess: true }, expect.anything());
  });

  it.each(['short', 'duplicate', 'wrong page', 'wrong day'] as const)(
    'hides the unconfirmed page of upcoming payments and keeps the supplier balance (%s)', async scenario => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-11-16T09:00:00.000Z'));
      const payment = { id: 101, supplierName: 'Поставщик со второй страницы', dueDate: '2026-11-20', outstandingAmount: 1000 };
      const firstPage = Array.from({ length: 5 }, (_, index) => ({ ...payment, id: index + 1, supplierName: 'Другой поставщик' }));
      const secondPage = [payment, { ...payment, id: 102 }];
      let returnBadPage = true;
      vi.mocked(apiService.getPayablesDashboard).mockImplementation(async options => {
        const page = options?.upcomingPage ?? 1;
        const malformed = returnBadPage && page === 2;
        if (malformed) returnBadPage = false;
        return {
          asOfDate: '2026-11-16', totalOutstanding: 7500, overdueOutstanding: 500, upcomingOutstanding: 7000,
          supplierCount: 7, paymentCount: 7, dueBuckets: [], suppliers: [],
          upcomingDays: 7, upcomingPaymentPage: malformed && scenario === 'wrong page' ? 1 : page,
          upcomingPaymentCount: 7, upcomingPayments: !malformed ? (page === 2 ? secondPage : firstPage)
            : scenario === 'short' ? [payment]
              : scenario === 'duplicate' ? [payment, payment]
                : scenario === 'wrong day' ? [payment, { ...payment, id: 102, dueDate: '2026-11-24' }] : firstPage,
        };
      });

      render(<AccountingOverview {...props} canViewAccounts />);
      fireEvent.click(await screen.findByRole('button', { name: 'Следующие платежи' }));
      const panel = within(screen.getByRole('heading', { name: 'Предстоящие расходные платежи' }).closest('section')!);
      await panel.findByText(/Сервер не подтвердил список ближайших платежей/);
      expect(panel.queryByText(payment.supplierName)).toBeNull();
      const debt = within(screen.getByRole('heading', { name: 'Мы должны' }).closest('section')!);
      expect(debt.getByText('Всего к оплате').nextElementSibling?.textContent).toBe(formatCurrencySmart(7500).full);
      fireEvent.click(panel.getByRole('button', { name: 'Повторить загрузку ближайших платежей' }));
      expect(await panel.findByText('Платежи 6–7 из 7.')).toBeTruthy();
      expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({ upcomingPage: 2 }, expect.anything());
    },
  );

  it('remembers the last available page when paying the final upcoming payment removes its page', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    let count = 6;
    vi.mocked(apiService.getPayablesDashboard).mockImplementation(async params => {
      const page = Math.min(params?.upcomingPage ?? 1, Math.ceil(count / 5));
      const offset = (page - 1) * 5;
      return {
        totalOutstanding: count * 100, overdueOutstanding: 0, upcomingOutstanding: count * 100,
        supplierCount: 1, paymentCount: count, dueBuckets: [], suppliers: [],
        upcomingPaymentPage: page, upcomingPaymentCount: count,
        upcomingPayments: Array.from({ length: Math.min(5, count - offset) }, (_, index) => ({
          id: offset + index + 1, supplierName: `Поставщик ${offset + index + 1}`, accountNumber: null,
          dueDate: '2026-11-18', outstandingAmount: 100, canOpenPayment: true,
        })),
      };
    });
    const onViewChange = vi.fn();
    function Harness() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [showPayment, setShowPayment] = useState(false);
      return showPayment ? <button onClick={() => { count = 5; setShowPayment(false); }}>Вернуться после оплаты</button>
        : <AccountingOverview {...props} canViewAccounts view={view}
            onViewChange={next => { onViewChange(next); setView(next); }} onOpenPayment={() => setShowPayment(true)} />;
    }
    render(<Harness />);
    const upcoming = () => within(screen.getByRole('heading', { name: 'Предстоящие расходные платежи' }).closest('section')!);
    fireEvent.click(await upcoming().findByRole('button', { name: 'Следующие платежи' }));
    fireEvent.click(await upcoming().findByRole('button', { name: 'Открыть платёж №6 · Поставщик 6' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться после оплаты' }));

    await waitFor(() => expect(onViewChange).toHaveBeenLastCalledWith(expect.objectContaining({ upcomingPaymentPage: 1 })));
    expect(await upcoming().findByText('Поставщик 5')).toBeTruthy();
    expect(upcoming().queryByText('Поставщик 6')).toBeNull();
    expect(upcoming().queryByRole('navigation', { name: 'Страницы ближайших платежей' })).toBeNull();
    expect(upcoming().getByText('500 ₽')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(upcoming().getByRole('heading', { name: 'Предстоящие расходные платежи' })));
  });

  it('changes the upcoming horizon without altering the supplier debt and resets the page', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockImplementation(async params => {
      const days = params?.upcomingDays ?? 7;
      return {
        totalOutstanding: 8000, overdueOutstanding: 1000, upcomingOutstanding: days * 100,
        supplierCount: 0, paymentCount: 8, dueBuckets: [], suppliers: [],
        upcomingDays: days === 0 ? 7 : days,
        upcomingPaymentPage: params?.upcomingPage ?? 1, upcomingPaymentCount: days === 30 ? 8 : 0,
        upcomingPayments: Array.from({ length: days !== 30 ? 0 : params?.upcomingPage === 2 ? 3 : 5 }, (_, index) => ({
          id: (params?.upcomingPage ?? 1) * 10 + index, supplierName: 'Поставщик', dueDate: '2026-11-18', outstandingAmount: 100,
        })),
      };
    });
    render(<AccountingOverview {...props} canViewAccounts />);
    const horizon = screen.getByLabelText('Период ближайших платежей');
    await screen.findByText('К оплате сегодня и в следующие 7 дней');
    fireEvent.change(horizon, { target: { value: '30' } });
    await screen.findByText('К оплате сегодня и в следующие 30 дней');
    expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({ upcomingPage: 1, upcomingDays: 30 }, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Следующие платежи' }));
    await waitFor(() => expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({ upcomingPage: 2, upcomingDays: 30 }, expect.anything()));
    fireEvent.change(horizon, { target: { value: '0' } });
    expect(await screen.findByText('Сервер не подтвердил выбранный период ближайших платежей.')).toBeTruthy();
    expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({ upcomingPage: 1, upcomingDays: 0 }, expect.anything());
    const debt = within(screen.getByRole('heading', { name: 'Мы должны' }).closest('section')!);
    expect(debt.getByText('Всего к оплате').nextElementSibling?.textContent).toBe(formatCurrencySmart(8000).full);
    expect(screen.queryByText('К оплате сегодня и в следующие 30 дней')).toBeNull();
    fireEvent.change(horizon, { target: { value: '7' } });
    expect(await screen.findByText('К оплате сегодня и в следующие 7 дней')).toBeTruthy();
  });

  it('shows supplier debt on the current date without loading a second payables report', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 7500, overdueOutstanding: 1250, upcomingOutstanding: 0,
      supplierCount: 6, supplierGroupCount: 6, paymentCount: 6, dueBuckets: [],
      upcomingPayments: [], upcomingPaymentPage: 1, upcomingPaymentCount: 0,
      suppliers: Array.from({ length: 6 }, (_, index) => ({
        supplierId: index + 1, supplierName: `Поставщик ${index + 1}`, totalOutstanding: 1250,
        overdueOutstanding: index === 0 ? 1250 : 0, paymentCount: 1, caseCount: 0,
      })),
    });
    render(<AccountingOverview {...props} canViewAccounts />);
    const panel = within((await screen.findByRole('heading', { name: 'Мы должны' })).closest('section')!);
    const headline = within(screen.getByRole('region', { name: 'Задолженность на сегодня' }));
    const payablesTotal = await headline.findByRole('button', { name: /Открыть список «Мы должны»/ });
    expect(payablesTotal.textContent).toBe(formatCurrencySmart(7500, { currency: 'RUB' }).full);
    fireEvent.click(payablesTotal);
    expect(document.activeElement).toBe(panel.getByRole('heading', { name: 'Мы должны' }));
    expect(await panel.findByText(/^7 500 ₽$/)).toBeTruthy();
    const row = within(panel.getByText('Поставщик 1').closest('li')!);
    expect(row.getByText(/^1 250 ₽$/)).toBeTruthy();
    expect(row.getByText(/^Просрочено 1 250 ₽$/)).toBeTruthy();
    expect(panel.queryByText('Поставщик 6')).toBeNull();
    expect(panel.getByText('Показано 5 из 6 позиций.')).toBeTruthy();
    expect(apiService.getPayablesDashboard).toHaveBeenCalledOnce();
    expect(apiService.getPayablesDashboard).toHaveBeenCalledWith(undefined, { signal: expect.any(AbortSignal) });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValueOnce({
      totalOutstanding: 7500, overdueOutstanding: 1250, upcomingOutstanding: 0,
      supplierCount: 6, supplierGroupCount: 6, supplierPage: 2, paymentCount: 6, dueBuckets: [],
      suppliers: [{ supplierId: 6, supplierName: 'Поставщик 6', totalOutstanding: 1250, overdueOutstanding: 0, paymentCount: 1, caseCount: 0 }],
    });
    fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
    expect(payablesTotal.textContent).toBe(formatCurrencySmart(7500, { currency: 'RUB' }).full);
    expect(await panel.findByText('Поставщик 6')).toBeTruthy();
    expect(panel.getByText(/^7 500 ₽$/)).toBeTruthy();
    expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({ supplierPage: 2 }, { signal: expect.any(AbortSignal) });
    fireEvent.click(panel.getByRole('button', { name: 'Перейти к расходным счетам' }));
    expect(props.onNavigate).toHaveBeenCalledWith('accountsExpense');
  });

  it.each([1, 2])('retries the failed debtor request on page %s without losing saved debt pages', async failedDebtorPage => {
    const empty = { amount: 0, count: 0 };
    const invoiceSummary = vi.mocked(apiService.getInvoicesSummary)
      .mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    let failedDebtor = false;
    const receivables = vi.mocked(apiService.getInvoiceReceivables).mockImplementation(async options => {
      const page = options?.debtorPage ?? 1;
      if (page === failedDebtorPage && !failedDebtor) {
        failedDebtor = true;
        throw new Error('Не получен список должников.');
      }
      return { totalOutstanding: 7000, invoiceCount: 6, counterpartyCount: 6, debtorPage: page,
        debtors: [{ name: `Клиент со страницы ${page}`, outstanding: 300, invoiceCount: 1 }] };
    });
    let failedSupplier = false;
    const payables = vi.mocked(apiService.getPayablesDashboard).mockImplementation(async options => {
      const page = options?.supplierPage ?? 1;
      if (page === 2 && !failedSupplier) {
        failedSupplier = true;
        throw new Error('Не получен список поставщиков.');
      }
      return { totalOutstanding: 4100, overdueOutstanding: 0, upcomingOutstanding: 0,
        supplierCount: 6, supplierGroupCount: 6, supplierPage: page, paymentCount: 6, dueBuckets: [],
        suppliers: [{ supplierName: `Поставщик со страницы ${page}`, totalOutstanding: 300,
          overdueOutstanding: 0, paymentCount: 1, caseCount: 0 }] };
    });
    const view: AccountingOverviewView = {
      selection: { from: '2026-11-01', to: '2026-11-13' }, annualMovements: false,
      expandedInvoices: {}, debtorPage: 2, supplierPage: 2,
    };
    render(<AccountingOverview {...props} canViewAccounts view={view} />);
    const debtorPanel = within(screen.getByRole('heading', { name: 'Нам должны' }).closest('section')!);
    const supplierPanel = within(screen.getByRole('heading', { name: 'Мы должны' }).closest('section')!);
    expect((await debtorPanel.findByRole('alert')).textContent).toContain('Не получен список должников.');
    expect((await supplierPanel.findByRole('alert')).textContent).toContain('Не получен список поставщиков.');

    fireEvent.click(debtorPanel.getByRole('button', { name: 'Повторить загрузку должников' }));
    expect(await debtorPanel.findByText('Клиент со страницы 2')).toBeTruthy();
    expect(payables.mock.calls.map(([options]) => options?.supplierPage ?? 1)).toEqual([1, 2]);

    fireEvent.click(supplierPanel.getByRole('button', { name: 'Повторить загрузку поставщиков' }));
    expect(await supplierPanel.findByText('Поставщик со страницы 2')).toBeTruthy();
    expect(payables.mock.calls.map(([options]) => options?.supplierPage ?? 1)).toEqual([1, 2, 2]);
    expect(receivables.mock.calls.map(([options]) => options?.debtorPage ?? 1))
      .toEqual(failedDebtorPage === 1 ? [1, 1, 2] : [1, 2, 2]);
    expect(invoiceSummary).toHaveBeenCalledTimes(2);
  });

  it('shows current debtors separately from period invoice totals and links to income invoices', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    vi.mocked(apiService.getInvoiceReceivables).mockResolvedValue({
      totalOutstanding: 5200, asOfDate: '2026-11-14', overdueOutstanding: 1900, invoiceCount: 7, counterpartyCount: 6, debtorPage: 1,
      debtors: [{ name: 'Клиент по договору', outstanding: 1400, overdueOutstanding: 500, invoiceCount: 2,
        invoices: [{ id: 71, number: 'Д-71', date: '2026-11-01', outstandingAmount: 900 }] }],
    });
    const view = render(<AccountingOverview {...props} canViewAccounts />);
    const debtHeading = screen.getByRole('heading', { name: 'Нам должны' });
    const panel = within(debtHeading.closest('section')!);
    const headline = within(screen.getByRole('heading', { name: 'Доходные счета с остатком на сегодня' }).closest('section')!);
    expect(await headline.findByText('7')).toBeTruthy();
    fireEvent.click(headline.getByRole('button', { name: 'Посмотреть, кто должен' }));
    expect(document.activeElement).toBe(debtHeading);
    const debtTotals = within(screen.getByRole('region', { name: 'Задолженность на сегодня' }));
    const receivablesTotal = debtTotals.getByRole('button', { name: /Открыть список «Нам должны»/ });
    expect(receivablesTotal.textContent).toBe(formatCurrencySmart(5200, { currency: 'RUB' }).full);
    fireEvent.click(receivablesTotal);
    expect(document.activeElement).toBe(debtHeading);
    expect(await panel.findByText(/^5 200 ₽$/)).toBeTruthy();
    expect(panel.getByText(/счетам на 14\.11\.2026\. Платежи со сроком на эту дату ещё не просрочены/)).toBeTruthy();
    expect(panel.getByText('Клиент по договору')).toBeTruthy();
    expect(panel.getByText(/^1 400 ₽$/)).toBeTruthy();
    expect(panel.getByText('Просрочено к получению').nextElementSibling?.textContent)
      .toBe(formatCurrencySmart(1900, { currency: 'RUB' }).full);
    expect(panel.getByText(/^Просрочено 500 ₽$/)).toBeTruthy();
    expect(panel.getByText('Показано 1 из 6 позиций.')).toBeTruthy();
    fireEvent.click(panel.getByText('Счета с остатком'));
    fireEvent.click(panel.getByRole('button', { name: 'Счёт № Д-71' }));
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(71, 'Income');
    expect(panel.getByText('Показано 1 из 2.')).toBeTruthy();
    expect(apiService.getInvoiceReceivables).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
    vi.mocked(apiService.getInvoiceReceivables).mockResolvedValueOnce({
      totalOutstanding: 5200, asOfDate: '2026-11-14', overdueOutstanding: 1900, invoiceCount: 7, counterpartyCount: 6, debtorPage: 2,
      debtors: [{ name: 'Клиент на второй странице', outstanding: 400, overdueOutstanding: 0, invoiceCount: 1 }],
    });
    fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
    expect(headline.getByText('7')).toBeTruthy();
    expect(await panel.findByText('Клиент на второй странице')).toBeTruthy();
    expect(panel.getByText('Просрочено к получению').nextElementSibling?.textContent)
      .toBe(formatCurrencySmart(1900, { currency: 'RUB' }).full);
    expect(panel.queryByText(/^Просрочено 0 ₽$/)).toBeNull();
    expect(panel.getByText(/^5 200 ₽$/)).toBeTruthy();
    expect(apiService.getInvoiceReceivables).toHaveBeenLastCalledWith({ debtorPage: 2, signal: expect.any(AbortSignal) });
    fireEvent.click(panel.getByRole('button', { name: 'Перейти к доходным счетам' }));
    expect(props.onNavigate).toHaveBeenCalledWith('accountsIncome');
    expect(apiService.getInvoiceReceivables).toHaveBeenCalledTimes(2);
    view.rerender(<AccountingOverview {...props} />);
    expect(screen.queryByRole('heading', { name: 'Доходные счета с остатком на сегодня' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Задолженность на сегодня' })).toBeNull();
  });

  it('shows current debt independently when one summary request fails', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockRejectedValue(new Error('Расходные платежи недоступны'));
    render(<AccountingOverview {...props} canViewAccounts />);
    const totals = within(screen.getByRole('region', { name: 'Задолженность на сегодня' }));
    expect(await totals.findByText('Не удалось загрузить')).toBeTruthy();
    expect(totals.getByRole('button', { name: /Открыть список «Нам должны»/ }).textContent)
      .toBe(formatCurrencySmart(0, { currency: 'RUB' }).full);
    expect(totals.queryByRole('button', { name: /Открыть список «Мы должны»/ })).toBeNull();
    expect(apiService.getPayablesDashboard).toHaveBeenCalledOnce();
    expect(apiService.getInvoiceReceivables).toHaveBeenCalledOnce();
  });

  it('opens an outstanding supplier payment and drops the details when payment access is removed', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 3000, overdueOutstanding: 3000, upcomingOutstanding: 0,
      supplierCount: 1, paymentCount: 1, dueBuckets: [],
      suppliers: [{ supplierId: 12, supplierName: 'Поставщик', totalOutstanding: 3000,
        overdueOutstanding: 3000, paymentCount: 1, caseCount: 0,
        outstandingPayments: [{ id: 78, supplierName: 'Поставщик', accountNumber: 'Р-78',
          dueDate: '2026-11-01', outstandingAmount: 3000, descriptionPreview: 'Оплата услуг поставщика' }] }],
    });
    const onOpenPayment = vi.fn();
    const { rerender } = render(<AccountingOverview {...props} canViewAccounts onOpenPayment={onOpenPayment} />);
    const panel = within((await screen.findByRole('heading', { name: 'Мы должны' })).closest('section')!);
    fireEvent.click(await panel.findByText('Платежи поставщику'));
    expect(panel.getByText('Оплата услуг поставщика')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Платёж по счёту № Р-78' }));
    expect(onOpenPayment).toHaveBeenCalledExactlyOnceWith(78, 'Expense');
    expect(apiService.getPayablesDashboard).toHaveBeenCalledWith(
      { includeOutstandingPayments: true, includeUpcomingPaymentAccess: true }, { signal: expect.any(AbortSignal) });
    rerender(<AccountingOverview {...props} canViewAccounts />);
    expect(panel.queryByText('Платежи поставщику')).toBeNull();
    expect(panel.queryByText('Оплата услуг поставщика')).toBeNull();
    expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith(undefined, { signal: expect.any(AbortSignal) });
    await panel.findByText('Поставщик');
  });

  it('keeps separate document pages and retries only the debtor whose request failed', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    let secondPageAttempts = 0;
    vi.mocked(apiService.getInvoiceReceivables).mockImplementation(async options => {
      if (options?.debtorGroup === 'client:8' && options.documentPage === 2 && ++secondPageAttempts === 1) {
        throw new Error('Не удалось загрузить счета клиента 8.');
      }
      const debtors = [7, 8].map(id => {
        const groupKey = `client:${id}`;
        const page = options?.debtorGroup === groupKey ? options.documentPage ?? 1 : 1;
        const invoiceId = id * 100 + page;
        return { groupKey, name: `Клиент ${id}`, outstanding: 6000, invoiceCount: 6, documentPage: page,
          invoices: [{ id: invoiceId, number: `Д-${invoiceId}`, date: '2026-11-01', outstandingAmount: 1000,
            overdueOutstanding: id === 7 && page === 1 ? 0 : page === 2 ? 250 : undefined }] };
      });
      return {
        totalOutstanding: 12000, invoiceCount: 12, counterpartyCount: 2, debtorPage: 1, debtors,
      };
    });
    render(<AccountingOverview {...props} canViewAccounts />);
    const first = within((await screen.findByText('Клиент 7')).closest('li')!);
    const second = within(screen.getByText('Клиент 8').closest('li')!);
    fireEvent.click(first.getByRole('button', { name: 'Счета с остатком' }));
    fireEvent.click(second.getByRole('button', { name: 'Счета с остатком' }));
    expect(first.queryByText(/^Просрочено /)).toBeNull();
    expect(second.queryByText(/^Просрочено /)).toBeNull();
    fireEvent.click(first.getByRole('button', { name: 'Следующая страница' }));
    expect(await first.findByRole('button', { name: 'Счёт № Д-702' })).toBeTruthy();
    expect(first.getByText(/^Просрочено 250 ₽$/)).toBeTruthy();
    fireEvent.click(second.getByRole('button', { name: 'Следующая страница' }));
    expect(await second.findByRole('alert')).toBeTruthy();
    expect(first.getByRole('button', { name: 'Счёт № Д-702' })).toBeTruthy();
    fireEvent.click(second.getByRole('button', { name: 'Повторить загрузку документов' }));
    fireEvent.click(await second.findByRole('button', { name: 'Счёт № Д-802' }));
    expect(props.onOpenInvoice).toHaveBeenCalledWith(802, 'Income');
    expect(second.getByText(/^Просрочено 250 ₽$/)).toBeTruthy();
    expect(first.getByRole('button', { name: 'Счёт № Д-702' })).toBeTruthy();
    expect(vi.mocked(apiService.getInvoiceReceivables).mock.calls.map(([options]) =>
      [options?.debtorGroup, options?.documentPage])).toEqual([
      [undefined, undefined], ['client:7', 2], ['client:8', 2], ['client:8', 2],
    ]);
  });

  it.each([undefined, 'entity:12'])('pages only visible supplier payments for group key %s', async groupKey => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    const onOpenPayment = vi.fn();
    vi.mocked(apiService.getPayablesDashboard).mockImplementation(async params => {
      const page = params?.documentPage ?? 1;
      return {
        asOfDate: '2026-11-18', totalOutstanding: 8000, overdueOutstanding: 1000, upcomingOutstanding: 0,
        supplierCount: 1, paymentCount: 8, dueBuckets: [],
        suppliers: [{ groupKey, supplierId: groupKey ? undefined : 12, supplierName: 'Поставщик', totalOutstanding: 8000,
          overdueOutstanding: 1000, paymentCount: 8, visiblePaymentCount: 6, caseCount: 0, documentPage: page,
          outstandingPayments: [{ id: page === 1 ? 201 : 206, supplierName: 'Поставщик',
            dueDate: page === 1 ? '2026-11-18' : '2026-11-17', outstandingAmount: 1000,
            overdueOutstanding: page === 1 ? 0 : 1000, expenseInvoiceId: page === 2 ? 307 : undefined }] }],
      };
    });
    render(<AccountingOverview {...props} canViewAccounts onOpenPayment={onOpenPayment} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Платежи поставщику' }));
    expect(screen.getByText(/доступным расходным платежам на 18.11.2026/)).toBeTruthy();
    const today = screen.getByRole('button', { name: 'Платёж № 201' }).closest('li')!;
    expect(within(today).queryByText(/^Просрочено/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Открыть счёт' })).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Страницы документов: Платежи поставщику' }))
      .getByRole('button', { name: 'Следующая страница' }));
    const payment = await screen.findByRole('button', { name: 'Платёж № 206' });
    expect(within(payment.closest('li')!).getByText(/^Просрочено/).textContent).toContain(formatCurrencySmart(1000).full);
    fireEvent.click(payment);
    expect(onOpenPayment).toHaveBeenCalledWith(206, 'Expense');
    fireEvent.click(screen.getByRole('button', { name: 'Открыть счёт' }));
    expect(props.onOpenInvoice).toHaveBeenCalledExactlyOnceWith(307, 'Expense');
    expect(apiService.getPayablesDashboard).toHaveBeenLastCalledWith({
      supplierPage: 1, includeOutstandingPayments: true, documentPage: 2,
      ...(groupKey ? { documentSupplierGroup: groupKey, locateSupplierGroup: groupKey } : { documentSupplierId: 12, documentSupplierName: 'Поставщик' }),
    }, { signal: expect.any(AbortSignal) });
    expect(within(screen.getByRole('navigation', { name: 'Страницы документов: Платежи поставщику' }))
      .getByRole('button', { name: 'Следующая страница' })).toHaveProperty('disabled', true);
  });

  it('restores the available supplier and payment pages after an outgoing payment clears the old pages', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    const payables = vi.mocked(apiService.getPayablesDashboard);
    payables.mockResolvedValue({
      totalOutstanding: 300, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 1, supplierGroupCount: 1, paymentCount: 1, dueBuckets: [],
      suppliers: [{ groupKey: 'entity:12', supplierName: 'Поставщик', totalOutstanding: 300, overdueOutstanding: 0,
        paymentCount: 1, visiblePaymentCount: 1, caseCount: 0, documentPage: 1,
        outstandingPayments: [{ id: 208, supplierName: 'Поставщик', outstandingAmount: 300, dueDate: '2026-11-18' }] }],
    });
    const view: AccountingOverviewView = {
      selection: { from: '2026-11-01', to: '2026-11-14' }, annualMovements: false, expandedInvoices: {},
      supplierPage: 2, supplierDocuments: { 'entity:12': 3, 'entity:13': 2 }, expandedDebtDocuments: { Expense: ['entity:12'] },
    };
    const changed = vi.fn();
    const onOpenPayment = vi.fn();
    const { rerender } = render(<AccountingOverview {...props} canViewAccounts onOpenPayment={onOpenPayment}
      view={view} onViewChange={changed} />);
    expect(await screen.findByRole('button', { name: 'Платёж № 208' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Страницы поставщиков' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Страницы документов: Платежи поставщику' })).toBeNull();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ ...view, supplierPage: 1, supplierDocuments: { 'entity:13': 2 } });
    rerender(<AccountingOverview {...props} canViewAccounts onOpenPayment={onOpenPayment}
      view={changed.mock.lastCall?.[0]} onViewChange={changed} />);
    expect(payables).toHaveBeenCalledExactlyOnceWith({ includeOutstandingPayments: true, includeUpcomingPaymentAccess: true },
      { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: 'Платёж № 208' }));
    expect(onOpenPayment).toHaveBeenCalledWith(208, 'Expense');
  });

  it.each(['payment', 'invoice', 'fully paid'] as const)('returns from a supplier document to the current supplier page (%s)', async route => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    const supplier = {
      groupKey: 'entity:12', supplierName: 'Поставщик', totalOutstanding: 300, overdueOutstanding: 0,
      paymentCount: 1, visiblePaymentCount: 1, caseCount: 0, documentPage: 1,
      outstandingPayments: [{ id: 208, expenseInvoiceId: 309, supplierName: 'Поставщик', outstandingAmount: 300, dueDate: '2026-11-18' }],
    };
    const remaining = { ...supplier, outstandingPayments: [{ ...supplier.outstandingPayments[0], id: 209 }] };
    const snapshot = { totalOutstanding: 1000, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 6, supplierGroupCount: 6, paymentCount: 6, dueBuckets: [] };
    const payables = vi.mocked(apiService.getPayablesDashboard);
    const fullyPaid = route === 'fully paid';
    payables.mockResolvedValueOnce({ ...snapshot, suppliers: [supplier] }).mockResolvedValueOnce({
      ...snapshot, locatedSupplierPage: fullyPaid ? null : 2, suppliers: fullyPaid
        ? [{ ...remaining, groupKey: 'entity:13', supplierName: 'Другой поставщик' }] : [],
    });
    if (!fullyPaid) payables.mockResolvedValueOnce({ ...snapshot, supplierPage: 2, suppliers: [remaining] });
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView}
          onOpenPayment={() => setOpened(true)} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Платежи поставщику' }));
    fireEvent.click(screen.getByRole('button', { name: route === 'invoice' ? 'Открыть счёт' : 'Платёж № 208' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    if (fullyPaid) {
      expect(await screen.findByText('Другой поставщик')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Платежи поставщику' }).getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Мы должны' }));
    } else {
      expect(await screen.findByRole('button', { name: 'Платёж № 209' })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByText('Поставщик', { exact: true }).closest('li'));
    }
    expect(within(screen.getByRole('navigation', { name: 'Страницы поставщиков' }))
      .getByText(fullyPaid ? 'Страница 1' : 'Страница 2')).toBeTruthy();
    expect(payables.mock.calls.map(([options]) => [options?.locateSupplierGroup, options?.supplierPage]))
      .toEqual([[undefined, undefined], ['entity:12', undefined], ...(!fullyPaid ? [[undefined, 2]] : [])]);
  });

  it('restores valid debtor and invoice pages when paid invoices remove the saved pages', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const receivables = vi.mocked(apiService.getInvoiceReceivables);
    receivables.mockResolvedValue({
      totalOutstanding: 300, overdueOutstanding: 200, invoiceCount: 1, counterpartyCount: 1, debtorPage: 1,
      debtors: [{ groupKey: 'client:8', name: 'Клиент', outstanding: 300, overdueOutstanding: 200, invoiceCount: 1,
        documentPage: 1, invoices: [{ id: 802, number: 'Д-802', date: '2026-11-01', outstandingAmount: 300, overdueOutstanding: 200 }] }],
    });
    const view: AccountingOverviewView = {
      selection: { from: '2026-11-01', to: '2026-11-14' }, annualMovements: false, expandedInvoices: {},
      debtorPage: 2, debtorDocuments: { 'client:8': 3, 'client:9': 2 }, expandedDebtDocuments: { Income: ['client:8'] },
    };
    const changed = vi.fn();
    const { rerender } = render(<AccountingOverview {...props} canViewAccounts view={view} onViewChange={changed} />);
    expect(await screen.findByRole('button', { name: 'Счёт № Д-802' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Страницы должников' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Страницы документов: Счета с остатком' })).toBeNull();
    expect(changed).toHaveBeenCalledExactlyOnceWith({ ...view, debtorPage: 1, debtorDocuments: { 'client:9': 2 } });
    rerender(<AccountingOverview {...props} canViewAccounts view={changed.mock.lastCall?.[0]} onViewChange={changed} />);
    expect(receivables).toHaveBeenCalledExactlyOnceWith({ signal: expect.any(AbortSignal) });
    expect(screen.getByRole('button', { name: 'Счёт № Д-802' })).toBeTruthy();
  });

  it.each([true, false])('handles a debtor missing from the document page (relocated: %s)', async relocated => {
    let moved = false;
    const receivables = vi.mocked(apiService.getInvoiceReceivables);
    receivables.mockImplementation(async options => {
      const debtorPage = options?.debtorPage ?? 1;
      const documentPage = options?.documentPage ?? 1;
      const invoiceId = documentPage === 1 ? 801 : 806;
      const debtor = {
        groupKey: 'client:8', name: 'Клиент 8', outstanding: 6000, invoiceCount: 6, documentPage,
        invoices: [{ id: invoiceId, number: `Д-${invoiceId}`, date: '2026-11-01', outstandingAmount: 1000 }],
      };
      return {
        totalOutstanding: 6000, invoiceCount: 6, counterpartyCount: moved && !relocated ? 0 : 6, debtorPage,
        locatedDebtorPage: moved && relocated ? 2 : null,
        debtors: !moved || (relocated && debtorPage === 2) ? [debtor] : [],
      };
    });

    render(<AccountingOverview {...props} canViewAccounts />);
    fireEvent.click(await screen.findByRole('button', { name: 'Счета с остатком' }));
    expect(screen.getByRole('button', { name: 'Счёт № Д-801' })).toBeTruthy();
    moved = true;
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Страницы документов: Счета с остатком' }))
      .getByRole('button', { name: 'Следующая страница' }));
    const recovery = await screen.findByRole('button', {
      name: relocated ? 'Открыть актуальную страницу' : 'Обновить список контрагентов',
    });
    expect(receivables).toHaveBeenLastCalledWith(expect.objectContaining({
      debtorGroup: 'client:8', locateDebtorGroup: 'client:8', documentPage: 2,
    }));
    expect(screen.queryByText('Доступных документов на этой странице нет.')).toBeNull();
    fireEvent.click(recovery);

    if (relocated) {
      expect(await screen.findByRole('button', { name: 'Счёт № Д-806' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Счета с остатком' }).getAttribute('aria-expanded')).toBe('true');
      expect(receivables).toHaveBeenLastCalledWith(expect.objectContaining({ debtorPage: 2, documentPage: 2 }));
    } else {
      expect(await screen.findByText('Открытых долгов по счетам нет.')).toBeTruthy();
      expect(screen.queryByText('Клиент 8')).toBeNull();
    }
  });

  it.each(['Income', 'Expense'] as const)('refreshes the %s debt group before showing documents from changed totals', async type => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    let refreshed = false;
    const onOpenPayment = vi.fn();
    const onOpenInvoice = vi.fn();
    if (type === 'Income') {
      vi.mocked(apiService.getInvoiceReceivables).mockImplementation(async options => {
        const page = options?.documentPage ?? 1;
        const amount = refreshed || page > 1 ? 5500 : 6000;
        return {
          totalOutstanding: amount, invoiceCount: 6, counterpartyCount: 1, debtorPage: 1,
          debtors: [{ groupKey: 'client:8', name: 'Клиент 8', outstanding: amount, invoiceCount: 6, documentPage: page,
            invoices: [{ id: page === 1 ? 801 : 806, number: page === 1 ? 'Д-801' : 'Д-806',
              date: '2026-11-01', outstandingAmount: 500 }] }],
        };
      });
    } else {
      vi.mocked(apiService.getPayablesDashboard).mockImplementation(async options => {
        const page = options?.documentPage ?? 1;
        const asOfDate = refreshed || page > 1 ? '2026-11-19' : '2026-11-18';
        return {
          asOfDate, totalOutstanding: 6000, overdueOutstanding: 1000, upcomingOutstanding: 0,
          supplierCount: 1, paymentCount: 6, dueBuckets: [], supplierPage: 1,
          suppliers: [{ groupKey: 'entity:12', supplierName: 'Поставщик', totalOutstanding: 6000,
            overdueOutstanding: 1000, paymentCount: 6, visiblePaymentCount: 6, caseCount: 0, documentPage: page,
            outstandingPayments: [{ id: page === 1 ? 801 : 806, supplierName: 'Поставщик',
              dueDate: '2026-11-01', outstandingAmount: 500 }] }],
        };
      });
    }
    render(<AccountingOverview {...props} canViewAccounts onOpenInvoice={onOpenInvoice} onOpenPayment={onOpenPayment} />);
    const label = type === 'Income' ? 'Счета с остатком' : 'Платежи поставщику';
    const secondRow = type === 'Income' ? 'Счёт № Д-806' : 'Платёж № 806';
    fireEvent.click(await screen.findByRole('button', { name: label }));
    const pager = screen.getByRole('navigation', { name: `Страницы документов: ${label}` });
    fireEvent.click(within(pager).getByRole('button', { name: 'Следующая страница' }));
    const refresh = await screen.findByRole('button', { name: 'Обновить задолженность' });
    expect(screen.queryByRole('button', { name: secondRow })).toBeNull();
    expect(screen.queryByRole('navigation', { name: `Страницы документов: ${label}` })).toBeNull();
    refreshed = true;
    fireEvent.click(refresh);
    fireEvent.click(await screen.findByRole('button', { name: secondRow }));
    expect(type === 'Income' ? onOpenInvoice : onOpenPayment).toHaveBeenCalledExactlyOnceWith(806, type);
  });

  it('reopens the same debtor after return when its invoices and ranking have changed', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const debtor = (groupKey: string, id: number) => ({
      groupKey, name: 'Клиент', outstanding: 100, invoiceCount: 1,
      invoices: [{ id, number: `Д-${id}`, date: '2026-11-01', outstandingAmount: 100 }],
    });
    const snapshot = { totalOutstanding: 200, invoiceCount: 2, counterpartyCount: 2 };
    vi.mocked(apiService.getInvoiceReceivables)
      .mockResolvedValueOnce({ ...snapshot, debtors: [debtor('client:10', 71), debtor('client:11', 81)] })
      .mockResolvedValueOnce({ ...snapshot, debtors: [debtor('client:11', 81), debtor('client:10', 72)] });

    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    const toggles = await screen.findAllByRole('button', { name: 'Счета с остатком' });
    fireEvent.click(toggles[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Счёт № Д-71' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    expect(await screen.findByRole('button', { name: 'Счёт № Д-72' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Счёт № Д-81' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Счета с остатком' }).map(button => button.getAttribute('aria-expanded')))
      .toEqual(['false', 'true']);
  });

  it.each([false, true])('finds the open debtor on its new page after returning from a paid invoice (focus moved: %s)', async focusMoved => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const client = { groupKey: 'client:8', name: 'Клиент с оплатой', outstanding: 400, invoiceCount: 1,
      invoices: [{ id: 801, number: 'Д-801', date: '2026-11-01', outstandingAmount: 400 }] };
    const snapshot = { totalOutstanding: 5000, invoiceCount: 6, counterpartyCount: 6 };
    const receivables = vi.mocked(apiService.getInvoiceReceivables);
    let finishDebtorPage!: () => void;
    receivables.mockResolvedValueOnce({ ...snapshot, debtorPage: 1, debtors: [client] })
      .mockResolvedValueOnce({ ...snapshot, debtorPage: 1, locatedDebtorPage: 2, debtors: [] })
      .mockImplementationOnce(() => new Promise(resolve => {
        finishDebtorPage = () => resolve({ ...snapshot, debtorPage: 2, debtors: [{ ...client,
          invoices: [{ ...client.invoices[0], id: 802, number: 'Д-802' }],
        }] });
      }));
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Счета с остатком' }));
    fireEvent.click(screen.getByRole('button', { name: 'Счёт № Д-801' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    await waitFor(() => expect(finishDebtorPage).toBeDefined());
    const otherHeading = screen.getByRole('heading', { name: 'Мы должны' });
    if (focusMoved) otherHeading.focus();
    await act(async () => finishDebtorPage());
    expect(await screen.findByRole('button', { name: 'Счёт № Д-802' })).toBeTruthy();
    expect(document.activeElement).toBe(focusMoved ? otherHeading : screen.getByText('Клиент с оплатой').closest('li'));
    expect(within(screen.getByRole('navigation', { name: 'Страницы должников' })).getByText('Страница 2')).toBeTruthy();
    expect(receivables.mock.calls.map(([options]) => [options?.locateDebtorGroup, options?.debtorPage]))
      .toEqual([[undefined, undefined], ['client:8', undefined], [undefined, 2]]);
  });

  it('shows invoice and act workflow counts with labels used in the document cards', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      total: empty, pending: empty, paid: empty, overdue: empty,
      byWorkflowStatus: [{ status: 'OnApproval', count: 7 }],
    });
    vi.mocked(apiService.getAccountsRegistry).mockResolvedValue({
      total: 2, items: [], page: 1, pageSize: 1,
      summary: { total: empty, pending: empty, paid: empty, overdue: empty, cancelled: empty },
      byWorkflowStatus: [{ status: 'OnApproval', count: 2 }],
    });
    vi.mocked(apiService.getActsSummary).mockResolvedValue({
      created: { amount: 300, count: 1 }, transferred: empty, signed: { amount: 600, count: 2 },
      terminated: { amount: 200, count: 1 }, totalAmount: 1100, totalCount: 4,
      byWorkflowStatus: [{ status: 'Signed', count: 3 }, { status: null, count: 1 }],
    });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const onOpenActJournal = vi.fn();
    const onOpenInvoiceJournal = vi.fn();
    const onViewChange = vi.fn();
    const overview = render(<AccountingOverview {...props} canViewAccounts canViewActs onOpenActJournal={onOpenActJournal}
      onOpenInvoiceJournal={onOpenInvoiceJournal} onViewChange={onViewChange} />);

    const statuses = within(screen.getByRole('heading', { name: 'Статусы документов за период' }).closest('section')!);
    const invoiceDetails = statuses.getByText('Статусы доходных счетов').closest('details')!;
    expect(apiService.getAccountsRegistry).not.toHaveBeenCalled();
    invoiceDetails.open = true;
    fireEvent(invoiceDetails, new Event('toggle'));
    const savedView = onViewChange.mock.lastCall?.[0];
    expect(savedView.expandedWorkflow).toEqual({ Income: true });
    overview.rerender(<AccountingOverview {...props} canViewAccounts canViewActs onOpenActJournal={onOpenActJournal}
      onOpenInvoiceJournal={onOpenInvoiceJournal} view={savedView} onViewChange={onViewChange} />);
    const invoice = within(invoiceDetails);
    const status = await invoice.findByText('На согласовании');
    expect(status.closest('dt')?.nextElementSibling?.textContent).toMatch(/^2\s+\(100\s*%\)$/);
    expect(apiService.getAccountsRegistry).toHaveBeenCalledWith(
      { from: '2026-11-01', to: '2026-11-13', type: 'Income', workflowCountsOnly: true, pageSize: 1 },
      { signal: expect.any(AbortSignal) },
    );
    fireEvent.click(status);
    expect(onOpenInvoiceJournal).toHaveBeenLastCalledWith('Income', { from: '2026-11-01', to: '2026-11-13', workflowStatus: 'OnApproval' });
    const act = within((await statuses.findByText('Статусы актов')).closest('details')!);
    expect((await act.findByText('Подписан клиентом')).closest('dt')?.nextElementSibling?.textContent).toMatch(/^3\s+\(75\s*%\)$/);
    expect(act.getByText('Статус не распознан').nextElementSibling?.textContent).toMatch(/^1\s+\(25\s*%\)$/);
    fireEvent.click(act.getByText('Подписан клиентом'));
    expect(onOpenActJournal).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13', workflowStatus: 'Signed' });
    const actTotals = within(screen.getByRole('heading', { name: 'Акты за период' }).closest('section')!);
    expect(actTotals.queryByRole('button', { name: /Открыть переданные акты/ })).toBeNull();
    fireEvent.click(actTotals.getByRole('button', { name: 'Открыть подписанные акты · 2' }));
    expect(onOpenActJournal).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13', status: 'Signed' });
    fireEvent.click(actTotals.getByRole('button', { name: 'Открыть созданные акты · 1' }));
    expect(onOpenActJournal).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13', status: 'Created' });
    fireEvent.click(actTotals.getByRole('button', { name: 'Открыть расторгнутые акты · 1' }));
    expect(onOpenActJournal).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13', status: 'Terminated' });
    fireEvent.click(screen.getByRole('button', { name: 'Открыть акты' }));
    expect(onOpenActJournal).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '2026-11-13' });
    overview.unmount();

    vi.mocked(apiService.getAccountsRegistry).mockClear();
    render(<AccountingOverview {...props} canViewAccounts canViewActs view={savedView} />);
    const restoredIncome = (await screen.findByText('Статусы доходных счетов')).closest('details')!;
    expect(restoredIncome.open).toBe(true);
    expect(screen.getByText('Статусы расходных счетов').closest('details')?.open).toBe(false);
    expect(await within(restoredIncome).findByText('На согласовании')).toBeTruthy();
    expect(apiService.getAccountsRegistry).toHaveBeenCalledExactlyOnceWith(
      { from: '2026-11-01', to: '2026-11-13', type: 'Income', workflowCountsOnly: true, pageSize: 1 },
      { signal: expect.any(AbortSignal) },
    );
  });

  it('shows only authorized document status groups and never draws percentages for an empty period', async () => {
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getActsSummary).mockResolvedValue({
      created: empty, transferred: empty, signed: empty, terminated: empty, totalAmount: 0, totalCount: 0, byWorkflowStatus: [],
    });
    const view = render(<AccountingOverview {...props} canViewActs />);
    const statuses = within(screen.getByRole('heading', { name: 'Статусы документов за период' }).closest('section')!);
    const actDetails = (await statuses.findByText('Статусы актов')).closest('details')!;
    actDetails.open = true;
    expect(await within(actDetails).findByText('За выбранный период документов нет.')).toBeTruthy();
    expect(statuses.queryByText(/%/)).toBeNull();
    expect(statuses.queryByText('Статусы доходных счетов')).toBeNull();
    expect(apiService.getAccountsRegistry).not.toHaveBeenCalled();

    view.rerender(<AccountingOverview {...props} />);
    expect(screen.queryByRole('heading', { name: 'Статусы документов за период' })).toBeNull();
  });

  it('keeps the restored act status group open and retries its shared summary for the same period', async () => {
    const empty = { amount: 0, count: 0 };
    const signed = { amount: 500, count: 2 };
    const invoiceSummary = vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      total: empty, pending: empty, paid: empty, overdue: empty,
    });
    const payables = vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0,
      paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const actSummary = vi.mocked(apiService.getActsSummary)
      .mockRejectedValueOnce(new Error('Сводка временно недоступна.'))
      .mockResolvedValueOnce({
        created: empty, transferred: empty, signed, terminated: empty, totalAmount: 500, totalCount: 2,
        byWorkflowStatus: [{ status: 'Signed', count: 2 }],
      });
    const onOpenActJournal = vi.fn();
    render(<AccountingOverview {...props} canViewAccounts canViewActs onOpenActJournal={onOpenActJournal}
      view={{ selection: { from: '2026-10-01', to: '2026-10-31' },
        annualMovements: false, expandedInvoices: {}, expandedWorkflow: { Acts: true } }} />);

    const details = screen.getByText('Статусы актов').closest('details')!;
    const group = within(details);
    expect(details.open).toBe(true);
    expect((await group.findByRole('alert')).textContent).toBe('Сводка временно недоступна.');
    fireEvent.click(group.getByRole('button', { name: 'Повторить загрузку статусов актов' }));
    expect(details.open).toBe(true);
    expect(group.getByRole('status').textContent).toBe('Загрузка статусов актов…');
    fireEvent.click(await group.findByRole('button', { name: 'Подписан клиентом' }));
    expect(onOpenActJournal).toHaveBeenCalledExactlyOnceWith({ from: '2026-10-01', to: '2026-10-31', workflowStatus: 'Signed' });
    expect(await screen.findByRole('button', { name: 'Открыть акты' })).toBeTruthy();
    expect(actSummary.mock.calls.map(([period]) => period)).toEqual([
      { from: '2026-10-01', to: '2026-10-31' }, { from: '2026-10-01', to: '2026-10-31' },
    ]);
    expect(invoiceSummary).toHaveBeenCalledTimes(2);
    expect(payables).toHaveBeenCalledTimes(1);
    expect(apiService.getAccountsRegistry).not.toHaveBeenCalled();
  });

  it('loads only the expanded invoice lists and opens the selected document in the matching journal', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    vi.mocked(apiService.getInvoices).mockImplementation(async params => {
      const income = params?.type === 'Income';
      return invoicePage(income ? 7 : 1, 1, {
        id: income ? 17 : 48, number: income ? 'Д-17' : 'Р-48',
        date: '2026-11-12', createdAt: '2026-11-12', amount: 1250,
        type: params?.type ?? 'Income', status: 'Pending', isPaid: false,
        ...(income ? { clientName: 'Клиент' } : { expenseLegalEntityName: 'Поставщик' }),
      });
    });
    render(<AccountingOverview {...props} canViewAccounts />);

    const income = within((await screen.findByRole('heading', { name: 'Доходные счета за период' })).closest('section')!);
    const expense = within(screen.getByRole('heading', { name: 'Расходные счета за период' }).closest('section')!);
    const incomeToggle = await income.findByText('Последние доходные счета');
    const expenseToggle = await expense.findByText('Последние расходные счета');
    expect(apiService.getInvoices).not.toHaveBeenCalled();

    fireEvent.click(incomeToggle);
    const incomeInvoice = await income.findByRole('button', { name: 'Счёт № Д-17' });
    const incomeRow = within(incomeInvoice.closest('li')!);
    expect(incomeRow.getByText('12.11.2026').getAttribute('datetime')).toBe('2026-11-12');
    expect(incomeRow.getByText(/Клиент/)).toBeTruthy();
    expect(income.getByText('Показано 5 из 7 счетов.')).toBeTruthy();
    expect(apiService.getInvoices).toHaveBeenCalledExactlyOnceWith(
      { from: '2026-11-01', to: '2026-11-13', type: 'Income', page: 1, pageSize: 5, sortBy: 'date', sortDir: 'desc' },
      { signal: expect.any(AbortSignal) },
    );
    fireEvent.click(incomeInvoice);
    expect(props.onOpenInvoice).toHaveBeenLastCalledWith(17, 'Income');

    fireEvent.click(expenseToggle);
    const expenseInvoice = await expense.findByRole('button', { name: 'Счёт № Р-48' });
    expect(expense.getByText('12.11.2026').getAttribute('datetime')).toBe('2026-11-12');
    expect(expense.getByText(/Поставщик/)).toBeTruthy();
    expect(expense.getByText(/^1 250 ₽$/)).toBeTruthy();
    fireEvent.click(expenseInvoice);
    expect(props.onOpenInvoice).toHaveBeenLastCalledWith(48, 'Expense');

    const expenseRequest = vi.mocked(apiService.getInvoices).mock.calls[1][1]?.signal;
    fireEvent.click(expenseToggle);
    await waitFor(() => expect(expenseRequest?.aborted).toBe(true));
    expect(expense.queryByRole('button', { name: 'Счёт № Р-48' })).toBeNull();
    expect(income.getByRole('button', { name: 'Счёт № Д-17' })).toBeTruthy();
  });

  it('remembers the valid outstanding invoice pages for both directions after payment', async () => {
    const empty = { amount: 0, count: 0 };
    const summary = { total: empty, pending: empty, paid: empty, overdue: empty };
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0,
      supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    const initialView: AccountingOverviewView = {
      selection: { from: '2026-11-01', to: '2026-11-13' },
      annualMovements: false,
      expandedInvoices: {},
      expandedOutstandingInvoices: { Income: true, Expense: true },
      outstandingInvoicePages: { from: '2026-11-01', to: '2026-11-13', pages: { Income: 2, Expense: 2 } },
    };
    let paid = false;
    vi.mocked(apiService.getInvoicesSummary).mockImplementation(async () =>
      ({ ...summary, outstandingInvoiceCount: paid ? 5 : 6 }));
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockImplementation(async query => {
      const type = query?.type ?? 'Income';
      const page = paid || query?.to === '2026-11-12' ? 1 : query?.page ?? 1;
      const id = (type === 'Income' ? 100 : 200) + page;
      return invoicePage(paid ? 5 : 6, page, {
        id, number: String(id), date: '2026-11-12', createdAt: '2026-11-12',
        type, amount: 150, outstandingAmount: 100, status: 'Pending', isPaid: false,
      });
    });

    function OverviewRoute() {
      const [view, setView] = useState(initialView);
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => { paid = true; setOpened(false); }}>Оплатить и вернуться</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    fireEvent.click(await screen.findByRole('button', { name: 'Счёт № 102' }));
    expect(invoices).toHaveBeenCalledWith(expect.objectContaining({ type: 'Expense', page: 2, outstandingOnly: true }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Оплатить и вернуться' }));
    await waitFor(() => {
      for (const type of ['Income', 'Expense']) {
        expect(invoices).toHaveBeenCalledWith(expect.objectContaining({
          type, page: 1, outstandingOnly: true, from: '2026-11-01', to: '2026-11-13',
        }), expect.anything());
      }
    });
    expect(screen.queryByRole('button', { name: 'Счёт № 102' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Счёт № 201' }));
    invoices.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Оплатить и вернуться' }));
    await screen.findByRole('button', { name: 'Счёт № 101' });
    await screen.findByRole('button', { name: 'Счёт № 201' });
    expect(invoices.mock.calls.map(([query]) => [query?.type, query?.page]).sort())
      .toEqual([['Expense', 1], ['Income', 1]]);
    invoices.mockClear();
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-11-12' } });
    await screen.findByRole('button', { name: 'Счёт № 101' });
    await screen.findByRole('button', { name: 'Счёт № 201' });
    expect(invoices.mock.calls.map(([query]) => [query?.type, query?.page, query?.to]).sort())
      .toEqual([['Expense', 1, '2026-11-12'], ['Income', 1, '2026-11-12']]);
  });

  it.each(['direction', 'period', 'page', 'duplicate', 'truncated', 'empty'] as const)('rejects an unconfirmed page of recent invoices (%s)', async mismatch => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({
      total: { amount: 1250, count: 2 }, pending: empty, paid: empty, overdue: empty,
    });
    const invoice: Invoice = { id: 17, number: 'Д-17', date: '2026-11-12', createdAt: '2026-11-12',
      amount: 1250, type: 'Income', status: 'Pending', isPaid: false };
    const correct = invoicePage(6, 1, invoice);
    const invalid = {
      direction: { ...correct, items: [{ ...invoice, type: 'Expense' as const }, ...correct.items.slice(1)] },
      period: { ...correct, items: [{ ...invoice, date: '2026-11-14' }, ...correct.items.slice(1)] },
      page: { ...correct, page: 2 },
      duplicate: { ...correct, items: [invoice, invoice, ...correct.items.slice(2)] },
      truncated: { ...correct, items: correct.items.slice(0, 4) },
      empty: { ...correct, items: [] },
    }[mismatch];
    const invoices = vi.mocked(apiService.getInvoices).mockResolvedValueOnce(invalid).mockResolvedValueOnce(correct);
    render(<AccountingOverview {...props} canViewAccounts />);
    fireEvent.click(await screen.findByText('Последние доходные счета'));
    const income = within(screen.getByRole('heading', { name: 'Доходные счета за период' }).closest('section')!);
    const retry = await income.findByRole('button', { name: 'Повторить загрузку счетов' });
    expect(income.getByRole('alert').textContent).toContain('Не удалось подтвердить список счетов за выбранный период.');
    expect(income.queryByRole('button', { name: 'Счёт № Д-17' })).toBeNull();
    const issued = (await income.findByText('Выставлено счетов')).nextElementSibling as HTMLElement;
    expect(within(issued).getByText(/^1 250 ₽$/)).toBeTruthy();
    fireEvent.click(retry);
    const open = await income.findByRole('button', { name: 'Счёт № Д-17' });
    expect(invoices.mock.calls.map(([query]) => [query?.type, query?.to, query?.page])).toEqual([
      ['Income', '2026-11-13', 1], ['Income', '2026-11-13', 1],
    ]);
    fireEvent.click(open);
    expect(props.onOpenInvoice).toHaveBeenCalledWith(17, 'Income');
  });

  it.each(['invoice', 'user selection'] as const)(
    'restores the invoice page and preserves the correct focus after returning (%s)', async focus => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const empty = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: empty, pending: empty, paid: empty, overdue: empty });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    let failNextPage = true;
    vi.mocked(apiService.getInvoices).mockImplementation(async query => {
      const page = query?.page ?? 1;
      if (page === 2 && failNextPage) {
        failNextPage = false;
        throw new Error('Счета временно недоступны.');
      }
      const id = page === 1 ? 17 : 23;
      return invoicePage(6, page, {
        id, number: `Д-${id}`, date: '2026-10-12', createdAt: '2026-10-12', amount: 1250,
        type: 'Income', status: 'Pending', isPaid: false,
      });
    });
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-31' } });
    fireEvent.click(await screen.findByText('Последние доходные счета'));
    await screen.findByRole('button', { name: 'Счёт № Д-17' });
    const pagination = within(screen.getByRole('navigation', { name: 'Страницы доходных счетов' }));
    fireEvent.click(pagination.getByRole('button', { name: 'Следующая страница' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку счетов' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Счёт № Д-23' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    const periodStart = screen.getByLabelText('Начало периода');
    if (focus === 'user selection') periodStart.focus();
    expect(periodStart).toHaveProperty('value', '2026-10-01');
    expect(screen.getByLabelText('Конец периода')).toHaveProperty('value', '2026-10-31');
    const restoredInvoice = await screen.findByRole('button', { name: 'Счёт № Д-23' });
    expect(document.activeElement).toBe(focus === 'invoice' ? restoredInvoice : periodStart);
    fireEvent.change(screen.getByLabelText('Конец периода'), { target: { value: '2026-10-30' } });
    expect(await screen.findByRole('button', { name: 'Счёт № Д-17' })).toBeTruthy();
    expect(vi.mocked(apiService.getInvoices).mock.calls.map(([query]) => [query?.type, query?.page, query?.to])).toEqual([
      ['Income', 1, '2026-10-31'], ['Income', 2, '2026-10-31'], ['Income', 2, '2026-10-31'],
      ['Income', 2, '2026-10-31'], ['Income', 1, '2026-10-30'],
    ]);
  });

  it('remembers the available recent invoice page after a document leaves the period', async () => {
    vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
    const totals = { amount: 0, count: 0 };
    vi.mocked(apiService.getInvoicesSummary).mockResolvedValue({ total: totals, pending: totals, paid: totals, overdue: totals });
    vi.mocked(apiService.getPayablesDashboard).mockResolvedValue({
      totalOutstanding: 0, overdueOutstanding: 0, upcomingOutstanding: 0, supplierCount: 0, paymentCount: 0, dueBuckets: [], suppliers: [],
    });
    let total = 6;
    vi.mocked(apiService.getInvoices).mockImplementation(async query => {
      const page = Math.min(query?.page ?? 1, Math.ceil(total / 5));
      const id = page === 1 ? 17 : 23;
      return invoicePage(total, page, {
        id, number: `Д-${id}`, date: '2026-11-12', createdAt: '2026-11-12', amount: 1250,
        type: 'Income', status: 'Pending', isPaid: false,
      });
    });
    function OverviewRoute() {
      const [view, setView] = useState<AccountingOverviewView>();
      const [opened, setOpened] = useState(false);
      return opened ? <button type="button" onClick={() => setOpened(false)}>Вернуться в обзор</button>
        : <AccountingOverview {...props} canViewAccounts view={view} onViewChange={setView} onOpenInvoice={() => setOpened(true)} />;
    }
    render(<OverviewRoute />);
    fireEvent.click(await screen.findByText('Последние доходные счета'));
    await screen.findByRole('button', { name: 'Счёт № Д-17' });
    const pagination = within(screen.getByRole('navigation', { name: 'Страницы доходных счетов' }));
    fireEvent.click(pagination.getByRole('button', { name: 'Следующая страница' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Счёт № Д-23' }));

    total = 5;
    const callsBeforeReturn = vi.mocked(apiService.getInvoices).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    await waitFor(() => expect(vi.mocked(apiService.getInvoices).mock.calls.slice(callsBeforeReturn)
      .map(([query]) => query?.page)).toEqual([2, 1]));
    const previousInvoice = await screen.findByRole('button', { name: 'Счёт № Д-17' });
    expect(document.activeElement).toBe(screen.getByText('Последние доходные счета'));
    fireEvent.click(previousInvoice);
    const readCount = vi.mocked(apiService.getInvoices).mock.calls.length;

    total = 6;
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться в обзор' }));
    expect(await screen.findByRole('button', { name: 'Счёт № Д-17' })).toBeTruthy();
    expect(vi.mocked(apiService.getInvoices).mock.calls.slice(readCount)).toEqual([
      [expect.objectContaining({ type: 'Income', page: 1 }), expect.anything()],
    ]);
  });

  it('loads annual totals for the chosen company and ignores a superseded response', async () => {
    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([
      { id: 4, shortName: 'Первая компания', isDefault: false, branches: [] },
      { id: 8, shortName: 'Основная компания', isDefault: true, branches: [] },
    ]);
    type Book = Awaited<ReturnType<typeof apiService.getTaxRegisterBook>>;
    const book = (id: number, year: number, isClosed: boolean, page = 1, pageSize = 1): Book => ({
      legalEntityId: id, year, isClosed, totals: { income: 10, expense: 3, taxBase: 7, entries: 11 },
      entries: [{ id: page, legalEntityId: id, operationDate: `${year}-01-03`, direction: 'Expense',
        type: 'Correction', status: 'Approved', sign: -1, amount: 5, documentRef: `Документ компании ${id}, страница ${page}`,
        category: 'Услуги банка', correctsEntryId: 44 },
      ...(page === 1 && pageSize > 1 ? [{
        id: 101, legalEntityId: id, operationDate: `${year}-01-04`, direction: 'Income',
        type: 'Income', status: 'Approved', sign: 1, amount: 10, bankStatementOperationId: 77,
      } satisfies Book['entries'][number]] : [])],
      page, pageSize,
    });
    let finish: (value: Book) => void = () => {};
    vi.mocked(apiService.getTaxRegisterBook)
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockImplementation(async (id, year, page, pageSize) => book(id, year, true, page, pageSize));
    let savedView: AccountingOverviewView | undefined;
    function OverviewWithSavedView() {
      const [view, setView] = useState(savedView);
      return <AccountingOverview {...props} canViewTaxRegister view={view}
        onViewChange={next => { savedView = next; setView(next); }} />;
    }
    const renderOverview = () => render(<OverviewWithSavedView />);
    const overview = renderOverview();

    const company = await screen.findByLabelText('Компания');
    await waitFor(() => expect(apiService.getTaxRegisterBook).toHaveBeenCalledWith(8, expect.any(Number), 1, 1, expect.any(Object)));
    const [id, year, , , options] = vi.mocked(apiService.getTaxRegisterBook).mock.calls[0];
    fireEvent.change(company, { target: { value: '4' } });
    expect(await screen.findByText('Закрыт')).toBeTruthy();
    expect(screen.getByText('Разница между доходами и расходами')).toBeTruthy();
    expect(screen.getByText(/Суммы начисленных налогов и сроки уплаты в регистре не отражаются/)).toBeTruthy();
    expect(options?.signal?.aborted).toBe(true);
    finish(book(id, year, false));
    fireEvent.change(screen.getByLabelText('Год налогового регистра'), { target: { value: '2025' } });
    await waitFor(() => expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(4, 2025, 1, 1, expect.any(Object)));
    expect(await screen.findByText(/утверждённых записей за 2025 год/)).toBeTruthy();
    expect(screen.queryByText('Открыт')).toBeNull();
    expect(screen.queryByText('Документ компании 4, страница 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Показать записи регистра' }));
    const entry = await screen.findByRole('cell', { name: /Документ компании 4, страница 1/ });
    const row = within(entry.closest('tr')!);
    expect(row.getByText('03.01.2025')).toBeTruthy();
    expect(row.getByText('Расход (корректировка)')).toBeTruthy();
    expect(row.getByText('Исправляет запись №44')).toBeTruthy();
    expect(row.getByRole('cell', { name: 'Услуги банка' })).toBeTruthy();
    expect(screen.getByText('Операция выписки №77').closest('tr')?.textContent).toContain('Запись №101');
    expect(row.getByText(/-5/)).toBeTruthy();
    expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(4, 2025, 1, 10, expect.any(Object));
    const pages = within(screen.getByRole('navigation', { name: 'Страницы налогового регистра' }));
    fireEvent.click(pages.getByRole('button', { name: 'Следующая страница' }));
    expect(await screen.findByRole('cell', { name: /Документ компании 4, страница 2/ })).toBeTruthy();
    expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(4, 2025, 2, 10, expect.any(Object));
    overview.unmount();
    const returned = renderOverview();
    expect(await screen.findByRole('cell', { name: /Документ компании 4, страница 2/ })).toBeTruthy();
    expect(screen.getByLabelText('Компания')).toHaveProperty('value', '4');
    expect(screen.getByLabelText('Год налогового регистра')).toHaveProperty('value', '2025');
    expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(4, 2025, 2, 10, expect.any(Object));
    returned.unmount();

    // The saved page no longer exists. Totals and rows are still scoped to the chosen book.
    vi.mocked(apiService.getTaxRegisterBook).mockImplementation(async (id, year, page, pageSize) => {
      const response = book(id, year, true, page, pageSize);
      return { ...response, totals: { ...response.totals, entries: 10 }, entries: page === 1 ? response.entries : [] };
    });
    const recovered = renderOverview();
    expect(await screen.findByRole('cell', { name: /Документ компании 4, страница 1/ })).toBeTruthy();
    expect(savedView?.taxRegister).toEqual({ companyId: 4, year: '2025', expanded: true, page: 1 });
    expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(4, 2025, 1, 10, expect.any(Object));
    recovered.unmount();

    vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([
      { id: 8, shortName: 'Основная компания', isDefault: true, branches: [] },
    ]);
    renderOverview();
    expect(screen.queryByText('Документ компании 4, страница 2')).toBeNull();
    expect(await screen.findByRole('cell', { name: /Документ компании 8, страница 1/ })).toBeTruthy();
    expect(apiService.getTaxRegisterBook).toHaveBeenLastCalledWith(8, 2025, 1, 10, expect.any(Object));
  });

  it('exports the confirmed company and year, ignoring files from a prior selection or login', async () => {
    const session = documentCopyTestSession();
    try {
      vi.mocked(apiService.getOwnCompanyOptions).mockResolvedValue([
        { id: 4, shortName: 'Первая компания', isDefault: true, branches: [] },
        { id: 8, shortName: 'Вторая компания', isDefault: false, branches: [] },
      ]);
      vi.mocked(apiService.getTaxRegisterBook).mockImplementation(async (legalEntityId, year, page = 1, pageSize = 100) => ({
        legalEntityId, year, page, pageSize, isClosed: true, totals: { income: 0, expense: 0, taxBase: 0, entries: 0 }, entries: [],
      }));
      let finishOldExport!: (blob: Blob) => void;
      let finishPreviousLoginExport!: (blob: Blob) => void;
      const xlsx = new Blob(['xlsx']);
      vi.mocked(apiService.downloadTaxRegisterExport)
        .mockImplementationOnce(() => new Promise(resolve => { finishOldExport = resolve; }))
        .mockRejectedValueOnce(new Error('Выгрузка временно недоступна'))
        .mockResolvedValueOnce(xlsx)
        .mockImplementationOnce(() => new Promise(resolve => { finishPreviousLoginExport = resolve; }));
      function OverviewWithSelection() {
        const [view, setView] = useState<AccountingOverviewView>();
        return <AccountingOverview {...props} canViewTaxRegister view={view} onViewChange={setView} />;
      }
      render(<OverviewWithSelection />);
      await screen.findByRole('button', { name: 'Выгрузить CSV' });
      fireEvent.change(screen.getByLabelText('Год налогового регистра'), { target: { value: '2025' } });
      fireEvent.click(await screen.findByRole('button', { name: 'Выгрузить CSV' }));
      const xlsxButton = screen.getByRole('button', { name: 'Выгрузить XLSX' });
      expect(xlsxButton).toHaveProperty('disabled', true);
      fireEvent.click(xlsxButton);
      expect(apiService.downloadTaxRegisterExport).toHaveBeenCalledExactlyOnceWith(4, 2025, 'csv');

      fireEvent.change(screen.getByLabelText('Компания'), { target: { value: '8' } });
      await act(async () => finishOldExport(new Blob(['old company'])));
      expect(downloadBlob).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole('button', { name: 'Выгрузить XLSX' }));
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Выгрузка временно недоступна');
      fireEvent.click(screen.getByRole('button', { name: 'Выгрузить XLSX' }));
      await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(xlsx, 'kudir-2025.xlsx'));
      expect(apiService.downloadTaxRegisterExport).toHaveBeenLastCalledWith(8, 2025, 'xlsx');
      expect(screen.queryByRole('alert')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Выгрузить CSV' }));
      session.replace();
      await act(async () => finishPreviousLoginExport(new Blob(['old login'])));
      expect(downloadBlob).toHaveBeenCalledTimes(1);
    } finally {
      session.restore();
    }
  });
});
