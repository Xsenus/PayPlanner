import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskJournalUpsertPayload } from '../utils/taskJournalStore';
import { apiService, ApiHttpFailure } from './api';

describe('CAL-06 task schedule API', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const draft = {
    dueAt: '2026-06-06T12:00:00Z', expectedDueAt: '2026-06-06T10:00:00Z',
    expectedScheduleVersion: '2026-06-05T11:00:00.1234567Z',
    plannedDurationMinutes: 90, expectedPlannedDurationMinutes: 60,
  } as TaskJournalUpsertPayload;

  it('requires an explicit PUT after a cancellable preview and keeps the original schedule precision', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ scheduleConfirmationToken: 'consent' }))
      .mockResolvedValueOnce(Response.json({ id: 101 }));
    vi.stubGlobal('fetch', request);
    const controller = new AbortController();
    const preview = await apiService.previewTaskSchedule(101, draft, { signal: controller.signal });
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0];
    expect(String(url).endsWith('/tasks/101/schedule-preview')).toBe(true);
    expect(options).toMatchObject({ method: 'POST', body: JSON.stringify(draft) });
    expect(options?.signal).toBeTruthy();
    controller.abort();
    expect(options?.signal?.aborted).toBe(true);
    const confirmed = { ...draft, scheduleConfirmationToken: preview.scheduleConfirmationToken! };
    await apiService.updateTaskJournalItem(101, confirmed);
    expect(request.mock.calls[1][1]).toMatchObject({ method: 'PUT', body: JSON.stringify(confirmed) });
  });

  it('exposes only a confirmation token and does not repeat a rejected update', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      code: 'scheduleConflict', scheduleConfirmationToken: 'consent', message: 'PRIVATE', title: 'PRIVATE', id: 923,
    }, { status: 409 }));
    vi.stubGlobal('fetch', request);
    const failure = await apiService.updateTaskJournalItem(101, draft).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiHttpFailure);
    expect((failure as ApiHttpFailure).details).toEqual({ code: 'scheduleConflict', scheduleConfirmationToken: 'consent' });
    expect(String(failure)).not.toMatch(/PRIVATE|consent|923/);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    [409, 'staleSchedule', 'consent'], [409, 'deadlineRequestRequired', 'consent'],
    [409, 'scheduleConflict', ' '], [409, 'scheduleConflict', 'x'.repeat(1025)],
    [403, 'scheduleConflict', 'consent'],
  ] as const)('does not treat %i %s as valid confirmation with an invalid response', async (status, code, token) => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      code, scheduleConfirmationToken: token, message: 'Отказ',
    }, { status }));
    vi.stubGlobal('fetch', request);
    await expect(apiService.updateTaskJournalItem(101, draft)).rejects.toMatchObject({ status, details: undefined });
    expect(request).toHaveBeenCalledOnce();
  });
});
