import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../test/documentCopySession';
import { ApiHttpFailure, apiService } from './api';
import { AuthSessionChangedError, authService } from './authService';

const csv = '\uFEFFНомер;Сумма\r\nА-1;100,00\r\n';
const mime = 'text/csv; charset=utf-8';
const filtered = { scope: 'filtered' } as const;
const options = () => ({ signal: new AbortController().signal });
const file = (disposition = 'attachment; filename="acts-20261227.csv"') => new Response(csv, {
  headers: { 'Content-Type': mime, 'Content-Disposition': disposition },
});

describe('DOC-10 acts CSV', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  beforeEach(() => {
    session = documentCopyTestSession();
    vi.spyOn(authService, 'ensureFreshSession').mockImplementation(async () => localStorage.getItem('pp_token'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    session.restore();
  });

  it('uses the same filters for the list, summary and both exports, with exact ordered page IDs only in page mode', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ totalCount: 2 }))
      .mockResolvedValueOnce(file())
      .mockResolvedValueOnce(file("attachment; filename*=UTF-8''acts-%70age-2.csv"));
    vi.stubGlobal('fetch', fetch);
    const filters = {
      from: '2026-01-01', to: '2026-02-02', status: 'Created', workflowStatus: 'Draft',
      type: 'Income', clientId: 1, clientIds: '1,2', legalEntityId: 7, caseId: 8, contractId: 9,
      invoiceId: 10, paymentId: 11, responsibleId: 12, search: 'Счёт + №3 & #4',
    } as const;
    const sort = { sortBy: 'amount', sortDir: 'desc' } as const;
    const params = { ...filters, ...sort, page: 2, pageSize: 20, pageIds: '51,47', includeLineItems: true, canExport: true };
    const { signal } = options();
    await apiService.getActs(params, { signal });
    await apiService.getActsSummary(params, { signal });
    const result = await apiService.exportActsCsv({ ...params, scope: 'filtered' }, { signal });
    const page = await apiService.exportActsCsv({ ...params, scope: 'page' }, { signal });
    expect(result.fileName).toBe('acts-20261227.csv');
    expect(page.fileName).toBe('acts-page-2.csv');
    expect(Array.from(new Uint8Array(await result.blob.arrayBuffer()))).toEqual(Array.from(new TextEncoder().encode(csv)));
    expect(fetch).toHaveBeenCalledTimes(4);
    const urls = fetch.mock.calls.map(([url]) => new URL(String(url), 'http://fixture.test'));
    const [list, summary, allRows, pageRows] = urls.map(url => Object.fromEntries(url.searchParams));
    expect(summary).toEqual(Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, String(value)])));
    expect(list).toEqual({ ...summary, ...sort, page: '2', pageSize: '20', includeLineItems: 'true' });
    expect(allRows).toEqual({ ...summary, ...sort, scope: 'filtered' });
    expect(pageRows).toEqual({ ...summary, ...sort, page: '2', pageSize: '20', pageIds: '51,47', scope: 'page' });
    for (const index of [2, 3]) {
      const init = fetch.mock.calls[index][1];
      expect(urls[index].pathname).toMatch(/\/acts\/export\.csv$/);
      expect(init).toMatchObject({ method: 'GET', signal, cache: 'no-store', redirect: 'error' });
      const headers = new Headers(init?.headers);
      expect(headers.get('Accept')).toBe('text/csv');
      expect(headers.get('Authorization')).toBe(`Bearer ${localStorage.getItem('pp_token')}`);
    }
  });

  it('never falls back to the entire list for a missing page snapshot', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(apiService.exportActsCsv({ scope: 'page', pageIds: ' ' }, options())).rejects.toMatchObject({ status: 409 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['acts-file.html', 'other.csv', 'acts-../data.csv', 'acts-one%0d%0atwo.csv'])('replaces unsafe filename %s', async name => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(file(`attachment; filename*=UTF-8''${name}`)));
    const result = await apiService.exportActsCsv(filtered, options());
    expect(result.fileName).toBe('acts-export.csv');
  });

  it.each([
    [200, 'text/html', '<html>'],
    [200, 'text/csv; charset=windows-1251', 'bad charset'],
    [200, 'text/csv-unsupported; charset=utf-8', 'bad MIME'],
    [200, mime, '\uFEFF <!DOCTYPE html><html>'],
    [200, mime, ''],
    [200, mime, '\uFEFF \r\n'],
    [206, mime, 'partial'],
  ] as const)('rejects incomplete HTTP %s or invalid %s replies', async (status, type, content) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(content, { status, headers: { 'Content-Type': type } })));
    await expect(apiService.exportActsCsv(filtered, options())).rejects.toMatchObject({ status });
  });

  it.each([
    [204, 'нет актов'], [400, '5000'], [401, 'Сессия'], [403, 'прав'], [409, 'страницы'], [503, 'позже'],
  ] as const)('keeps HTTP %s with a safe localized explanation', async (status, message) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response(status === 204 ? null : 'private', { status })));
    const result = apiService.exportActsCsv(filtered, options());
    await expect(result).rejects.toBeInstanceOf(ApiHttpFailure);
    await expect(result).rejects.toMatchObject({ status, message: expect.stringContaining(message) });
    await expect(result).rejects.not.toThrow('private');
  });

  it.each(['request', 'body'])('does not expose raw transport errors while reading the %s', async stage => {
    const response = file();
    const error = new TypeError('private');
    vi.spyOn(response, 'blob').mockRejectedValue(error);
    vi.stubGlobal('fetch', stage === 'request' ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue(response));
    await expect(apiService.exportActsCsv(filtered, options())).rejects.toMatchObject({
      status: 0, message: expect.stringContaining('позже'),
    });
  });

  it('does not dispatch a cancelled request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(apiService.exportActsCsv(filtered, controller)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['abort', 'actor', 'login', 'logout', 'refresh'] as const)('checks %s again after reading the file', async change => {
    const response = file();
    const controller = new AbortController();
    const read = response.blob.bind(response);
    vi.spyOn(response, 'blob').mockImplementation(async () => {
      const blob = await read();
      if (change === 'abort') controller.abort();
      else if (change === 'refresh') session.refresh();
      else session.replace(change);
      return blob;
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const result = apiService.exportActsCsv(filtered, controller);
    if (change === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    else if (change === 'refresh') await expect(result).resolves.toMatchObject({ fileName: 'acts-20261227.csv' });
    else await expect(result).rejects.toBeInstanceOf(AuthSessionChangedError);
  });
});
