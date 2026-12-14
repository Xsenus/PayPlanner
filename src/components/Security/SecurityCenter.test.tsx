import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { SecurityEvent, SecurityMe } from '../../types/securityCenter';
import { SecurityCenter } from './SecurityCenter';
import { eventPageCsv } from './securityEvents';

const api = vi.hoisted(() => ({
  me: vi.fn(), saveMe: vi.fn(), savePin: vi.fn(), savePolicy: vi.fn(), summary: vi.fn(), users: vi.fn(),
  saveUserPolicy: vi.fn(), sessions: vi.fn(), events: vi.fn(), devices: vi.fn(), revoke: vi.fn(), revokeAll: vi.fn(),
  saveDevice: vi.fn(), review: vi.fn(), beginTotp: vi.fn(), enableTotp: vi.fn(), disableTotp: vi.fn(),
}));
const actor = vi.hoisted(() => ({ admin: false, confirm: vi.fn() }));
vi.mock('../../services/api', () => ({ apiService: { securityCenter: api } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 }, isAdmin: () => actor.admin }) }));
vi.mock('../../hooks/useDialog', () => ({ useDialog: () => ({ confirm: actor.confirm }) }));

const me: SecurityMe = {
  userId: 7, admin: false, idleMinutes: 60, dailyReauth: false, notifyNewDevice: true, notifySwitch: true,
  trustedOnly: false, singleSession: false, totpEnabled: false, enforcedTotp: false, enforcedTrustedOnly: false,
  enforcedSingleSession: false, lockedAt: null, currentDeviceId: 'here', currentSessionId: 'current', retentionDays: 180,
  workStart: 9, workEnd: 18, alertAdmins: true, pinEnabled: false, restrictHours: false, accessStart: 0, accessEnd: 24,
  timeZone: 'Asia/Novosibirsk', hoursEndAt: null,
};
const at = '2026-03-10T12:00:00Z';
const device = { id: 'here', userId: 7, userName: 'Тест', name: 'Ноутбук', firstSeenAt: at, lastSeenAt: at, browser: 'Браузер', blocked: false, trusted: false };
const currentSession = { id: 'current', userId: 7, userName: 'Тест', deviceId: 'here', deviceName: 'Ноутбук',
  startedAt: at, lastSeenAt: at, browser: 'Браузер', active: true };
