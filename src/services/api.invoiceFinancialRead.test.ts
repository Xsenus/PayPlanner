import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';
import { authService } from './authService';

function login(actor = 7) {
  localStorage.setItem('pp_token', `synthetic.${btoa(JSON.stringify({ sub: String(actor) }))}.signature`);
  localStorage.setItem('pp.auth-session-epoch.v1', `invoice-financial-read-${actor}`);
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const params = { linkedInvoiceId: 910, page: 2, pageSize: 20 };
const body = { items: [], total: 0, page: 2, pageSize: 20, summary: {} };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); login(); vi.spyOn(authService, 'ensureFreshSession').mockImplementation(async () => localStorage.getItem('pp_token')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('payment contract correction HTTP contract', () => {
  it('only posts separate proposals and decisions, never the invoice or payment', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    const input = { requestId: 'a1', targetContractId: 7, reason: 'Проверено', sourceVersion: 'a', targetVersion: 'b' };
    await apiService.getPaymentContractReview(91, 4, ' Д&/2 ', signal);
    await apiService.proposePaymentContract(91, 4, input);
    await apiService.decidePaymentContract(91, 4, 'a1', 'rejected', 'Уточнить');
    expect(fetch).toHaveBeenCalledTimes(3);
    const paths = fetch.mock.calls.map(([url]) => new URL(String(url), 'https://test.local'));
    const route = '/invoices/91/payments/4/contract-correction';
    expect(paths[0].pathname.endsWith(route)).toBe(true);
    expect(paths[0].searchParams.get('search')).toBe('Д&/2');
    expect(fetch.mock.calls[0][1]).toMatchObject({ signal, cache: 'no-store' });
    expect(fetch.mock.calls[0][1]?.body).toBeUndefined();
    expect(paths[1].pathname.endsWith(route)).toBe(true);
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
    expect(paths[2].pathname.endsWith(route + '/a1/decision')).toBe(true);
    expect(fetch.mock.calls[2][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ decision: 'rejected', comment: 'Уточнить' }) });
  });
});

describe('invoice money read HTTP contract', () => {
  it('loads an approved payment correction from the server without caching or submitting the editor', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await apiService.getPaymentContractPrint(91, 4, signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(String(url), 'https://test.local').pathname.endsWith('/invoices/91/payments/4/contract-correction/print')).toBe(true);
    expect(init).toMatchObject({ signal, cache: 'no-store' });
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
  });

  it.each(['act', 'payment'] as const)('reads saved links for the exact %s without caching or writes', async source => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await apiService.getInvoiceLinksFrom(source, 42, signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(String(url), 'https://test.local').pathname.endsWith(`/invoices/document-links/from-${source}/42`)).toBe(true);
    expect(init?.signal).toBe(signal);
    expect(init?.cache).toBe('no-store');
    expect(init?.method).toBeUndefined();
    expect(init?.body).toBeUndefined();
  });
  it('reads the saved links by invoice card id without a request body or cache', async () => {
    const links = { invoice: { id: 71 }, acts: [], payments: [], contracts: {}, truncated: false };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(links));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    await expect(apiService.getInvoiceDocumentLinks(71, controller.signal)).resolves.toEqual(links);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(String(url), 'https://test.local').pathname).toMatch(/\/invoices\/71\/document-links$/);
    expect(init?.signal).toBe(controller.signal);
    expect(init?.cache).toBe('no-store');
    expect(init?.method).toBeUndefined();
    expect(init?.body).toBeUndefined();
  });

  it('forwards the owned signal, exact canonical/page query and currency/no-store contract without a write', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body)); vi.stubGlobal('fetch', fetch); const controller = new AbortController();
    await expect(apiService.getMoneyOperationsPaged(params, { signal: controller.signal, cache: 'no-store', expectedStatus: 200 })).resolves.toEqual(body);
    expect(fetch).toHaveBeenCalledOnce(); const [url, init] = fetch.mock.calls[0];
    const query = new URL(String(url), 'https://test.local').searchParams;
    expect([...query.entries()]).toEqual([['linkedInvoiceId', '910'], ['page', '2'], ['pageSize', '20']]);
    expect(init?.signal).toBe(controller.signal); expect(init?.cache).toBe('no-store'); expect(init?.method).toBeUndefined(); expect(init?.body).toBeUndefined();
    expect((init?.headers as Record<string, string>)['X-PayPlanner-Currency-Contract']).toBe('1');
  });
  it('preserves the existing no-options caller and currency header', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body)); vi.stubGlobal('fetch', fetch);
    await expect(apiService.getMoneyOperationsPaged(params)).resolves.toEqual(body); expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]?.cache).toBeUndefined(); expect((fetch.mock.calls[0][1]?.headers as Record<string, string>)['X-PayPlanner-Currency-Contract']).toBe('1');
  });
  it('rejects an unconfirmed HTTP202 without trying a broader read', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(body, { status: 202 })); vi.stubGlobal('fetch', fetch);
    await expect(apiService.getMoneyOperationsPaged(params, { expectedStatus: 200 })).rejects.toThrow(); expect(fetch).toHaveBeenCalledOnce();
  });
  it('does not dispatch an already aborted read', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(); vi.stubGlobal('fetch', fetch); const controller = new AbortController(); controller.abort();
    await expect(apiService.getMoneyOperationsPaged(params, { signal: controller.signal })).rejects.toHaveProperty('name', 'AbortError'); expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects a replacement login while preparing transport', async () => {
    const entered = deferred<void>(); const token = deferred<string | null>(); vi.mocked(authService.ensureFreshSession).mockImplementation(async () => { entered.resolve(); return token.promise; });
    const fetch = vi.fn<typeof globalThis.fetch>(); vi.stubGlobal('fetch', fetch); const pending = apiService.getMoneyOperationsPaged(params, { expectedStatus: 200 });
    const rejected = expect(pending).rejects.toThrow(); await entered.promise; login(8); token.resolve(localStorage.getItem('pp_token')); await rejected; expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects a late JSON body from a previous login', async () => {
    const entered = deferred<void>(); const json = deferred<typeof body>(); const response = Response.json(body);
    vi.spyOn(response, 'json').mockImplementation(async () => { entered.resolve(); return json.promise; }); vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValue(response));
    const pending = apiService.getMoneyOperationsPaged(params, { expectedStatus: 200 }); const rejected = expect(pending).rejects.toThrow();
    await entered.promise; login(8); json.resolve(body); await rejected;
  });
});
