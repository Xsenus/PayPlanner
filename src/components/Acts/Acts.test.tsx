import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Acts } from './Acts';
import type { Act } from '../../types';
import { getDocumentCreationScope, setPendingDocumentCreation } from '../../utils/documentCreationRecovery';

const { getInvoices, getActCreationResult, readFilters, rows } = vi.hoisted(() => ({
  getInvoices: vi.fn(), getActCreationResult: vi.fn(), readFilters: vi.fn(), rows: [] as Act[],
}));

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 701 } }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({}) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({}) }));
vi.mock('../../hooks/useTranslation', () => ({ useTranslation: () => ({ t: () => undefined }) }));
vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => ({ acts: { canView: true }, accounts: { canView: true }, clients: { canView: false } }),
}));
vi.mock('../../hooks/useDocumentStatusSettings', () => ({ useDocumentStatusSettings: () => null }));
vi.mock('../DateRange/DatePeriodPicker', () => ({ DatePeriodPicker: () => null }));
vi.mock('../../hooks/useActs', () => ({
  useActs: (filters: unknown) => {
    readFilters(filters);
    return { acts: rows, pagination: { total: rows.length, pageSize: 20 } };
  },
}));
vi.mock('../../services/api', () => ({ apiService: { getInvoices, getActCreationResult } }));

it('opens the saved invoice ID and keeps an unlinked invoice number as text', () => {
  const common = { number: '1', amount: 100, status: 'Created', invoiceNumber: '17', createdAt: '2027-12-31T10:00:00Z' } as const;
  rows.push(
    { ...common, id: 1, date: '2027-12-31', invoiceId: 431 },
    { ...common, id: 2, date: '2028-01-01', invoiceId: null },
  );
  const openInvoice = vi.fn();
  render(<Acts onOpenInvoiceEditor={openInvoice} />);

  const linked = screen.getByText('31.12.2027').closest('tr')!;
  fireEvent.click(within(linked).getByRole('button', { name: '17' }));
  expect(openInvoice).toHaveBeenCalledExactlyOnceWith(431, undefined);

  const historical = screen.getByText('01.01.2028').closest('tr')!;
  expect(within(historical).getByText('17')).toBeTruthy();
  expect(within(historical).getByText('Связь со счётом не указана')).toBeTruthy();
  expect(within(historical).queryByRole('button', { name: '17' })).toBeNull();
  expect(getInvoices).not.toHaveBeenCalled();
});

it('uses the accounting status and restores the journal filters after visiting an act', () => {
  const overviewPeriod = { from: '2026-11-01', to: '2026-11-13', status: 'Transferred' as const };
  const first = render(<Acts overviewPeriod={overviewPeriod} />);
  expect(readFilters).toHaveBeenLastCalledWith(expect.objectContaining({
    from: '2026-11-01', to: '2026-11-13', status: 'Transferred', workflowStatus: undefined,
  }));
  first.unmount();

  render(<Acts overviewPeriod={overviewPeriod} initialPosition={{
    period: { mode: 'custom', from: '2026-11-02', to: '2026-11-10' },
    statusFilter: 'Signed', workflowStatusFilter: 'Signed', typeFilter: 'All', search: '',
    sortState: { key: 'date', direction: 'desc' }, page: 1,
  }} />);
  expect(readFilters).toHaveBeenLastCalledWith(expect.objectContaining({
    from: '2026-11-02', to: '2026-11-10', status: 'Signed', workflowStatus: 'Signed',
  }));
});

it('keeps an unresolved act in the journal until it can open the confirmed act', async () => {
  const requestId = '7d7841ac-ef92-4f4a-bbf9-463d5a57f2ef';
  localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: '701' }))}.signature`);
  localStorage.setItem('pp.auth-session-epoch.v1', 'act-recovery-test');
  const scope = getDocumentCreationScope('act');
  setPendingDocumentCreation(scope, requestId, true);
  getActCreationResult.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ id: 44 });
  const openAct = vi.fn();
  try {
    render(<Acts onOpenAct={openAct} />);
    const recover = screen.getByRole('button', { name: 'Проверить сохранение акта' });
    fireEvent.click(recover);
    expect(await screen.findByText('Сохранение пока не подтверждено. Результат можно проверить ещё раз.')).toBeTruthy();
    expect(openAct).not.toHaveBeenCalled();
    fireEvent.click(recover);
    await waitFor(() => expect(openAct).toHaveBeenCalledExactlyOnceWith(44, undefined));
    expect(getActCreationResult.mock.calls).toEqual([[requestId], [requestId]]);
    expect(screen.queryByRole('button', { name: 'Проверить сохранение акта' })).toBeNull();
  } finally {
    setPendingDocumentCreation(scope, requestId, false);
    localStorage.removeItem('pp_token');
    localStorage.removeItem('pp.auth-session-epoch.v1');
  }
});
