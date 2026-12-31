import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';
import { AuthSessionChangedError } from './authService';
import { documentCopyTestSession } from '../test/documentCopySession';

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { session = documentCopyTestSession(); });
afterEach(() => { session.restore(); vi.unstubAllGlobals(); });

type ReadOptions = { signal?: AbortSignal };
const reads: { name: string; path: string; call: (options?: ReadOptions) => Promise<unknown> }[] = [
  { name: 'case', path: '/v2/cases/15', call: options => apiService.getCaseV2(15, options) },
  { name: 'features', path: '/features', call: options => apiService.getFeatureFlags(options) },
  { name: 'timeline', path: '/v2/cases/15/timeline', call: options => apiService.getCaseTimeline(15, options) },
  { name: 'conversation', path: '/v2/cases/15/conversation', call: options => apiService.getCaseConversation(15, options) },
  { name: 'finance', path: '/v2/cases/15/finance', call: options => apiService.getCaseFinance(15, options) },
  { name: 'finance registry', path: '/v2/cases/15/finance/registry\\?page=2&pageSize=10&companyId=0&kind=act&sort=amountAsc',
    call: options => apiService.getCaseFinanceRegistry(15, { page: 2, pageSize: 10, companyId: 0, kind: 'act', sort: 'amountAsc' }, options) },
  { name: 'sync logs', path: '/v2/cases/15/court-sync/logs', call: options => apiService.getCaseCourtSyncLogs(15, options) },
  { name: 'instances', path: '/v2/cases/15/court-instances', call: options => apiService.getCaseCourtInstances(15, options) },
  { name: 'events', path: '/v2/cases/15/court-events', call: options => apiService.getCaseCourtEvents(15, options) },
  { name: 'deadlines', path: '/v2/cases/15/procedural-deadlines', call: options => apiService.getCaseProceduralDeadlines(15, options) },
  { name: 'document types', path: '/v2/cases/document-types', call: options => apiService.getCaseDocumentTypes(options) },
  { name: 'external approval', path: '/v2/cases/15/work-order/external-approval', call: options => apiService.getExternalWorkOrderApproval(15, options) },
  { name: 'court directory', path: '/v2/cases/court-directory', call: options => apiService.getCaseCourtDirectory(false, options) },
  { name: 'court parties', path: '/v2/cases/15/court-parties', call: options => apiService.getCaseCourtParties(15, false, options) },
];

describe('court link transport', () => {
  it('posts the exact source snapshot in the body and preserves the case-only null target', async () => {
    const result = { caseId: 15, instanceId: null, caseDetached: true, instanceDetached: false, monitoringEnabled: false };
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(result));
    vi.stubGlobal('fetch', fetch);
    const payload = { expectedCaseUrl: 'https://court.test/show?id=AbC', instanceId: null, instanceType: null, expectedInstanceUrl: null };
    expect(await apiService.detachCaseCourtSyncCase(15, payload)).toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toMatch(/\/v2\/cases\/15\/court-sync\/detach$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(payload);
  });
});

