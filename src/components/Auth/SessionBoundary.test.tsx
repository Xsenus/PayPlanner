import { useLayoutEffect } from 'react';
import type { InvoiceEditorDraftState } from '../../utils/invoiceEditorBridge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../../contexts/AuthContext';
import { AUTH_SESSION_EXPIRED_EVENT } from '../../services/api';
import { authService } from '../../services/authService';
import { Login } from './Login';
import { SessionBoundary } from './SessionBoundary';

const services = vi.hoisted(() => ({
  me: vi.fn(), activity: vi.fn(), activate: vi.fn(), clear: vi.fn(), logUserActivity: vi.fn(),
}));
vi.mock('../../services/api', () => ({
  AUTH_SESSION_EXPIRED_EVENT: 'payplanner:auth-session-expired',
  apiService: { securityCenter: services, logUserActivity: services.logUserActivity },
}));
vi.mock('../../services/offlineCalendarStore', () => ({
  activateOfflineCalendarUser: services.activate, clearOfflineCalendarCache: services.clear, revokeOfflineCalendarSnapshot: vi.fn(),
}));

const token = `header.${btoa(JSON.stringify({ sub: '7', 'payplanner:session-id': 'fixture' }))}.signature`;
const user = { id: 7, email: 'fixture@example.test', role: { id: 1 } };
const request = vi.fn<typeof fetch>();
const at = (delay: number) => new Date(Date.now() + delay).toISOString();
const rules = () => ({
  userId: 7, currentSessionId: 'fixture', idleMinutes: 0, dailyReauth: false, lockedAt: null,
  pinEnabled: false, pinUntil: null, restrictHours: false, hoursEndAt: null,
});
const pinRules = () => ({ ...rules(), pinEnabled: true, idleMinutes: 1, lockedAt: at(1000), pinUntil: at(90_000) });

function Workspace() {
  const { user, loading } = useAuth();
  if (loading) return <span>Проверка</span>;
  return user ? <span>Личные записи</span> : <Login />;
}

