import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';

describe('sales request transport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('queries a bounded journal with only selected filters and keeps the request reference', async () => {
    const page = { page: 2, pageSize: 25, total: 26, items: [{ id: 8, salesRequestId: 42, kind: 'Created', createdAt: '2026-01-01T00:00:00Z' }] };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(page));
    vi.stubGlobal('fetch', fetch);
    const result = await apiService.getSalesRequestJournal({ from: '2026-01-01', to: undefined, kind: 'Created', page: 2, pageSize: 25 });
    const url = new URL(String(fetch.mock.calls[0][0]), 'https://example.test');
    expect(url.pathname).toMatch(/\/requests\/journal$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({ from: '2026-01-01', kind: 'Created', page: '2', pageSize: '25' });
    expect(result).toEqual(page);
  });

  it('omits automatic defaults and preserves explicit fields on creation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ id: 42 }));
    vi.stubGlobal('fetch', fetch);
    const base = { clientId: 12, source: 'Site' as const, summary: 'Пример' };
    await apiService.createSalesRequest({ ...base, type: undefined, responsibleUserId: undefined, comment: undefined });
    const explicit = { ...base, type: 'Fixed' as const, responsibleUserId: 5, comment: 'Комментарий' };
    await apiService.createSalesRequest(explicit);
    expect(fetch.mock.calls.map(([, options]) => JSON.parse(String(options?.body)))).toEqual([base, explicit]);
  });
});