const item: SecurityEvent = {
  id: 123, at, kind: 'newDevice', userId: 7, userName: 'Тест', deviceId: 'here', deviceName: 'Ноутбук',
  sessionId: 'current', ip: null, browser: 'Браузер', detail: 'Событие теста', alert: true,
  reviewedAt: null, reviewedBy: null, comment: null,
};
const secret = 'ABCD'.repeat(8);
const codes = Array.from({ length: 10 }, (_, i) => 'AAAA-'.repeat(7) + 'AAA' + i);
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = (name: string) => fireEvent.click(button(name));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const check = (label: string | RegExp) => screen.getByRole('checkbox', { name: label }) as HTMLInputElement;
const renderScreen = (settings: Partial<SecurityMe> = {}, admin = false, initialSessionId?: string) => {
  actor.admin = admin || !!settings.admin;
  api.me.mockResolvedValue({ ...me, admin, ...settings });
  return render(<SecurityCenter timeZoneId={me.timeZone} admin={admin} initialSessionId={initialSessionId} />);
};

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => {
  session = documentCopyTestSession();
  vi.resetAllMocks();
  actor.admin = false;
  actor.confirm.mockResolvedValue(true);
  api.devices.mockResolvedValue({ total: 1, items: [device] });
  api.sessions.mockResolvedValue({ total: 1, items: [currentSession] });
  api.events.mockResolvedValue({ total: 1, items: [item] });
  api.summary.mockResolvedValue({ activeUsers: 1, activeSessions: 1, devices: 1, unreviewed: 1, logins: 1, switches: 0, failedLogins: 0 });
  api.users.mockResolvedValue([{ id: 7, name: 'Тест', totpEnabled: false, requireTotp: false, trustedOnly: false, singleSession: false }]);
  api.saveMe.mockImplementation(async settings => ({ ...me, ...settings }));
  api.savePolicy.mockImplementation(async settings => ({ ...me, admin: true, ...settings }));
});
afterEach(() => { cleanup(); session.restore(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('personal security', () => {
  it('keeps administrator profile personal and rejects foreign rows even on a successful request', async () => {
    api.events.mockResolvedValueOnce({ total: 1, items: [{ ...item, userId: 90, detail: 'Чужое событие' }] });
    renderScreen({ admin: true });
    await screen.findByText('Защита учётной записи');
    click('История');
    await screen.findByText('Не удалось получить данные безопасности.');
    expect(screen.queryByText('Чужое событие')).toBeNull();
    click('Повторить загрузку');
    await screen.findByText('Событие теста');
    expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 7, page: 1 }), expect.any(AbortSignal));
    expect(api.users).not.toHaveBeenCalled();
    expect(api.summary).not.toHaveBeenCalled();
    expect(screen.queryByText('Проверить событие')).toBeNull();
    expect(screen.queryByText('Страница в CSV')).toBeNull();
  });

  it('protects enforced settings, validates the whole access window and sends only personal fields', async () => {
    renderScreen({ enforcedSingleSession: true, enforcedTotp: true, totpEnabled: true });
    await screen.findByText(/Чтобы включить ограничение/);
    expect(check(/Только один сеанс/).checked).toBe(true);
    expect(check(/Только один сеанс/).disabled).toBe(true);
    expect(check(/Вход только с доверенных/).disabled).toBe(true);
    expect(screen.queryByText('Отключить защиту')).toBeNull();
    change('Блокировка при бездействии, минут', '1441');
    click('Сохранить личные настройки');
    expect(screen.getByRole('alert').textContent).toContain('от 0 до 1440');
    change('Блокировка при бездействии, минут', '0');
    fireEvent.click(check('Входить заново каждый день'));
    fireEvent.click(check('Ограничить часы доступа'));
    change('С какого часа', '19');
    change('До какого часа', '8');
    click('Сохранить личные настройки');
    expect(screen.getByRole('alert').textContent).toContain('Начало');
    vi.setSystemTime(new Date(at));
    change('С какого часа', '9');
    change('До какого часа', '19');
    click('Сохранить личные настройки');
    expect(screen.getByRole('alert').textContent).toContain('только в выбранные часы');
    expect(api.saveMe).not.toHaveBeenCalled();
    change('С какого часа', '0');
    change('До какого часа', '24');
    click('Сохранить личные настройки');
    await screen.findByText('Личные настройки безопасности сохранены.');
    expect(api.saveMe).toHaveBeenCalledWith({ idleMinutes: 0, dailyReauth: true, notifyNewDevice: true, notifySwitch: true,
      trustedOnly: false, singleSession: false, restrictHours: true, accessStart: 0, accessEnd: 24 });
  });

  it('saves a per-user PIN draft mode immediately and follows the other tab without changing security rules', async () => {
    const key = 'pp.invoice-pin-mode.v1.7';
    const foreign = 'pp.invoice-pin-mode.v1.8';
    localStorage.setItem(foreign, 'discard');
    try {
      renderScreen({ pinEnabled: true });
      const keep = await screen.findByRole('radio', { name: /Восстанавливать после ввода PIN/ }) as HTMLInputElement;
      const discard = screen.getByRole('radio', { name: 'Сбрасывать при блокировке' }) as HTMLInputElement;
      expect(keep.checked).toBe(true);
      fireEvent.click(discard);
      expect(localStorage.getItem(key)).toBe('discard');
      expect(discard.checked).toBe(true);
      fireEvent.click(keep);
      expect(localStorage.getItem(key)).toMatch(/^memory:[0-9a-f-]{36}$/i);
      expect(keep.checked).toBe(true);
      expect(localStorage.getItem(foreign)).toBe('discard');
      localStorage.setItem(key, 'discard');
      fireEvent(window, new StorageEvent('storage', { key, newValue: 'discard' }));
      expect(discard.checked).toBe(true);
      expect(api.savePin).not.toHaveBeenCalled();
      expect(api.saveMe).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(key);
      localStorage.removeItem(foreign);
    }
  });

  it('reports an unavailable preference store and defaults to discarding on lock', async () => {
    const read = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (key.startsWith('pp.invoice-pin-mode.')) throw new Error('blocked');
      return read.call(this, key);
    });
    renderScreen({ pinEnabled: true });
    await screen.findByText(/Хранилище браузера недоступно/);
    const discard = screen.getByRole('radio', { name: 'Сбрасывать при блокировке' }) as HTMLInputElement;
    expect(discard.checked).toBe(true);
    expect(discard.closest('fieldset')?.disabled).toBe(true);
  });

  it('preserves leading zeros and requires matching PINs, then confirms disabling independently', async () => {
    renderScreen({ dailyReauth: true });
    await screen.findByText('Задать PIN');
    click('Задать PIN');
    change('Новый PIN', '012345');
    change('Повторите PIN', '000000');
    click('Сохранить PIN');
    expect(api.savePin).not.toHaveBeenCalled();
    change('Повторите PIN', '012345');
    click('Сохранить PIN');
    await screen.findByText('PIN сохранён.');
    expect(api.savePin).toHaveBeenCalledWith('012345');
    expect(screen.queryByDisplayValue('012345')).toBeNull();
    click('Отключить PIN');
    await screen.findByText('PIN отключён.');
    expect(actor.confirm).toHaveBeenCalledTimes(1);
    expect(api.savePin).toHaveBeenLastCalledWith('');
    expect(check('Входить заново каждый день').checked).toBe(true);
    expect(api.saveMe).not.toHaveBeenCalled();
  });

  it('accepts a local QR, reveals recovery codes only once and accepts an entire backup code when disabling', async () => {
    api.beginTotp.mockResolvedValue({ secret, qrCode: 'data:image/png;base64,AA==' });
    api.enableTotp.mockResolvedValue({ recoveryCodes: codes });
    const onGuardChange = vi.fn();
    api.me.mockResolvedValue(me);
    render(<SecurityCenter timeZoneId={me.timeZone} onGuardChange={onGuardChange} />);
    await screen.findByText('Настроить защиту');
    click('Настроить защиту');
    await screen.findByText(secret);
    expect(screen.getByRole('img').getAttribute('src')).toBe('data:image/png;base64,AA==');
    expect(button('История').disabled).toBe(true);
    change('Код из приложения', '1');
    click('Подключить');
    expect(api.enableTotp).not.toHaveBeenCalled();
    change('Код из приложения', '012345');
    click('Подключить');
    await screen.findByText(codes[9]);
    expect(onGuardChange).toHaveBeenLastCalledWith(true);
    expect(api.enableTotp).toHaveBeenCalledWith('012345');
    expect(screen.queryByText(secret)).toBeNull();
    click('Коды сохранены, скрыть');
    expect(onGuardChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(codes[9])).toBeNull();
    click('Отключить защиту');
    change('Код из приложения или резервный код', codes[0]);
    click('Подтвердить отключение');
    await screen.findByText(/Двухфакторная защита отключена/);
    expect(api.disableTotp).toHaveBeenCalledWith(codes[0]);
  });

  it('never embeds an external QR or displays a server error containing a secret', async () => {
    api.beginTotp.mockResolvedValue({ secret, qrCode: 'https://example.invalid/test' });
    api.enableTotp.mockRejectedValue(new Error('Не показывать 654321'));
    renderScreen();
    await screen.findByText('Настроить защиту');
    click('Настроить защиту');
    await screen.findByText(secret);
    expect(screen.queryByRole('img')).toBeNull();
    change('Код из приложения', '654321');
    click('Подключить');
    await screen.findByText(/Не удалось подтвердить действие/);
    expect(screen.queryByText(/Не показывать/)).toBeNull();
    expect(screen.queryByDisplayValue('654321')).toBeNull();
    click('Отмена');
    expect(screen.queryByText(secret)).toBeNull();
  });

  it('drops enrollment material returned to a previous login', async () => {
    let resolve!: (value: { secret: string }) => void;
    api.beginTotp.mockReturnValue(new Promise(done => { resolve = done; }));
    renderScreen();
    await screen.findByText('Настроить защиту');
    click('Настроить защиту');
    session.replace();
    await act(async () => resolve({ secret }));
    expect(screen.queryByText(secret)).toBeNull();
  });

  it('requires a confirmed successful revocation in the same session before signing out', async () => {
    const expired = vi.fn();
    window.addEventListener('payplanner:auth-session-expired', expired);
    try {
      actor.confirm.mockResolvedValueOnce(false);
      renderScreen();
      await screen.findByText('Сеансы');
      click('Сеансы');
      await screen.findByText('Текущий сеанс');
      expect(screen.queryByText('Действия')).toBeNull();
      click('Завершить текущий сеанс');
      await waitFor(() => expect(button('Завершить текущий сеанс').disabled).toBe(false));
      expect(api.revoke).not.toHaveBeenCalled();
      click('Завершить текущий сеанс');
      await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
      expect(api.revoke).toHaveBeenCalledWith('current');
    } finally {
      window.removeEventListener('payplanner:auth-session-expired', expired);
    }
  });
});