async function show(authenticated = true) {
  if (authenticated) localStorage.setItem('pp_token', token);
  await act(async () => {
    render(<AuthProvider><SessionBoundary><Workspace /></SessionBoundary></AuthProvider>);
  });
}
async function tick(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function click(name: string) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}
function fill(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  services.me.mockReset().mockImplementation(async () => rules());
  services.activity.mockReset().mockImplementation(async () => rules());
  services.activate.mockReset().mockResolvedValue(undefined);
  services.clear.mockReset().mockResolvedValue(undefined);
  services.logUserActivity.mockReset().mockResolvedValue(undefined);
  request.mockReset().mockImplementation(async url => {
    if (String(url).endsWith('/profile')) return Response.json(user);
    if (String(url).endsWith('/auth/providers')) return Response.json({ googleEnabled: true });
    throw new Error('Неожиданный запрос');
  });
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

describe('SessionBoundary', () => {
  it.each(['before', 'after'] as const)('keeps the shared login when the winning tab publishes %s the legacy refresh denial', async order => {
    const claims = { sub: '7', exp: Math.floor(Date.now() / 1000) + 604800 };
    const old = `header.${btoa(JSON.stringify(claims))}.signature`;
    const renewed = `header.${btoa(JSON.stringify({ ...claims, 'payplanner:session-id': 'fixture' }))}.signature`;
    localStorage.setItem('pp_token', old);
    const publish = () => {
      localStorage.setItem('pp_token', renewed);
      window.dispatchEvent(new StorageEvent('storage', { key: 'pp_token', oldValue: old, newValue: renewed }));
    };
    request.mockImplementationOnce(async () => {
      if (order === 'before') publish();
      return new Response(null, { status: 401 });
    });
    await show(false);
    if (order === 'after') {
      expect(services.activate).not.toHaveBeenCalled();
      expect(localStorage.getItem('pp_token')).toBe(old);
      await act(async () => { publish(); });
    }
    expect(localStorage.getItem('pp_token')).toBe(renewed);
    expect(services.me).toHaveBeenCalledOnce();
    expect(services.activate).toHaveBeenCalledOnce();
    expect(screen.getByText('Личные записи')).toBeTruthy();
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh', 'profile']);
    expect(new Headers(request.mock.calls[1][1]?.headers).get('Authorization')).toBe(`Bearer ${renewed}`);
  });

  it('does not open the workspace when the server denies the migrated security session', async () => {
    const claims = { sub: '7', exp: Math.floor(Date.now() / 1000) + 604800 };
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify(claims))}.signature`);
    request.mockImplementationOnce(async () => {
      localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ ...claims, 'payplanner:session-id': 'fixture' }))}.signature`);
      return new Response(null, { status: 401 });
    });
    services.me.mockRejectedValueOnce({ status: 403 });
    await show(false);
    expect(services.me).toHaveBeenCalledOnce();
    expect(services.activate).not.toHaveBeenCalled();
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('keeps the workspace and offline cache closed until the server confirms this session after a connection failure', async () => {
    services.me.mockRejectedValueOnce(new TypeError('offline'));
    await show();
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(services.activate).not.toHaveBeenCalled();
    await tick(120_000);
    expect(services.me).toHaveBeenCalledOnce();
    await click('Повторить проверку');
    expect(screen.getByText('Личные записи')).toBeTruthy();
    expect(services.activate).toHaveBeenCalledOnce();
  });

  it.each([
    { currentSessionId: null }, { currentSessionId: 'other' }, { userId: 9 }, { lockedAt: 'invalid' },
    { dailyReauth: true }, { restrictHours: true },
  ])('denies a missing or invalid rule for the current user %j', async patch => {
    services.me.mockResolvedValueOnce({ ...rules(), ...patch });
    await show();
    expect(screen.getByRole('heading', { name: 'Сеанс заблокирован' })).toBeTruthy();
    expect(services.activate).not.toHaveBeenCalled();
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('accepts disabled rules when the server omits nulls and permits PIN only on idle timeout', async () => {
    const noLimits = { userId: 7, currentSessionId: 'fixture', idleMinutes: 0, dailyReauth: false };
    services.me.mockResolvedValueOnce(noLimits)
      .mockResolvedValueOnce({ ...noLimits, idleMinutes: 1, pinEnabled: true, lockedAt: at(1000).replace(/Z$/, '') });
    await show();
    expect(screen.getByText('Личные записи')).toBeTruthy();
    await act(async () => { window.dispatchEvent(new Event('payplanner:security-settings-changed')); });
    await tick(1000);
    expect(screen.getByLabelText(/PIN/)).toBeTruthy();
    await act(async () => { window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT)); });
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
  });

  it.each(['idle', 'new-day'])('requires reauthentication at the %s deadline and permits switching accounts', async kind => {
    services.me.mockResolvedValueOnce({ ...rules(), idleMinutes: kind === 'idle' ? 1 : 0,
      dailyReauth: kind === 'new-day', lockedAt: at(1000) });
    await show();
    expect(screen.getByText('Личные записи')).toBeTruthy();
    await tick(1000);
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(authService.isAuthenticated()).toBe(false);
    expect(services.clear).toHaveBeenCalledOnce();
    await click('Сменить пользователя');
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(services.activity).not.toHaveBeenCalled();
  });

  it('observes changed personal rules without extending activity on a timer or a synthetic event', async () => {
    await show();
    fireEvent.keyDown(window, { key: 'a' });
    fireEvent.pointerMove(window);
    await tick(60_000);
    expect(services.me).toHaveBeenCalledTimes(2);
    services.me.mockResolvedValueOnce({ ...rules(), idleMinutes: 1, lockedAt: at(100) });
    await act(async () => { window.dispatchEvent(new Event('payplanner:security-settings-changed')); });
    await tick(100);
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(services.activity).not.toHaveBeenCalled();
    await tick(100_000);
    expect(services.me).toHaveBeenCalledTimes(3);
  });

  it('throttles trusted input and enforces the server deadline returned by the last interaction', async () => {
    const calls = vi.spyOn(window, 'addEventListener');
    services.me.mockResolvedValueOnce({ ...rules(), idleMinutes: 1, lockedAt: at(20_000) })
      .mockResolvedValueOnce({ ...rules(), idleMinutes: 1, lockedAt: at(85_000) });
    services.activity.mockImplementation(async () => ({ ...rules(), idleMinutes: 1, lockedAt: at(55_000) }));
    await show();
    const input = calls.mock.calls.find(([event]) => event === 'keydown')?.[1] as EventListener;
    const interact = async () => { await act(async () => { input({ isTrusted: true } as Event); }); };
    await interact();
    await tick(22_000);
    await interact();
    expect(services.activity).toHaveBeenCalledOnce();
    expect(screen.getByText('Личные записи')).toBeTruthy();
    await tick(8_000);
    await interact();
    expect(services.activity).toHaveBeenCalledTimes(2);
    await tick(55_000);
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(services.activity).toHaveBeenCalledTimes(2);
  });

  it('drops a stale security response after an account switch in another tab', async () => {
    await show();
    let resolve!: (value: unknown) => void;
    services.me.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    act(() => { window.dispatchEvent(new Event('focus')); });
    localStorage.setItem('pp.auth-session-epoch.v1', 'replaced');
    localStorage.setItem('pp_token', 'replacement-token');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'pp_token' })); });
    await act(async () => { resolve({ ...rules(), lockedAt: at(-1) }); });
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(localStorage.getItem('pp_token')).toBe('replacement-token');
  });

  it('does not offer PIN for revocation, even while PIN is enabled', async () => {
    services.me.mockResolvedValueOnce(pinRules());
    await show();
    await act(async () => { window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT)); });
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('drops access when the next security read detects server revocation', async () => {
    services.me.mockResolvedValueOnce(pinRules()).mockRejectedValueOnce({ status: 401 });
    await show();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
  });

  it.each([false, true])('checks the second factor before any workspace access, external=%s', async external => {
    if (external) window.history.replaceState({}, '', '/?externalAuthState=fixture&externalAuthProvider=google');
    await show(false);
    request.mockResolvedValueOnce(Response.json({ completed: true, token: 'challenge.fixture', user }));
    if (external) await tick(2000);
    else {
      fill('Email', user.email);
      fill('Пароль', 'password');
      await click('Войти');
    }
    expect(screen.getByLabelText('Код подтверждения')).toBeTruthy();
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(authService.isAuthenticated()).toBe(false);
    expect(services.me).not.toHaveBeenCalled();
    expect(services.activate).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).not.toContain('challenge.');
    expect(JSON.stringify(sessionStorage)).not.toContain('challenge.');
    request.mockResolvedValueOnce(Response.json({ detail: 'Код не принят' }, { status: 400 }));
    fill('Код подтверждения', '123456');
    await click('Подтвердить вход');
    expect(screen.getByRole('alert').textContent).toBe('Код не принят');
    const backup = 'FF00-FF00-FF00-FF00-FF00-FF00-FF00-FF00';
    fill('Код подтверждения', backup);
    request.mockResolvedValueOnce(Response.json({ token, user }));
    await click('Подтвердить вход');
    expect(JSON.parse(String(request.mock.calls.at(-1)?.[1]?.body))).toEqual({ challenge: 'challenge.fixture', code: backup });
    expect(services.me).toHaveBeenCalledOnce();
    expect(screen.getByText('Личные записи')).toBeTruthy();
  });

  it('discards an expired challenge without authenticating', async () => {
    await show(false);
    request.mockResolvedValueOnce(Response.json({ token: 'challenge.fixture' }));
    fill('Email', user.email);
    fill('Пароль', 'password');
    await click('Войти');
    await tick(300_000);
    expect(screen.queryByLabelText('Код подтверждения')).toBeNull();
    await click('Вернуться ко входу');
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('lets the user retry a failed profile request after the server accepts a code without submitting the code again', async () => {
    await show(false);
    request.mockResolvedValueOnce(Response.json({ token: 'challenge.fixture' }));
    fill('Email', user.email);
    fill('Пароль', 'password');
    await click('Войти');
    request.mockResolvedValueOnce(Response.json({ token })).mockRejectedValueOnce(new TypeError('offline'));
    fill('Код подтверждения', '123456');
    await click('Подтвердить вход');
    expect(screen.queryByLabelText('Код подтверждения')).toBeNull();
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(services.activate).not.toHaveBeenCalled();
    await click('Повторить проверку');
    expect(screen.getByText('Личные записи')).toBeTruthy();
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/security/verify'))).toHaveLength(1);
  });

  it('does not permit PIN on a new day, or outside working hours, even without a preceding idle lock', async () => {
    services.me.mockResolvedValueOnce({ ...pinRules(), dailyReauth: true, pinUntil: at(1000) });
    await show();
    await tick(1000);
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    await click('Сменить пользователя');
    request.mockResolvedValueOnce(Response.json({ token, user }));
    services.me.mockResolvedValueOnce({ ...pinRules(), restrictHours: true, hoursEndAt: at(900) });
    fill('Email', user.email);
    fill('Пароль', 'password');
    await click('Войти');
    await tick(900);
    expect(screen.getByText(/Рабочее время закончилось/)).toBeTruthy();
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
  });

  it('does not restore a suspended credential on late success after a replacement login', async () => {
    services.me.mockResolvedValueOnce(pinRules());
    await show();
    await tick(1000);
    let resolve!: (value: Response) => void;
    request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fill(/PIN/, '123456');
    await click('Разблокировать');
    localStorage.setItem('pp.auth-session-epoch.v1', 'replacement');
    localStorage.setItem('pp_token', 'other-token');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'pp_token' })); });
    await act(async () => { resolve(Response.json(rules())); });
    expect(localStorage.getItem('pp_token')).toBe('other-token');
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(services.me).toHaveBeenCalledOnce();
  });

  it('reveals the in-memory invoice only after the same session has passed PIN and profile checks', async () => {
    const active = { ...user, isActive: true, isApproved: true };
    const draft = { mode: 'create', form: { number: 'PRIVATE-41' } } as InvoiceEditorDraftState;
    const recovered = vi.fn();
    function Editor() {
      const { user: actor, pinInvoice } = useAuth();
      useLayoutEffect(() => {
        if (!actor) return;
        recovered(pinInvoice.take(actor));
        return pinInvoice.register(actor.id, () => ({ draft, source: '', plan: '', planTouched: false }));
      }, [actor, pinInvoice]);
      return actor ? <span>Форма</span> : null;
    }
    localStorage.setItem('pp_token', token);
    services.me.mockResolvedValueOnce(pinRules());
    request.mockResolvedValueOnce(Response.json(active));
    await act(async () => { render(<AuthProvider><SessionBoundary><Editor /></SessionBoundary></AuthProvider>); });
    expect(recovered.mock.calls).toEqual([[null]]);
    await tick(1000);
    expect(screen.queryByText('Форма')).toBeNull();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('PRIVATE-41');
    request.mockResolvedValueOnce(Response.json({}, { status: 400 }));
    fill(/PIN/, '012345');
    await click('Разблокировать');
    expect(recovered).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(Response.json(rules())).mockResolvedValueOnce(Response.json(active));
    fill(/PIN/, '012346');
    await click('Разблокировать');
    expect(services.me).toHaveBeenCalledTimes(2);
    expect(recovered.mock.calls).toEqual([[null], [draft]]);
  });

  it('uses a suspended credential only for unlock and rechecks the user and security rules after a valid PIN', async () => {
    services.me.mockResolvedValueOnce(pinRules());
    await show();
    await tick(1000);
    expect(screen.queryByText('Личные записи')).toBeNull();
    expect(authService.isAuthenticated()).toBe(false);
    expect(JSON.stringify(localStorage)).not.toContain(token);
    fill(/PIN/, '123');
    expect(screen.getByRole('button', { name: 'Разблокировать' }).hasAttribute('disabled')).toBe(true);
    for (const status of [400, 429]) {
      request.mockResolvedValueOnce(Response.json({ detail: 'Неверный PIN' }, { status }));
      fill(/PIN/, '012345');
      await click('Разблокировать');
      expect(screen.getByRole('alert').textContent).toContain(status === 400 ? 'Неверный PIN' : 'Слишком много попыток');
      expect(authService.isAuthenticated()).toBe(false);
      expect(services.activate).toHaveBeenCalledOnce();
    }
    request.mockResolvedValueOnce(Response.json(rules()));
    fill(/PIN/, '012345678901');
    await click('Разблокировать');
    const unlocks = request.mock.calls.filter(([url]) => String(url).endsWith('/security/unlock'));
    expect(unlocks).toHaveLength(3);
    const options = unlocks[2][1]!;
    expect(new Headers(options.headers).get('Authorization')).toBe(`Bearer ${token}`);
    expect(options.credentials).toBe('include');
    expect(JSON.parse(String(options.body))).toEqual({ pin: '012345678901' });
    expect(screen.getByText('Личные записи')).toBeTruthy();
    expect(localStorage.getItem('pp_token')).toBe(token);
    expect(services.me).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/profile'))).toHaveLength(2);
  });

  it.each([401, 403, 200])('requires a full login on PIN denial or mismatched confirmation (HTTP %s)', async status => {
    services.me.mockResolvedValueOnce(pinRules());
    await show();
    await tick(1000);
    request.mockResolvedValueOnce(Response.json({ ...rules(), currentSessionId: 'other' }, { status }));
    fill(/PIN/, '123456');
    await click('Разблокировать');
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    expect(authService.isAuthenticated()).toBe(false);
  });

  it.each(['hours', 'pin-limit'])('removes PIN at the %s deadline even while the lock screen is open', async kind => {
    const limits = kind === 'hours' ? { restrictHours: true, hoursEndAt: at(2000) } : { pinUntil: at(2000) };
    services.me.mockResolvedValueOnce({ ...pinRules(), ...limits });
    await show();
    await tick(1000);
    expect(screen.getByLabelText(/PIN/)).toBeTruthy();
    await tick(1000);
    expect(screen.queryByLabelText(/PIN/)).toBeNull();
    expect(screen.getByLabelText('Пароль')).toBeTruthy();
    if (kind === 'hours') expect(screen.getByText(/Рабочее время закончилось/)).toBeTruthy();
  });
});
