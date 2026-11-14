import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Acts } from './Acts';
import type { Act } from '../../types';

const { getInvoices, rows } = vi.hoisted(() => ({ getInvoices: vi.fn(), rows: [] as Act[] }));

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
  useActs: () => ({ acts: rows, pagination: { total: rows.length, pageSize: 20 } }),
}));
vi.mock('../../services/api', () => ({ apiService: { getInvoices } }));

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
