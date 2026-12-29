import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';

describe('task comment request IDs', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('preserves the original request body for callers without an ID', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id: 501 }));
    vi.stubGlobal('fetch', request);

    await apiService.createTaskJournalComment(101, 'Без ключа');

    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0];
    expect(String(url).endsWith('/tasks/101/comments')).toBe(true);
    expect(options?.method).toBe('POST');
    expect(options?.body).toBe(JSON.stringify({ text: 'Без ключа', isExternalCalendarVisible: false }));
  });

  it('sends the caller ID unchanged and never retries a lost acknowledgement on its own', async () => {
    const request = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({ id: 501 }));
    vi.stubGlobal('fetch', request);
    const clientRequestId = 'b9f762a9-228d-4517-bf7a-f15c81267ce4';
    const send = () => apiService.createTaskJournalComment(101, 'Комментарий', true, clientRequestId);

    await expect(send()).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    await expect(send()).resolves.toMatchObject({ id: 501 });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [url, options] of request.mock.calls) {
      expect(String(url).endsWith('/tasks/101/comments')).toBe(true);
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body))).toEqual({ text: 'Комментарий', isExternalCalendarVisible: true, clientRequestId });
    }
  });
});
