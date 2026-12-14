import type {
  PersonalSecuritySettings, SecurityDevice, SecurityDeviceSettings, SecurityEvent, SecurityMe, SecurityPage,
  SecurityPolicy, SecurityQuery, SecuritySession, SecuritySummary, SecurityUser, SecurityUserPolicy,
} from '../types/securityCenter';

type SecurityRequest = <T>(path: string, options?: RequestInit & { expectedStatus?: number }) => Promise<T>;

export function createSecurityCenterService(request: SecurityRequest) {
  const read = <T>(path: string, signal?: AbortSignal) =>
    request<T>(`/security/${path}`, { cache: 'no-store', signal });
  const write = <T>(method: 'POST' | 'PUT', path: string, data?: unknown, expectedStatus = 200) =>
    request<T>(`/security/${path}`, { method, cache: 'no-store', expectedStatus, body: data === undefined ? undefined : JSON.stringify(data) });
  const writeEmpty = (method: 'POST' | 'PUT', path: string, data?: unknown) => write<void>(method, path, data, 204);
  const list = <T>(path: string) => (query: SecurityQuery, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
    return read<SecurityPage<T>>(`${path}?${params}`, signal);
  };

  return {
    me: (signal?: AbortSignal) => read<SecurityMe>('me', signal),
    activity: (signal?: AbortSignal) =>
      request<SecurityMe>('/security/activity', { method: 'POST', cache: 'no-store', signal }),
    saveMe: ({ idleMinutes, dailyReauth, notifyNewDevice, notifySwitch, trustedOnly, singleSession, restrictHours, accessStart, accessEnd }: PersonalSecuritySettings) =>
      write<SecurityMe>('PUT', 'me', { idleMinutes, dailyReauth, notifyNewDevice, notifySwitch, trustedOnly, singleSession, restrictHours, accessStart, accessEnd }),
    savePin: (pin: string) => writeEmpty('POST', 'pin', { pin }),
    savePolicy: ({ retentionDays, workStart, workEnd, alertAdmins }: SecurityPolicy) =>
      write<SecurityMe>('PUT', 'policy', { retentionDays, workStart, workEnd, alertAdmins }),
    summary: (signal?: AbortSignal) => read<SecuritySummary>('summary', signal),
    users: (signal?: AbortSignal) => read<SecurityUser[]>('users', signal),
    saveUserPolicy: (id: number, { requireTotp, trustedOnly, singleSession }: SecurityUserPolicy) =>
      writeEmpty('PUT', `users/${id}/policy`, { requireTotp, trustedOnly, singleSession }),
    events: list<SecurityEvent>('events'),
    sessions: list<SecuritySession>('sessions'),
    devices: list<SecurityDevice>('devices'),
    revoke: (id: string) => writeEmpty('POST', `sessions/${encodeURIComponent(id)}/revoke`),
    revokeAll: (userId: number) => writeEmpty('POST', `users/${userId}/revoke-all`),
    saveDevice: (id: string, { userId, name, trusted, blocked }: SecurityDeviceSettings) =>
      writeEmpty('PUT', `devices/${encodeURIComponent(id)}`, { userId, name, trusted, blocked }),
    review: (id: number, comment: string, mute: boolean) =>
      writeEmpty('POST', `events/${id}/review`, { comment, mute }),
    beginTotp: () => write<{ secret: string; qrCode?: string }>('POST', 'totp/begin', {}),
    enableTotp: (code: string) => write<{ recoveryCodes: string[] }>('POST', 'totp/enable', { code }),
    disableTotp: (code: string) => writeEmpty('POST', 'totp/disable', { code }),
  };
}
