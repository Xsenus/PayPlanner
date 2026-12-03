import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { InvoiceMenuCounterSettings } from './InvoiceMenuCounterSettings';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  emit: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getInvoiceMenuCounterSettings: mocks.get,
    updateInvoiceMenuCounterSettings: mocks.update,
  },
}));
vi.mock('../../utils/userNotifications', () => ({ emitUserNotificationsChanged: mocks.emit }));

it('saves the shared invoice mode and requests a refresh of the existing summary', async () => {
  mocks.get.mockResolvedValue({ mode: 'unreadCreation', trackingStartedAt: null });
  mocks.update.mockResolvedValue({ mode: 'unopened', trackingStartedAt: '2026-12-03T08:00:00Z' });
  render(<InvoiceMenuCounterSettings />);

  const select = screen.getByRole('combobox', { name: /^Счётчик «Счета» в левом меню/u }) as HTMLButtonElement;
  const save = screen.getByRole('button', { name: 'Сохранить режим' }) as HTMLButtonElement;
  await waitFor(() => expect(select.disabled).toBe(false));
  expect(select.value).toBe('unreadCreation');
  expect(save.disabled).toBe(true);

  fireEvent.click(select);
  fireEvent.click(await screen.findByRole('option', { name: 'Доступные счета, которые пользователь ещё не открывал' }));
  fireEvent.click(save);
  await screen.findByText('Настройка сохранена.');
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('unopened');
  expect(mocks.emit).toHaveBeenCalledExactlyOnceWith({ source: 'system', reason: 'invoice-counter-settings' });
  expect(save.disabled).toBe(true);
});
