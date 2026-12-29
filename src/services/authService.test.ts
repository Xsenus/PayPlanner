import { afterEach, describe, expect, it, vi } from 'vitest';

import { authService } from './authService';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe('authService', () => {
  it('SAL-02 keeps balance dates and cancellation separate from the user identity', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', request);
    const { signal } = new AbortController();
    await authService.getContractorBalance({ signal, from: '2026-06-10', to: '2026-06-30' });
    await authService.getUserContractorBalance(17, { signal, to: '2026-07-12' });
    await authService.getContractorBalance();
    expect(request.mock.calls.map(([url]) => String(url).split('/api/').pop())).toEqual([
      'profile/contractor-balance?from=2026-06-10&to=2026-06-30',
      'users/17/contractor-balance?to=2026-07-12',
      'profile/contractor-balance',
    ]);
    expect(request.mock.calls[0][1]?.signal).toBe(signal);
    expect(request.mock.calls[1][1]?.signal).toBe(signal);
  });

  it('keeps a second-factor challenge out of storage, Authorization and profile requests', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: 'challenge.fixture', user: { id: 7 } }))
      .mockResolvedValueOnce(Response.json({ token: 'confirmed', user: { id: 7 } }));
    vi.stubGlobal('fetch', request);
    const login = await authService.login('fixture@example.test', 'password');
    expect(login).toEqual({ token: 'challenge.fixture' });
    expect(authService.isAuthenticated()).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    await expect(authService.completeSignIn(login.token)).rejects.toThrow('Вход не подтверждён');
    const result = await authService.verifySecondFactor(login.token, ' 123456 ');
    expect(result.token).toBe('confirmed');
    const [url, options] = request.mock.calls[1];
    expect(String(url)).toMatch(/\/security\/verify$/);
    expect(JSON.parse(String(options?.body))).toEqual({ challenge: login.token, code: '123456' });
    expect(new Headers(options?.headers).has('Authorization')).toBe(false);
    expect(request.mock.calls.every(([, init]) => init?.credentials === 'include')).toBe(true);
    expect(authService.isAuthenticated()).toBe(false);
  });

  it.each([
    [400, 'InvalidCode', 'Временно заблокировано'],
    [401, 'ChallengeExpired', 'Время подтверждения истекло. Войдите заново.'],
    [429, 'RateLimited', 'Слишком много попыток. Повторите позже.'],
  ] as const)('reports a specific second-factor error on HTTP %s', async (status, code, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ detail: 'Временно заблокировано' }, { status })));
    await expect(authService.verifySecondFactor('challenge.fixture', '123456')).rejects.toMatchObject({ status, code, message });
    expect(authService.isAuthenticated()).toBe(false);
  });

  it('preserves a policy restriction on password and external sign-in', async () => {
    const detail = 'Вход возможен только в рабочее время.';
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ detail }, { status: 403 }));
    vi.stubGlobal('fetch', request);
    await expect(authService.login('fixture@example.test', 'password')).rejects.toThrow(detail);
    await expect(authService.getExternalAuthStatus('fixture')).rejects.toThrow(detail);
    await expect(authService.verifySecondFactor('challenge.fixture', '123456')).rejects.toThrow(detail);
    expect(request.mock.calls.every(([, init]) => init?.credentials === 'include')).toBe(true);
  });

  it('migrates a legacy JWT before the profile and does not refresh a session JWT on every read', async () => {
    const claims = { sub: '7', exp: Math.floor(Date.now() / 1000) + 604800 };
    const legacy = `header.${btoa(JSON.stringify(claims))}.signature`;
    const renewed = `header.${btoa(JSON.stringify({ ...claims, 'payplanner:session-id': 'session' }))}.signature`;
    localStorage.setItem('pp_token', legacy);
    const request = vi.fn<typeof fetch>().mockImplementation(async url =>
      String(url).endsWith('/auth/refresh') ? Response.json({ token: renewed }) : Response.json({ id: 7 }));
    vi.stubGlobal('fetch', request);
    await authService.getCurrentUser();
    await authService.getCurrentUser();
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh', 'profile', 'profile']);
    expect(request.mock.calls.map(([, options]) => new Headers(options?.headers).get('Authorization'))).toEqual(
      [legacy, renewed, renewed].map(value => `Bearer ${value}`),
    );
  });

  it('rechecks shared storage after a cross-tab lock and validates the upgraded session via the profile', async () => {
    const claims = { sub: '7', exp: Math.floor(Date.now() / 1000) + 604800 };
    const renewed = `header.${btoa(JSON.stringify({ ...claims, 'payplanner:session-id': 'new' }))}.signature`;
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify(claims))}.signature`);
    const acquire = vi.fn(async (_name: string, _options: LockOptions, callback: () => Promise<string>) => {
      localStorage.setItem('pp_token', renewed);
      return callback();
    });
    vi.stubGlobal('navigator', { locks: { request: acquire } });
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 7 }));
    vi.stubGlobal('fetch', request);
    expect(await authService.getCurrentUser()).toMatchObject({ id: 7 });
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire).toHaveBeenCalledWith('payplanner:upgrade-legacy-session', { mode: 'exclusive' }, expect.any(Function));
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0][0])).toMatch(/\/profile$/);
    expect(new Headers(request.mock.calls[0][1]?.headers).get('Authorization')).toBe(`Bearer ${renewed}`);
  });

  it.each(['actor', 'login'] as const)('cannot adopt an unrelated %s during legacy migration', async mode => {
    const claims = { sub: '7', exp: Math.floor(Date.now() / 1000) + 604800 };
    const replacement = { ...claims, sub: mode === 'actor' ? '8' : '7', 'payplanner:session-id': 'replacement' };
    const token = `header.${btoa(JSON.stringify(replacement))}.signature`;
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify(claims))}.signature`);
    const request = vi.fn<typeof fetch>(async () => {
      if (mode === 'login') localStorage.setItem('pp.auth-session-epoch.v1', 'replacement');
      localStorage.setItem('pp_token', token);
      return new Response(null, { status: 401 });
    });
    vi.stubGlobal('fetch', request);
    await expect(authService.getCurrentUser()).rejects.toThrow('Сессия изменилась');
    expect(request).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('pp_token')).toBe(token);
  });

  it('reports a connection failure during sign-in and allows one explicit retry', async () => {
    const unavailableMessage = 'Не удалось связаться с CRM. Повторите вход через минуту.';
    const fetchMock = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'test-token', user: { id: 1 } }), {
        headers: { 'content-type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(authService.login('user@example.test', 'test-password')).rejects.toMatchObject({
      code: 'LoginUnavailable',
      message: unavailableMessage,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('pp_token')).toBeNull();

    await expect(authService.login('user@example.test', 'test-password')).resolves.toMatchObject({
      token: 'test-token',
      user: { id: 1 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([502, 503, 504])('reports temporary sign-in unavailability for HTTP %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>proxy response</html>', { status })));

    await expect(authService.login('user@example.test', 'test-password')).rejects.toMatchObject({
      code: 'LoginUnavailable',
      message: 'Не удалось связаться с CRM. Повторите вход через минуту.',
      status,
    });
  });

  it.each([
    [401, 'InvalidCredentials'],
    [403, 'PendingApproval'],
    [403, 'UserInactive'],
  ] as const)('preserves the login error for HTTP %i and %s', async (status, code) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ code }), { status })));

    await expect(authService.login('user@example.test', 'test-password')).rejects.toMatchObject({ code, status });
  });

  it('reuses the photo upload key after failure without setting the multipart boundary', async () => {
    const file = new File(['photo'], 'photo.png', { type: 'image/png' });
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Копии не готовы' }), { status: 503 }))
      .mockImplementation(async () => new Response(JSON.stringify({ id: 1 }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(authService.uploadProfilePhoto(file)).rejects.toThrow();
    await authService.uploadProfilePhoto(file);
    await authService.uploadProfilePhoto(new File(['new'], 'photo.png', { type: 'image/png' }));
    const headers = fetchMock.mock.calls.map(([, init]) => init?.headers as Record<string, string>);
    expect(headers[0]['X-Upload-Key']).toMatch(/^[0-9a-f-]{36}$/i);
    expect(headers[1]['X-Upload-Key']).toBe(headers[0]['X-Upload-Key']);
    expect(headers[2]['X-Upload-Key']).not.toBe(headers[0]['X-Upload-Key']);
    expect(headers[0]['Content-Type']).toBeUndefined();
    expect(fetchMock.mock.calls[0][1]?.body).toBeInstanceOf(FormData);
  });

  it('loads the current user from the profile endpoint', async () => {
    localStorage.setItem('pp_token', 'token');
    const user = {
      id: 1,
      email: 'admin@example.test',
      fullName: 'Admin',
      role: { id: 1, name: 'admin' },
      isEmployee: true,
      isActive: true,
      isApproved: true,
      createdAt: '2026-06-10T00:00:00Z',
    };
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(user), {
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(authService.getCurrentUser()).resolves.toMatchObject({ id: 1 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/profile');
    expect(String(url)).not.toContain('/auth/me');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer token');
  });

  it('renews a session shortly before token expiration and shares one refresh request', async () => {
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const expiringToken = `${encode({ alg: 'none' })}.${encode({ exp: Math.floor(Date.now() / 1000) + 60 })}.signature`;
    const renewedToken = `${encode({ alg: 'none' })}.${encode({ exp: Math.floor(Date.now() / 1000) + 604800 })}.signature`;
    localStorage.setItem('pp_token', expiringToken);

    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ token: renewedToken }), {
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(Promise.all([
      authService.ensureFreshSession(),
      authService.ensureFreshSession(),
    ])).resolves.toEqual([renewedToken, renewedToken]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/refresh');
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${expiringToken}`);
    expect(localStorage.getItem('pp_token')).toBe(renewedToken);
    expect(localStorage.getItem('auth_token')).toBe(renewedToken);
    expect(localStorage.getItem('pp.jwt')).toBe(renewedToken);
  });

  it('revokes server sessions with the current token before local logout', async () => {
    localStorage.setItem('pp_token', 'active-token');
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await authService.revokeSessions();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/logout');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization)
      .toBe('Bearer active-token');
    expect(localStorage.getItem('pp_token')).toBe('active-token');

    authService.logout();
    expect(localStorage.getItem('pp_token')).toBeNull();
  });

  it('does not call logout endpoint without a local session', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    await authService.revokeSessions();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
