import { describe, expect, it, vi } from 'vitest';
import { createSecurityCenterService } from './securityCenter';

describe('securityCenter transport', () => {
  it('separates personal settings, device ownership and administrator capabilities', async () => {
    const request = vi.fn().mockResolvedValue(undefined);
    const service = createSecurityCenterService(request);
    const personal = { idleMinutes: 15, dailyReauth: true, notifyNewDevice: false, notifySwitch: true,
      trustedOnly: true, singleSession: false, restrictHours: true, accessStart: 8, accessEnd: 19 };
    const policy = { retentionDays: 120, workStart: 9, workEnd: 20, alertAdmins: true };
    const employee = { requireTotp: true, trustedOnly: true, singleSession: false };
    const device = { userId: 7, name: 'Тестовое', trusted: true, blocked: false };
    const mixed = { ...personal, ...policy, ...employee, ...device, admin: true, totpEnabled: true };
    await service.saveMe(mixed);
    await service.savePolicy(mixed);
    await service.saveUserPolicy(7, mixed);
    await service.saveDevice('id/+&', mixed);
    expect(request.mock.calls.map(([url, init]) => [url, init.method, init.cache, JSON.parse(init.body)])).toEqual([
      ['/security/me', 'PUT', 'no-store', personal],
      ['/security/policy', 'PUT', 'no-store', policy],
      ['/security/users/7/policy', 'PUT', 'no-store', employee],
      ['/security/devices/id%2F%2B%26', 'PUT', 'no-store', device],
    ]);
  });

  it('sends PIN and second factors only in request bodies and never caches responses', async () => {
    const request = vi.fn().mockResolvedValue(undefined);
    const service = createSecurityCenterService(request);
    await service.savePin('012345');
    await service.savePin('');
    await service.beginTotp();
    await service.enableTotp('098765');
    await service.disableTotp('backup-code');
    await service.review(10, 'Сверено', true);
    await service.revoke('a+b');
    await service.revokeAll(7);
    expect(request.mock.calls.map(([url, init]) => [url, init.body && JSON.parse(init.body)])).toEqual([
      ['/security/pin', { pin: '012345' }], ['/security/pin', { pin: '' }],
      ['/security/totp/begin', {}], ['/security/totp/enable', { code: '098765' }],
      ['/security/totp/disable', { code: 'backup-code' }], ['/security/events/10/review', { comment: 'Сверено', mute: true }],
      ['/security/sessions/a%2Bb/revoke', undefined], ['/security/users/7/revoke-all', undefined],
    ]);
    expect(request.mock.calls.every(([, init]) => init.cache === 'no-store' && init.method === 'POST')).toBe(true);
    expect(request.mock.calls.map(([, init]) => init.expectedStatus)).toEqual([204, 204, 200, 200, 204, 204, 204, 204]);
  });

  it('preserves filter boundaries and abort signals, omitting missing filters', async () => {
    const request = vi.fn().mockResolvedValue(undefined);
    const service = createSecurityCenterService(request);
    const { signal } = new AbortController();
    await service.events({ userId: 7, deviceId: undefined, sessionId: 'a+&b', kind: 'activity', page: 3, pageSize: 15 }, signal);
    await service.sessions({ activeOnly: true, page: 1, pageSize: 30 }, signal);
    await service.devices({ page: 1, pageSize: 30 }, signal);
    await service.me(signal);
    await service.users(signal);
    await service.summary(signal);
    await service.activity(signal);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/security/events?userId=7&sessionId=a%2B%26b&kind=activity&page=3&pageSize=15',
      '/security/sessions?activeOnly=true&page=1&pageSize=30', '/security/devices?page=1&pageSize=30',
      '/security/me', '/security/users', '/security/summary', '/security/activity',
    ]);
    expect(request.mock.calls.every(([, init]) => init.cache === 'no-store' && init.signal === signal)).toBe(true);
    expect(request).toHaveBeenLastCalledWith('/security/activity', { method: 'POST', cache: 'no-store', signal });
  });
});
