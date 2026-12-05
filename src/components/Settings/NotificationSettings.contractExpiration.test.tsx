import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NotificationSettings } from './NotificationSettings';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const getNotificationDeliveries = vi.hoisted(() => vi.fn().mockResolvedValue({ items: [], total: 0 }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('./ContractExpirationRecipientSettings', () => ({
  ContractExpirationRecipientSettings: ({ canEdit }: { canEdit: boolean }) => <div data-testid="contract-expiration-recipients-entry" data-can-edit={String(canEdit)}>Напоминания об окончании договоров</div>,
}));
vi.mock('../../services/api', () => ({ apiService: {
  getNotificationSettings: vi.fn().mockResolvedValue(null),
  getNotificationChannels: vi.fn().mockResolvedValue([]),
  getWebPushDiagnostics: vi.fn().mockResolvedValue(null),
  getUserNotificationTypes: vi.fn().mockResolvedValue([]),
  getNotificationRolePreferences: vi.fn().mockResolvedValue({ roles: [] }),
  getNotificationDeliveries,
  getMaxOutboxMessages: vi.fn().mockResolvedValue([]),
} }));
function expectVisible(element: HTMLElement) {
  expect(document.body.contains(element)).toBe(true);
  let current: HTMLElement | null = element;
  while (current) {
    expect(current.hidden).toBe(false);
    const style = window.getComputedStyle(current);
    expect(style.display).not.toBe('none');
    expect(style.visibility).not.toBe('hidden');
    expect(style.visibility).not.toBe('collapse');
    expect(Number.parseFloat(style.opacity)).not.toBe(0);
    current = current.parentElement;
  }
}

afterEach(() => { window.history.replaceState(null, '', '/'); });

describe('notification settings contract recipient entry', () => {
  it.each([true, false])('passes the existing notification edit permission as %s', async (canEdit) => {
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');
    render(<NotificationSettings canEdit={canEdit} />);
    expect((await screen.findByTestId('contract-expiration-recipients-entry')).getAttribute('data-can-edit')).toBe(String(canEdit));
    expectVisible(screen.getByText('Каналы уведомлений'));
  });
});

describe('notification delivery journal', () => {
  it('only adopts the current filter, times out, and retries that filter', async () => {
    const sms = {
      id: 11, eventKey: 'sms:test', channel: 'sms', recipientAddress: 'SMS-номер •••• 4567',
      status: 'failed', providerStatus: 'unknown', subject: 'Тестовая SMS', createdAt: '2026-12-05T00:00:00Z',
    };
    let finishOld!: (value: unknown) => void;
    let finishTimeout!: (value: unknown) => void;
    getNotificationDeliveries.mockClear()
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishTimeout = resolve; }))
      .mockResolvedValueOnce({ items: [sms], total: 1 });
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');
    render(<NotificationSettings />);
    const journal = within((await screen.findByRole('heading', { name: 'Журнал доставки' })).closest('section')!);
    const originalSignal = getNotificationDeliveries.mock.calls[0][1] as AbortSignal;
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(screen.getByRole('combobox', { name: /^Статус доставки/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Статус SMS уточняется' }));
    const timedOutSignal = getNotificationDeliveries.mock.calls[1][1] as AbortSignal;
    expect(originalSignal.aborted).toBe(true);
    await act(async () => {
      finishOld({ items: [{ ...sms, subject: 'Запоздавшая строка прежнего фильтра' }], total: 1 });
    });
    expect(screen.queryByText('Запоздавшая строка прежнего фильтра')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(timedOutSignal.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Журнал доставки не ответил вовремя');
    expect(screen.queryByText('Записей по выбранному фильтру нет.')).toBeNull();
    await act(async () => { fireEvent.click(journal.getByRole('button', { name: /^Обновить$/ })); });
    expect(getNotificationDeliveries).toHaveBeenLastCalledWith(
      { status: 'unknown', page: 1, pageSize: 20 }, expect.any(AbortSignal),
    );
    const row = screen.getByRole('row', { name: /Тестовая SMS/ });
    expect(within(row).getByText('Статус уточняется')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Повторить' })).toBeNull();
    await act(async () => { finishTimeout({ items: [], total: 0 }); });
    expect(screen.getByText('Тестовая SMS')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