describe('case finance filters and CSV export', () => {
  const filters = {
    dateFrom: '2026-01-01', dateTo: '2026-03-31', dateField: 'paid', search: 'Счёт №2 + 3 & #7',
    section: 'payments', order: 'asc',
  } as const;

  it('uses the same authorized query for the rows and the complete CSV, without page or permission hints', async () => {
    const csv = 'Документ;Сумма\r\nСчёт;123,45';
    const body = { caseId: 15, canExport: true, filters };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(body))
      .mockResolvedValueOnce(new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } }));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    const params = { ...filters, canExport: true, page: 2 };
    expect(await apiService.getCaseFinance(15, { signal, filters: params })).toEqual(body);
    const blob = await apiService.exportCaseFinanceCsv(15, params, signal);
    expect(await blob.text()).toBe(csv);
    expect(fetch).toHaveBeenCalledTimes(2);
    const urls = fetch.mock.calls.map(([input, init]) => {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init).toMatchObject({ cache: 'no-store', signal, redirect: 'error' });
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${localStorage.getItem('pp_token')}`);
      return new URL(String(input), 'http://fixture.test');
    });
    expect(urls.map(url => url.pathname)).toEqual(['/api/v2/cases/15/finance', '/api/v2/cases/15/finance/export.csv']);
    expect(Object.fromEntries(urls[0].searchParams)).toEqual(filters);
    expect(urls[1].search).toBe(urls[0].search);
  });

  it.each([401, 403, 404, 503])('retains HTTP%s without disclosing the response body', async status => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ message: 'private' }, { status }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiService.exportCaseFinanceCsv(15, {}, new AbortController().signal))
      .rejects.toMatchObject({ status, message: expect.not.stringContaining('private') });
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/v2\/cases\/15\/finance\/export\.csv$/);
  });

  it.each([
    [200, 'application/json', '{}'],
    [200, 'text/html', '<html>'],
    [200, 'text/csv-fake', 'private'],
    [200, 'text/csv', ''],
    [206, 'text/csv', 'partial'],
  ] as const)('rejects HTTP%s with an invalid or incomplete %s file', async (status, type, body) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status, headers: { 'Content-Type': type } })));
    await expect(apiService.exportCaseFinanceCsv(15, filters, new AbortController().signal)).rejects.toMatchObject({ status });
  });

  it('does not dispatch a cancelled download', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(apiService.exportCaseFinanceCsv(15, {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['abort', 'actor'] as const)('discards the blob after a late %s change', async change => {
    const controller = new AbortController();
    const response = new Response('private', { headers: { 'Content-Type': 'text/csv' } });
    vi.spyOn(response, 'blob').mockImplementation(async () => {
      if (change === 'abort') controller.abort();
      else session.replace('actor');
      return new Blob(['private']);
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const result = apiService.exportCaseFinanceCsv(15, {}, controller.signal);
    if (change === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    else await expect(result).rejects.toBeInstanceOf(AuthSessionChangedError);
  });
});

describe('case detail read transport', () => {
  const registryQuery = {
    page: 5, pageSize: 10, companyId: 0, search: ' Счёт №1 &page=2 ', from: '2026-03-05', to: '2026-03-08',
    kind: 'payment', sort: 'amountDesc', differenceCompanyId: 0, differenceDirection: 'Expense', differencePage: 2, differencePageSize: 10,
  } as const;
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  it('uses the same filters for the registry and Excel without limiting the workbook to open pages or one discrepancy', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(
      new Response(new Uint8Array([0x50, 0x4b, 3, 4, 0]), { headers: { 'content-type': xlsx } }));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await apiService.getCaseFinanceRegistry(15, registryQuery, { signal });
    const blob = await apiService.exportCaseFinanceRegistry(15, registryQuery, { signal });
    expect(blob.size).toBe(5);
    expect(blob.type).toBe(xlsx);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [page, file] = fetch.mock.calls.map(([url, init]) => {
      expect(init).toMatchObject({ signal, cache: 'no-store' });
      return new URL(String(url), 'https://example.test');
    });
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      page: '5', pageSize: '10', differenceCompanyId: '0', differenceDirection: 'Expense', differencePage: '2', differencePageSize: '10',
    });
    expect(file.pathname).toBe('/api/v2/cases/15/finance/registry/export.xlsx');
    expect(Object.fromEntries(file.searchParams)).toEqual({
      companyId: '0', search: 'Счёт №1 &page=2', from: '2026-03-05', to: '2026-03-08', kind: 'payment', sort: 'amountDesc',
    });
    expect(new Headers(fetch.mock.calls[1][1]?.headers).get('accept')).toBe(xlsx);
  });

  it.each([403, 404, 503])('preserves HTTP %s when finance export is refused', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(apiService.exportCaseFinanceRegistry(15, registryQuery)).rejects.toMatchObject({ status });
  });

  it('rejects cancelled, foreign-session and non-workbook responses before delivering financial data', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response('html', { headers: { 'content-type': xlsx } }))
      .mockImplementationOnce(async () => {
        session.replace('actor');
        return new Response(new Uint8Array([0x50, 0x4b, 3, 4]), { headers: { 'content-type': xlsx } });
      });
    vi.stubGlobal('fetch', fetch);
    const download = () => apiService.exportCaseFinanceRegistry(15, registryQuery);
    await expect(apiService.exportCaseFinanceRegistry(15, registryQuery, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    await expect(download()).rejects.toThrow('Вместо книги Excel');
    await expect(download()).rejects.toThrow('повреждён');
    await expect(download()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('escapes finance registry search without changing the selected company or dates', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    await apiService.getCaseFinanceRegistry(15, {
      page: 1, pageSize: 20, search: ' Счёт №3 &companyId=8 ', companyId: 7, from: '2026-03-05', to: '2026-03-08',
    });
    const url = new URL(String(fetch.mock.calls[0][0]), 'https://example.test');
    expect(url.searchParams.get('search')).toBe('Счёт №3 &companyId=8');
    expect(url.searchParams.getAll('companyId')).toEqual(['7']);
    expect(url.searchParams.get('from')).toBe('2026-03-05');
    expect(url.searchParams.get('to')).toBe('2026-03-08');
  });

  it.each(reads)('$name preserves legacy URL and JSON while forwarding a current signal without caching', async ({ path, call }) => {
    const body = { source: 'synthetic response' };
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(body));
    vi.stubGlobal('fetch', fetch);
    expect(await call()).toEqual(body);
    const controller = new AbortController();
    expect(await call({ signal: controller.signal })).toEqual(body);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url)).toMatch(new RegExp(`${path}$`));
      expect(init?.body).toBeUndefined();
      expect(init?.method ?? 'GET').toBe('GET');
    }
    expect(fetch.mock.calls[1][1]).toMatchObject({ signal: controller.signal, cache: 'no-store' });
  });

  it.each(reads)('$name does not dispatch an already cancelled read', async ({ call }) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController(); controller.abort();
    await expect(call({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 409, 503])('retains HTTP%s and never repeats the case read', async status => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({ message: 'Дело недоступно' }, { status }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiService.getCaseV2(15)).rejects.toMatchObject({ status });
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/v2/cases/15'))).toHaveLength(1);
  });

  it('preserves explicit archived and inactive filters', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetch);
    await apiService.getCaseCourtDirectory(true);
    await apiService.getCaseCourtParties(15, true);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/v2\/cases\/court-directory\?includeInactive=true$/);
    expect(String(fetch.mock.calls[1][0])).toMatch(/\/v2\/cases\/15\/court-parties\?includeArchived=true$/);
  });

  it('uses only scoped GETs and preserves the exact relative case Yandex folder path', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await apiService.getCaseYandexDiskFolder(15, signal);
    await apiService.listCaseYandexDiskFolder(15, '', 100, 0, signal);
    const path = 'Документы/عقود + #/  ';
    await apiService.listCaseYandexDiskFolder(15, path, 100, 100, signal);
    expect(fetch).toHaveBeenCalledTimes(3);
    const urls = fetch.mock.calls.map(([url, init]) => {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init).toMatchObject({ signal, cache: 'no-store' });
      return new URL(String(url), 'http://fixture.test');
    });
    expect(urls.map(url => url.pathname)).toEqual([
      '/api/yandex-disk/cases/15/folder',
      '/api/yandex-disk/cases/15/folder/resources',
      '/api/yandex-disk/cases/15/folder/resources',
    ]);
    expect(urls[0].search).toBe('');
    expect([...urls[1].searchParams]).toEqual([['path', ''], ['limit', '100'], ['offset', '0']]);
    expect([...urls[2].searchParams]).toEqual([['path', path], ['limit', '100'], ['offset', '100']]);
    expect(urls[2].hash).toBe('');
  });

  it('loads confined case Yandex folder binding options and sends an explicit expected version', async () => {
    const options = { version: null, connections: [{ id: 'fixture', name: 'Тест', rootPath: 'disk:/Корень' }] };
    const success = { version: '56e6b813-8bda-433e-828e-08dcfbdd98b6' };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(options)).mockResolvedValueOnce(Response.json(success));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    expect(await apiService.getCaseYandexDiskBindingOptions(15, signal)).toEqual(options);
    const request = { connectionId: 'fixture', folderPath: 'Документы/عقود + #/  ', expectedVersion: null };
    expect(await apiService.bindCaseYandexDiskFolder(15, request, signal)).toEqual(success);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [metadata, save] = fetch.mock.calls;
    expect(String(metadata[0])).toMatch(/\/api\/yandex-disk\/cases\/15\/folder\/binding-options$/u);
    expect(metadata[1]?.method ?? 'GET').toBe('GET');
    expect(metadata[1]).toMatchObject({ signal, cache: 'no-store' });
    expect(metadata[1]?.body).toBeUndefined();
    expect(String(save[0])).toMatch(/\/api\/yandex-disk\/cases\/15\/folder$/u);
    expect(save[1]).toMatchObject({ method: 'PUT', signal, cache: 'no-store', body: JSON.stringify(request) });
  });
});