describe('administrator security center', () => {
  it('requires both local and server administrator checks before requesting broad data', async () => {
    const denied = render(<SecurityCenter timeZoneId={me.timeZone} admin />);
    expect(api.me).not.toHaveBeenCalled();
    denied.unmount();
    renderScreen({ admin: false }, true);
    await screen.findByText('Не удалось получить данные безопасности.');
    expect(api.summary).not.toHaveBeenCalled();
    expect(api.users).not.toHaveBeenCalled();
    expect(api.events).not.toHaveBeenCalled();
  });

  it('opens an audit session, filters a local calendar day, pages on the server and records a scoped review', async () => {
    api.events.mockResolvedValue({ total: 36, items: [item] });
    renderScreen({}, true, 'current');
    await screen.findByText('Событие теста');
    expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'current', userId: undefined }), expect.any(AbortSignal));
    fireEvent.click(screen.getByTestId('pagination-next'));
    await screen.findByText('Событие теста');
    expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 30 }), expect.any(AbortSignal));
    change('С даты', '2026-03-10');
    change('По дату включительно', '2026-03-10');
    fireEvent.click(check('Только тревожные события'));
    click('Показать');
    await screen.findByText('Событие теста');
    expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-03-09T17:00:00.000Z', to: '2026-03-10T17:00:00.000Z', alertsOnly: true, page: 1,
    }), expect.any(AbortSignal));
    click('Проверить событие');
    change('Комментарий к проверке', ' Сверено ');
    fireEvent.click(check(/Не уведомлять об этом виде/));
    click('Отметить проверенным');
    await screen.findByText('Событие проверено.');
    expect(actor.confirm).toHaveBeenCalledTimes(1);
    expect(api.review).toHaveBeenCalledWith(item.id, 'Сверено', true);
  });

  it('only loads object actions for an explicitly selected session and resets that kind with the session', async () => {
    renderScreen({}, true);
    await screen.findByText('Событие теста');
    click('Сеансы');
    await screen.findByText('Текущий сеанс');
    api.events.mockResolvedValueOnce({ total: 1, items: [{ ...item, kind: 'activity', alert: false, detail: 'Объект изменён' }] });
    click('Действия');
    await screen.findByText('Объект изменён');
    expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({
      userId: 7, sessionId: 'current', kind: 'activity',
    }), expect.any(AbortSignal));
    expect(screen.queryByText('Только тревожные события')).toBeNull();
    change('ID сеанса', '');
    click('Показать');
    await screen.findByText('Событие теста');
    expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({ kind: undefined, sessionId: undefined }), expect.any(AbortSignal));
  });

  it('resumes notifications for a previously muted alert while preserving its comment', async () => {
    api.events.mockResolvedValueOnce({ total: 1, items: [{ ...item, muted: true, reviewedAt: at, comment: 'Разрешено' }] });
    renderScreen({}, true);
    await screen.findByText('Возобновить уведомления');
    click('Возобновить уведомления');
    await screen.findByText('Уведомления возобновлены.');
    expect(api.review).toHaveBeenCalledWith(item.id, 'Разрешено', false);
    expect(screen.queryByText('Возобновить уведомления')).toBeNull();
  });

  it('blocks another registration on the same device without blocking the current administrator', async () => {
    const other = { ...device, userId: 20, name: 'Общий компьютер', userName: 'Второй' };
    api.devices.mockResolvedValue({ total: 2, items: [device, other] });
    renderScreen({}, true);
    await screen.findByText('Событие теста');
    click('Устройства');
    await screen.findByText('Текущее устройство');
    fireEvent.click(screen.getAllByText('Изменить устройство')[0]);
    expect(screen.queryByText('Заблокировать для этого сотрудника')).toBeNull();
    click('Отмена');
    fireEvent.click(screen.getAllByText('Изменить устройство')[1]);
    fireEvent.click(check('Заблокировать для этого сотрудника'));
    click('Сохранить устройство');
    await screen.findByText('Устройство обновлено.');
    expect(api.saveDevice).toHaveBeenCalledWith('here', expect.objectContaining({ userId: 20, blocked: true, trusted: false }));
  });

  it('prevents requiring missing TOTP and separates personal restrictions from general policy', async () => {
    renderScreen({}, true);
    await screen.findByText('Событие теста');
    click('Сотрудники');
    await screen.findByText('Требовать 2FA');
    expect(check('Требовать 2FA').disabled).toBe(true);
    fireEvent.click(check('Один сеанс'));
    click('Сохранить ограничения');
    await screen.findByText('Ограничения сотрудника обновлены.');
    expect(api.saveUserPolicy).toHaveBeenCalledWith(7, expect.objectContaining({ requireTotp: false, singleSession: true }));
    click('Общие правила');
    change('Хранить историю, дней', '29');
    click('Сохранить общие правила');
    expect(api.savePolicy).not.toHaveBeenCalled();
    change('Хранить историю, дней', '60');
    click('Сохранить общие правила');
    await screen.findByText('Правила безопасности сохранены.');
    expect(api.savePolicy).toHaveBeenCalledWith({ retentionDays: 60, workStart: 9, workEnd: 18, alertAdmins: true });
    expect(api.saveMe).not.toHaveBeenCalled();
  });

  it('quotes CSV separators and neutralizes formula prefixes in exported text', () => {
    const csv = eventPageCsv([{ ...item, userName: '=1+1', detail: '  +TEST', comment: 'x";y', browser: '\t@demo' }], me.timeZone);
    expect(csv).toContain('"\u0027=1+1"');
    expect(csv).toContain('"\u0027  +TEST"');
    expect(csv).toContain('"\u0027\t@demo"');
    expect(csv).toContain('"x"";y"');
  });
});
