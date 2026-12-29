import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NotificationSettings } from './NotificationSettings';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const getNotificationSettings = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const getWebPushDiagnostics = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const getNotificationDeliveries = vi.hoisted(() => vi.fn().mockResolvedValue({ items: [], total: 0 }));
const updateMaxNotificationSettings = vi.hoisted(() => vi.fn());
const sendNotificationTest = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('./ContractExpirationRecipientSettings', () => ({
  ContractExpirationRecipientSettings: ({ canEdit }: { canEdit: boolean }) => <div data-testid="contract-expiration-recipients-entry" data-can-edit={String(canEdit)}>Напоминания об окончании договоров</div>,
}));
vi.mock('../../services/api', async (importOriginal) => ({
  ApiHttpFailure: (await importOriginal<typeof import('../../services/api')>()).ApiHttpFailure,
  apiService: {
  getNotificationSettings,
  getNotificationChannels: vi.fn().mockResolvedValue([]),
  getWebPushDiagnostics,
  getUserNotificationTypes: vi.fn().mockResolvedValue([]),
  getNotificationRolePreferences: vi.fn().mockResolvedValue({ roles: [] }),
  getNotificationDeliveries,
  sendNotificationTest,
  updateMaxNotificationSettings,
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

describe('MAX task notifications', () => {
  const settings = (closedTaskChangesEnabled?: boolean) => ({
    senders: [], purposes: [], templates: [], email: {}, telegram: {}, max: { closedTaskChangesEnabled },
    sms: { providerKey: 'smsc-ru', eventTypes: [], providers: [] },
  });
  const label = /Отправлять в MAX изменения завершённых и отменённых задач/;

  it('defaults to off, saves the selection and accepts the server response', async () => {
    getNotificationSettings.mockResolvedValueOnce(settings());
    updateMaxNotificationSettings.mockResolvedValueOnce(settings(true));
    render(<NotificationSettings canEdit />);
    const toggle = await screen.findByRole<HTMLInputElement>('checkbox', { name: label });
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить MAX' }));
    expect(updateMaxNotificationSettings).toHaveBeenCalledWith(expect.objectContaining({ closedTaskChangesEnabled: true }));
    await screen.findByRole('button', { name: 'Сохранить MAX' });
    expect(toggle.checked).toBe(true);
  });

  it('shows the saved value without granting write access', async () => {
    getNotificationSettings.mockResolvedValueOnce(settings(true));
    render(<NotificationSettings canEdit={false} />);
    const toggle = await screen.findByRole<HTMLInputElement>('checkbox', { name: label, checked: true });
    expect(toggle.disabled).toBe(true);
  });
});

describe('notification settings loading', () => {
  it('retries after settings time out and ignores the abandoned response', async () => {
    let finishLate!: (value: unknown) => void;
    getNotificationSettings.mockClear().mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    render(<NotificationSettings />);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Настройки уведомлений не ответили вовремя');
    expect(getNotificationSettings.mock.calls[0][0].signal.aborted).toBe(true);
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' })); });
    expect(getNotificationSettings).toHaveBeenCalledTimes(2);
    expect(getNotificationSettings.mock.calls[1][0].signal.aborted).toBe(false);
    await act(async () => { finishLate({ sms: null }); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows SMS settings even when Web Push diagnostics time out', async () => {
    getNotificationSettings.mockResolvedValueOnce({
      senders: [], purposes: [], templates: [], email: {}, telegram: {}, max: {},
      sms: { providerKey: 'smsc-ru', eventTypes: [], providers: [] },
    });
    getWebPushDiagnostics.mockClear().mockImplementationOnce(() => new Promise(() => {}));
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    render(<NotificationSettings />);

    await act(async () => {});
    expect(screen.getByText('smsc-ru')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(getWebPushDiagnostics.mock.calls[0][0].signal.aborted).toBe(true);
    expect(screen.queryByText(/Загружаем диагностику Web Push/u)).toBeNull();
    expect(screen.getByText('Диагностика Web Push недоступна.')).toBeTruthy();
    expect(screen.getByText('smsc-ru')).toBeTruthy();
  });
});

describe('test SMS results', () => {
  const journalButton = 'Проверить в журнале доставки';

  async function startSmsTest() {
    sendNotificationTest.mockReset();
    getNotificationDeliveries.mockClear();
    window.history.replaceState(null, '', '/?ppTab=settings&settingsSection=notifications');
    const view = render(<NotificationSettings />);
    fireEvent.change(await screen.findByLabelText('Мобильный номер'), { target: { value: '+12025550123' } });
    return { ...view, send: screen.getByRole<HTMLButtonElement>('button', { name: 'Отправить тест' }) };
  }

  it.each([
    ['sms', true, 'sent', null, 'Шлюз принял тестовое SMS. Статус доставки доступен в журнале.'],
    ['sms', false, 'pending', null, 'Тестовое SMS ожидает подтверждения. Проверьте статус в журнале доставки.'],
    ['sms', false, 'failed', 'Провайдер не подтвердил отправку.', 'Провайдер не подтвердил отправку.'],
    ['email', true, 'sent', null, 'Результат тестовой отправки SMS пока неизвестен. Проверьте журнал доставки перед новой отправкой.'],
  ])('shows the test result for %s / %s / %s', async (channel, success, status, error, message) => {
    const { send } = await startSmsTest();
    sendNotificationTest.mockResolvedValueOnce({ channel, success, status, error, recipient: '+12025550123' });
    fireEvent.click(send);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/отправлено на \+12025550123/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: journalButton }));
    expect(getNotificationDeliveries).toHaveBeenLastCalledWith({ status: null, page: 1, pageSize: 20 }, expect.any(AbortSignal));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Журнал доставки' }));
    expect(sendNotificationTest).toHaveBeenCalledOnce();
  });

  it('checks the journal after a timeout without resending and ignores a late response', async () => {
    const { send } = await startSmsTest();
    let finish!: (result: unknown) => void;
    sendNotificationTest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(send);
    expect(send.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(sendNotificationTest.mock.calls[0][1].aborted).toBe(true);
    expect(screen.getByText(/Результат тестовой отправки SMS пока неизвестен/u)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: journalButton })); });
    await act(async () => { finish({ channel: 'sms', success: true, status: 'sent' }); });
    expect(screen.queryByText(/Шлюз принял тестовое SMS/u)).toBeNull();
    expect(sendNotificationTest).toHaveBeenCalledOnce();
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
