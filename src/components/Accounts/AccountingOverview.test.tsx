import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AccountingOverview from './AccountingOverview';
import { apiService } from '../../services/api';

vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Europe/Moscow' }));
vi.mock('../../services/api', () => ({
  apiService: {
    getMoneyOperationsPaged: vi.fn(),
    getMoneyOperationDailyBalances: vi.fn(),
    getInvoicesSummary: vi.fn(),
    getPayablesDashboard: vi.fn(),
    getActsSummary: vi.fn(),
    getContracts: vi.fn(),
  },
}));

const props = {
  canViewMoney: false,
  canViewAccounts: false,
  canViewActs: false,
  canViewContracts: false,
  onNavigate: vi.fn(),
};

describe('AccountingOverview', () => {
  beforeEach(() => vi.resetAllMocks());

  it('loads only authorized sections and opens the matching journal', async () => {
    vi.mocked(apiService.getContracts).mockResolvedValue({ items: [], total: 4, page: 1, pageSize: 1 });
    render(<AccountingOverview {...props} canViewContracts />);

    expect(await screen.findByText('4')).toBeTruthy();
    expect(apiService.getMoneyOperationsPaged).not.toHaveBeenCalled();
    expect(apiService.getMoneyOperationDailyBalances).not.toHaveBeenCalled();
    expect(apiService.getInvoicesSummary).not.toHaveBeenCalled();
    expect(apiService.getPayablesDashboard).not.toHaveBeenCalled();
    expect(apiService.getActsSummary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть договоры' }));
    expect(props.onNavigate).toHaveBeenCalledWith('contracts');
  });

  it('keeps unrelated panels usable when one request fails and never displays mixed-currency totals', async () => {
    vi.mocked(apiService.getMoneyOperationsPaged).mockResolvedValue({
      items: [], total: 2, page: 1, pageSize: 5,
      summary: {
        startBalance: null, income: null, expense: null, endBalance: null,
        currencyStatus: 'mixed', incomeCount: 1, expenseCount: 1, bySource: [],
      },
    });
    vi.mocked(apiService.getMoneyOperationDailyBalances).mockRejectedValue(new Error('График недоступен'));
    render(<AccountingOverview {...props} canViewMoney />);

    expect(await screen.findByText(/Общие суммы недоступны/)).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(4);
    expect((await screen.findByRole('alert')).textContent).toContain('График недоступен');
    expect(screen.getByRole('button', { name: 'Открыть журнал операций' })).toBeTruthy();
  });

  it('aborts old period requests and rejects an inverted date range', async () => {
    vi.mocked(apiService.getContracts).mockImplementation(() => new Promise(() => {}));
    render(<AccountingOverview {...props} canViewContracts />);
    await waitFor(() => expect(apiService.getContracts).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getContracts).mock.calls[0][1]?.signal;
    fireEvent.change(screen.getByLabelText('Начало периода'), { target: { value: '9999-01-01' } });

    expect(screen.getByRole('alert').textContent).toContain('Начало периода должно быть не позже окончания');
    expect(signal?.aborted).toBe(true);
    expect(apiService.getContracts).toHaveBeenCalledTimes(1);
  });
});
