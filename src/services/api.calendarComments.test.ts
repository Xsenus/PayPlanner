import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';

describe('CAL-05 calendar comments', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads a fresh preview and revokes visibility without deleting the CRM comment', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ comments: [], truncated: true }))
      .mockResolvedValueOnce(Response.json({ id: 48, taskJournalItemId: 32, isExternalCalendarVisible: false }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await apiService.getTaskCalendarCommentPreview(32)).truncated).toBe(true);
    expect((await apiService.revokeTaskCalendarComment(32, 48)).isExternalCalendarVisible).toBe(false);
    expect(fetchMock.mock.calls.map(([url, options]) => [
      String(url).split('/tasks/').at(-1), options?.method ?? 'GET', options?.body,
    ])).toEqual([
      ['32/comments/calendar-preview', 'GET', undefined],
      ['32/comments/48/calendar-visibility', 'DELETE', undefined],
    ]);
    expect(fetchMock.mock.calls[0][1]?.cache).toBe('no-store');
  });
});
