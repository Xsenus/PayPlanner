// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./api', () => ({
  apiService: {
    getRolePermissions: vi.fn(),
    updateRolePermissions: vi.fn(),
    resetRolePermissions: vi.fn(),
  },
}));

describe('permissionsService', () => {
  beforeEach(() => vi.clearAllMocks());
  it('does not restore stale rights when a pending refresh completes after a role is saved', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { defaultRolePermissions } = await import('../types/permissions');
    const { refreshRolePermissions, setRolePermissions, getRolePermissions } = await import('./permissionsService');
    let resolveOld!: (value: typeof defaultRolePermissions) => void;
    vi.mocked(apiService.getRolePermissions).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    vi.mocked(apiService.updateRolePermissions).mockResolvedValue(undefined as never);
    const oldRefresh = refreshRolePermissions(83);
    const restricted = structuredClone(defaultRolePermissions);
    restricted.accounts.canView = false;
    vi.mocked(apiService.getRolePermissions).mockResolvedValueOnce(restricted);
    expect(await setRolePermissions(83, restricted)).toBe(true);
    resolveOld(defaultRolePermissions);
    await oldRefresh;
    expect(getRolePermissions(83).accounts.canView).toBe(false);
  });
  it.each(['server-adjusted', 'read-failed', 'newer-realtime'] as const)('uses only confirmed rights after a role save (%s)', async mode => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { defaultRolePermissions } = await import('../types/permissions');
    const { setRolePermissions, getRolePermissions, hasConfirmedRolePermissions, refreshRolePermissionsAfterSignal } = await import('./permissionsService');
    const draft = structuredClone(defaultRolePermissions);
    draft.companyProfile.canView = true;
    const saved = structuredClone(draft);
    saved.companyProfile.canView = false;
    vi.mocked(apiService.updateRolePermissions).mockResolvedValueOnce(undefined);
    let confirmRights!: (value: typeof draft) => void;
    let rejectRead!: (error: Error) => void;
    vi.mocked(apiService.getRolePermissions).mockReturnValueOnce(new Promise((resolve, reject) => {
      confirmRights = resolve;
      rejectRead = reject;
    }));
    const saving = setRolePermissions(83, draft);
    await vi.waitFor(() => expect(apiService.getRolePermissions).toHaveBeenCalledExactlyOnceWith(83));
    expect(hasConfirmedRolePermissions(83)).toBe(false);
    expect(getRolePermissions(83).companyProfile.canView).toBe(false);
    if (mode === 'newer-realtime') {
      vi.mocked(apiService.getRolePermissions).mockResolvedValueOnce(saved);
      await refreshRolePermissionsAfterSignal(83, new CustomEvent('permissions', {
        detail: { source: 'realtime', reason: 'role-permissions-changed' },
      }));
      confirmRights(draft);
    } else if (mode === 'read-failed') rejectRead(new Error('Нет связи'));
    else confirmRights(saved);
    expect(await saving).toBe(mode !== 'read-failed');
    expect(hasConfirmedRolePermissions(83)).toBe(mode !== 'read-failed');
    expect(getRolePermissions(83).companyProfile.canView).toBe(false);
    expect(apiService.updateRolePermissions).toHaveBeenCalledOnce();
  });

  it.each([
    ['update', 'network'], ['update', 'server'], ['reset', 'network'], ['reset', 'timeout'], ['update', 'rejected'],
  ] as const)('rechecks a role after a %s loses its confirmed result (%s)', async (action, failure) => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { defaultRolePermissions } = await import('../types/permissions');
    const service = await import('./permissionsService');
    const role = 83;
    const earlierVersion = '"' + 'A'.repeat(64) + '"';
    const laterVersion = '"' + 'B'.repeat(64) + '"';
    const earlier = structuredClone(defaultRolePermissions);
    earlier.accounts.canView = true;
    earlier.acts.canView = true;
    earlier.payments.canView = true;
    const latest = structuredClone(earlier);
    latest.payments.canView = false;
    const first = { ...earlier, snapshotVersion: earlierVersion };
    const fresh = { ...latest, snapshotVersion: laterVersion };
    const read = vi.mocked(apiService.getRolePermissions);
    read.mockResolvedValueOnce(first);
    await service.refreshRolePermissions(role);
    const error = failure === 'network' ? new TypeError('Failed to fetch')
      : new Error(failure === 'server' ? 'HTTP 503 Service Unavailable'
        : failure === 'timeout' ? 'HTTP 408 Request Timeout' : 'HTTP 412 Precondition Failed');
    const write = action === 'update' ? apiService.updateRolePermissions : apiService.resetRolePermissions;
    vi.mocked(write).mockRejectedValueOnce(error);
    if (failure === 'rejected') {
      await expect(service.setRolePermissions(role, latest, earlierVersion)).rejects.toBe(error);
      expect(service.hasConfirmedRolePermissions(role)).toBe(true);
      expect(service.getRolePermissionsVersion(role)).toBe(earlierVersion);
      expect(service.getRolePermissions(role).payments.canView).toBe(true);
      expect(read).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledTimes(1);
      return;
    }

    let releaseEarlier!: (value: typeof first) => void;
    read.mockReturnValueOnce(new Promise(resolve => { releaseEarlier = resolve; }));
    const olderRead = service.refreshRolePermissions(role);
    await expect(action === 'update' ? service.setRolePermissions(role, latest, earlierVersion)
      : service.resetRolePermissions(role, earlierVersion)).rejects.toBe(error);
    expect(service.hasConfirmedRolePermissions(role)).toBe(false);
    expect(service.getRolePermissionsVersion(role)).toBeUndefined();
    expect(service.hasLoadedRolePermissions(role)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);

    read.mockResolvedValueOnce(fresh);
    await service.refreshRolePermissions(role);
    releaseEarlier(first);
    await olderRead;
    expect(service.hasConfirmedRolePermissions(role)).toBe(true);
    expect(service.getRolePermissionsVersion(role)).toBe(laterVersion);
    expect(service.getRolePermissions(role)).toMatchObject({
      accounts: { canView: true }, acts: { canView: true }, payments: { canView: false },
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('allows a fresh request after reset while ignoring the older response', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { defaultRolePermissions } = await import('../types/permissions');
    const { refreshRolePermissions, resetRolePermissions, getRolePermissions } = await import('./permissionsService');
    let resolveOld!: (value: typeof defaultRolePermissions) => void;
    vi.mocked(apiService.getRolePermissions).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const restricted = structuredClone(defaultRolePermissions);
    restricted.accounts.canView = false;
    vi.mocked(apiService.getRolePermissions).mockResolvedValueOnce(restricted);
    vi.mocked(apiService.resetRolePermissions).mockResolvedValue(undefined as never);
    const oldRefresh = refreshRolePermissions(84);
    await resetRolePermissions(84);
    await refreshRolePermissions(84);
    resolveOld(defaultRolePermissions);
    await oldRefresh;
    expect(getRolePermissions(84).accounts.canView).toBe(false);
    expect(apiService.getRolePermissions).toHaveBeenCalledTimes(2);
  });
  it('preserves request analytics explicitly granted by the server and restricts missing grants', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { getRolePermissions, refreshRolePermissions } = await import('./permissionsService');
    expect(getRolePermissions(undefined).requests.canViewAnalytics).toBe(false);
    vi.mocked(apiService.getRolePermissions).mockResolvedValue({
      requests: { canView: true, canViewAnalytics: true, viewScope: 'own' },
    } as never);
    await refreshRolePermissions(81);
    expect(getRolePermissions(81).requests.canViewAnalytics).toBe(true);
    expect(getRolePermissions(81).requests.viewScope).toBe('own');
    vi.mocked(apiService.getRolePermissions).mockResolvedValue({ requests: { canView: true } } as never);
    await refreshRolePermissions(82);
    expect(getRolePermissions(82).requests.canViewAnalytics).toBe(false);
  });

  it('keeps permissions restricted when role id is not available yet', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { getRolePermissions, hasLoadedRolePermissions } = await import('./permissionsService');

    const permissions = getRolePermissions(undefined);

    expect(permissions.tasks.canView).toBe(false);
    expect(permissions.tasks.canEditOthers).toBe(false);
    expect(permissions.tasks.canCompleteOthers).toBe(false);
    expect(permissions.tasks.canDeleteOthers).toBe(false);
    expect(permissions.clients.canView).toBe(false);
    expect(permissions.payments.canView).toBe(false);
    expect(hasLoadedRolePermissions(undefined)).toBe(true);
    expect(apiService.getRolePermissions).not.toHaveBeenCalled();
  });

  it('keeps role permissions restricted while server permissions are loading', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    vi.mocked(apiService.getRolePermissions).mockResolvedValue({
      tasks: {
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: false,
        canExport: false,
        viewScope: 'own',
        canEditOthers: true,
        canCompleteOthers: false,
        canDeleteOthers: true,
      },
    } as never);

    const {
      getRolePermissions,
      hasLoadedRolePermissions,
      refreshRolePermissions,
    } = await import('./permissionsService');

    const initial = getRolePermissions(42);

    expect(initial.tasks.canView).toBe(false);
    expect(initial.payments.canView).toBe(false);
    expect(hasLoadedRolePermissions(42)).toBe(false);
    expect(apiService.getRolePermissions).toHaveBeenCalledWith(42);

    await refreshRolePermissions(42);
    const loaded = getRolePermissions(42);

    expect(loaded.tasks.canView).toBe(true);
    expect(loaded.tasks.canEditOthers).toBe(true);
    expect(loaded.tasks.canCompleteOthers).toBe(false);
    expect(loaded.tasks.canDeleteOthers).toBe(true);
    expect(loaded.payments.canView).toBe(false);
    expect(hasLoadedRolePermissions(42)).toBe(true);
  });

  it('distinguishes a failed refresh from confirmed restricted rights', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    const { getRolePermissions, hasConfirmedRolePermissions, refreshRolePermissions } = await import('./permissionsService');
    vi.mocked(apiService.getRolePermissions)
      .mockResolvedValueOnce({ accounts: { canView: true } } as never)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({} as never);
    await refreshRolePermissions(93);
    expect(hasConfirmedRolePermissions(93)).toBe(true);
    expect(getRolePermissions(93).accounts.canView).toBe(true);
    await refreshRolePermissions(93);
    expect(hasConfirmedRolePermissions(93)).toBe(false);
    expect(getRolePermissions(93).accounts.canView).toBe(false);
    await refreshRolePermissions(93);
    expect(hasConfirmedRolePermissions(93)).toBe(true);
    expect(getRolePermissions(93).accounts.canView).toBe(false);
  });

  it('does not open missing sections when the server returns a partial permissions dto', async () => {
    vi.resetModules();
    const { apiService } = await import('./api');
    vi.mocked(apiService.getRolePermissions).mockResolvedValue({
      clients: {
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: false,
        canExport: false,
        viewScope: 'own',
      },
    } as never);

    const { refreshRolePermissions, getRolePermissions } = await import('./permissionsService');

    await refreshRolePermissions(7);
    const permissions = getRolePermissions(7);

    expect(permissions.clients.canView).toBe(true);
    expect(permissions.cases.canView).toBe(false);
    expect(permissions.accounts.canView).toBe(false);
    expect(permissions.payments.canView).toBe(false);
    expect(permissions.roles.canView).toBe(false);
  });
});
