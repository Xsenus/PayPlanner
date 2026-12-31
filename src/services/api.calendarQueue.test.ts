import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';

describe('CAL-03 calendar queue', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps 64-bit cursors and posts only the exact request ID', async () => {
    const id = '9007199254740993';
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ items: [], pending: 0, nextBeforeId: id }))
      .mockResolvedValueOnce(Response.json({ items: [], pending: 0, nextBeforeId: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const page = await apiService.getCalendarSyncQueue();
    await apiService.getCalendarSyncQueue(page.nextBeforeId!);
    await apiService.retryCalendarSyncRequest(id);
    expect(fetchMock.mock.calls.map(([url, options]) => [
      String(url).split('/calendar-sync/').at(-1), options?.method ?? 'GET', options?.body,
    ])).toEqual([
      ['queue', 'GET', undefined],
      [`queue?beforeId=${id}`, 'GET', undefined],
      [`queue/${id}/retry`, 'POST', undefined],
    ]);
    expect(fetchMock.mock.calls.slice(0, 2).every(([, options]) => options?.cache === 'no-store')).toBe(true);
  });
});
