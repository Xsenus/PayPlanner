import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { authService, getAuthSessionEpoch, type User } from './authService';
import { apiService } from './api';

const token = (actor: number, nonce = 'old') => `header.${btoa(JSON.stringify({ sub: String(actor), nonce }))}.signature`;
const sessionToken = (seconds: number, id = 'first') => `header.${btoa(JSON.stringify({
  sub: '1', exp: Math.floor(Date.now() / 1000) + seconds, 'payplanner:session-id': id,
}))}.signature`;
const user = (id: number) => ({ id } as User);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function json(value: unknown) { return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } }); }
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.stubGlobal('crypto', webcrypto); localStorage.setItem('pp_token', token(1)); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });

describe('shared auth-session epoch required by guarded payment creation', () => {
  it('lazily adopts an existing persisted login without logout or a profile/network request', () => {
    const request = vi.fn<typeof fetch>(); vi.stubGlobal('fetch', request);
    const epoch = getAuthSessionEpoch();
    expect(epoch).toBeTruthy(); expect(getAuthSessionEpoch()).toBe(epoch);
    expect(localStorage.getItem('pp_token')).toBe(token(1)); expect(request).not.toHaveBeenCalled();
  });
  it('keeps the same epoch during an ordinary refresh of this login', async () => {
    const epoch = getAuthSessionEpoch();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(json({ token: token(1, 'refreshed') })));
    expect(await authService.ensureFreshSession(true)).toBe(token(1, 'refreshed'));
    expect(getAuthSessionEpoch()).toBe(epoch); expect(localStorage.getItem('pp_token')).toBe(token(1, 'refreshed'));
  });
  it.each([
    { seconds: 60, status: 401 }, { seconds: 60, status: 403 }, { seconds: -1, status: 503 },
  ])('never issues a write after failed refresh (remaining=$seconds, HTTP $status)', async ({ seconds, status }) => {
    localStorage.setItem('pp_token', sessionToken(seconds));
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status }));
    vi.stubGlobal('fetch', request);
    await expect(apiService.securityCenter.revoke('fixture')).rejects.toMatchObject({ status });
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh']);
  });
  it.each(['offline', 'server'])('only falls back to the same still-valid login on a transient error: %s', async kind => {
    const current = sessionToken(60);
    localStorage.setItem('pp_token', current);
    const request = vi.fn<typeof fetch>();
    if (kind === 'offline') request.mockRejectedValueOnce(new TypeError('network unavailable'));
    else request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);
    await apiService.securityCenter.revoke('fixture');
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh', 'revoke']);
    expect(new Headers(request.mock.calls[1][1]?.headers).get('Authorization')).toBe(`Bearer ${current}`);
  });
  it.each(['expired', 'different session'])('does not commit a refresh response with an %s bearer', async reason => {
    const current = sessionToken(60);
    localStorage.setItem('pp_token', current);
    const renewed = reason === 'expired' ? sessionToken(-1) : sessionToken(600, 'second');
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ token: renewed }));
    vi.stubGlobal('fetch', request);
    await expect(apiService.securityCenter.revoke('fixture')).rejects.toThrow();
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh']);
    expect(localStorage.getItem('pp_token')).toBe(current);
  });
  it('refreshes before use if the browser refuses a lock, and rejects a late result after immediate revocation', async () => {
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: '1', exp: 1 }))}.signature`);
    const response = deferred<Response>();
    const request = vi.fn<typeof fetch>().mockReturnValueOnce(response.promise).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new DOMException('Unavailable', 'SecurityError')) } });
    const pending = authService.ensureFreshSession();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await authService.revokeSessions();
    authService.logout();
    response.resolve(json({ token: token(1, 'late') }));
    await expect(pending).rejects.toThrow('Сессия изменилась');
    expect(request.mock.calls.map(([url]) => String(url).split('/').pop())).toEqual(['refresh', 'logout']);
    expect(localStorage.getItem('pp_token')).toBeNull();
  });
  it('does not issue a queued legacy refresh under the next login', async () => {
    localStorage.setItem('pp_token', `header.${btoa(JSON.stringify({ sub: '1', exp: 1 }))}.signature`);
    const release = deferred<void>();
    vi.stubGlobal('navigator', { locks: { request: async (_key: string, _options: LockOptions, run: () => Promise<string>) => {
      await release.promise;
      return run();
    } } });
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', request);
    const pending = authService.ensureFreshSession();
    await authService.completeSignIn(token(2), user(2));
    release.resolve();
    await expect(pending).rejects.toThrow('Сессия изменилась');
    expect(request).not.toHaveBeenCalled();
    expect(localStorage.getItem('pp_token')).toBe(token(2));
  });
  it('does not restore an old token after logout while refresh waits', async () => {
    const response = deferred<Response>(); const request = vi.fn<typeof fetch>().mockReturnValue(response.promise); vi.stubGlobal('fetch', request);
    const refresh = authService.ensureFreshSession(true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    authService.logout(); response.resolve(json({ token: token(1, 'late') }));
    await expect(refresh).rejects.toThrow('Сессия изменилась');
    expect(localStorage.getItem('pp_token')).toBeNull(); expect(getAuthSessionEpoch()).toBeNull();
  });
  it('rejects an old refresh after A→B→A and preserves the newest login token/epoch', async () => {
    const response = deferred<Response>(); const request = vi.fn<typeof fetch>().mockReturnValue(response.promise); vi.stubGlobal('fetch', request);
    const refresh = authService.ensureFreshSession(true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await authService.completeSignIn(token(2), user(2));
    await authService.completeSignIn(token(1, 'new-login'), user(1));
    const newest = getAuthSessionEpoch(); response.resolve(json({ token: token(1, 'late-old-refresh') }));
    await expect(refresh).rejects.toThrow('Сессия изменилась');
    expect(localStorage.getItem('pp_token')).toBe(token(1, 'new-login')); expect(getAuthSessionEpoch()).toBe(newest);
  });
  it('does not return its captured old token from a non-forced refresh after replacement', async () => {
    const expired = `header.${btoa(JSON.stringify({ sub: '1', exp: 1 }))}.signature`;
    localStorage.setItem('pp_token', expired);
    const response = deferred<Response>(); vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockReturnValueOnce(response.promise));
    const refresh = authService.ensureFreshSession(false);
    const rejected = expect(refresh).rejects.toThrow('Сессия изменилась');
    await authService.completeSignIn(token(2), user(2));
    response.resolve(json({ token: token(1, 'old-refresh') })); await rejected;
    expect(localStorage.getItem('pp_token')).toBe(token(2));
  });
  it('starts replacement-epoch refresh independently, and old cleanup cannot clear the new matching job', async () => {
    const first = deferred<Response>(); const second = deferred<Response>();
    const request = vi.fn<typeof fetch>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.stubGlobal('fetch', request);
    const old = authService.ensureFreshSession(true); const oldRejected = expect(old).rejects.toThrow('Сессия изменилась');
    await authService.completeSignIn(token(2), user(2));
    const current = authService.ensureFreshSession(true);
    first.resolve(json({ token: token(1, 'late') })); await oldRejected;
    const joined = authService.ensureFreshSession(true);
    expect(request).toHaveBeenCalledTimes(2);
    second.resolve(json({ token: token(2, 'refreshed') }));
    expect(await current).toBe(token(2, 'refreshed')); expect(await joined).toBe(token(2, 'refreshed'));
    expect(request).toHaveBeenCalledTimes(2);
  });
});
