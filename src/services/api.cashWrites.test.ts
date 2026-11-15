import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';
import type { CashOrder } from '../types';
import { documentCopyTestSession } from '../test/documentCopySession';
import { getDocumentCreationScope, readPendingDocumentCreations } from '../utils/documentCreationRecovery';

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { session = documentCopyTestSession(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); session.restore(); });

const draft: CashOrder = { id: 0, number: '', type: 'Incoming', status: 'Draft', date: '2026-10-30', amount: 99.95,
  currency: 'RUB', selectedMoneyAccountId: 103, clientId: null, paymentId: null, moneyOperationId: null, invoiceId: null,
  payerName: 'Синтетический плательщик', createdAt: '2026-10-30T01:00:00Z' };

describe('cash order creation', () => {
  it('sends ordinary fields and account ID and accepts the created order without a payment key', async () => {
    const saved = { ...draft, id: 77, number: 'synthetic-order' };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(saved, { status: 201 })); vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder(draft)).resolves.toMatchObject(saved); expect(fetch).toHaveBeenCalledOnce();
    const [url, options] = fetch.mock.calls[0]; expect(String(url).endsWith('/cash-orders')).toBe(true); expect(options?.method).toBe('POST');
    const body = JSON.parse(String(options?.body)); expect(body).toEqual(draft);
    for (const field of ['client', 'payment', 'moneyOperation', 'invoice']) expect(body).not.toHaveProperty(field);
    expect(new Headers(options?.headers).has('Idempotency-Key')).toBe(false);
  });

  it('keeps a readable related-record refusal and does not repeat the POST', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json('Связанные записи создавайте отдельно.', { status: 400 })); vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder(draft)).rejects.toMatchObject({ status: 400, message: expect.stringContaining('отдельно') }); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([403, 409, 503])('HTTP %s cannot fall back to another creation route', async status => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ message: 'Сохранение не подтверждено.' }, { status })); vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder(draft)).rejects.toMatchObject({ status }); expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not create another order after a lost response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('Failed to fetch')); vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder(draft)).rejects.toThrow(); expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['network', 'conflict'] as const)('recovers a committed order after a %s response with a read only', async failure => {
    const requestId = '3ccd9427-1bc8-44b3-aab5-0bc9fd430e6e';
    const saved = { ...draft, id: 77, number: 'ПКО-2026-0001' };
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (failure === 'network') fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    else fetch.mockResolvedValueOnce(Response.json('Эта попытка уже создала кассовый ордер.', { status: 409 }));
    fetch.mockResolvedValueOnce(Response.json(saved));
    vi.stubGlobal('fetch', fetch);

    await expect(apiService.createCashOrder({ ...draft, createRequestId: requestId })).resolves
      .toMatchObject({ ...saved, recoveredCreate: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[postUrl, post], [resultUrl, result]] = fetch.mock.calls;
    expect(new URL(String(postUrl), 'https://test.invalid').searchParams.get('createRequestId')).toBe(requestId);
    expect(post?.method).toBe('POST');
    expect(JSON.parse(String(post?.body))).toEqual(draft);
    expect(String(resultUrl).endsWith(`/cash-orders/creation-result/${requestId}`)).toBe(true);
    expect(result?.method ?? 'GET').toBe('GET');
    expect(result?.cache).toBe('no-store');
  });

  it('preserves a rejected number and the same attempt can be submitted with a corrected draft', async () => {
    const requestId = '3ccd9427-1bc8-44b3-aab5-0bc9fd430e6e';
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json('Номер уже занят.', { status: 409 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ ...draft, number: 'ПКО-2026-0002', id: 77 }, { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder({ ...draft, number: 'ПКО-2026-0001', createRequestId: requestId }))
      .rejects.toMatchObject({ status: 409 });
    await expect(apiService.createCashOrder({ ...draft, createRequestId: requestId })).resolves.toMatchObject({ id: 77 });
    expect(fetch.mock.calls[2][0]).toBe(fetch.mock.calls[0][0]);
  });

  it('retains only the attempt ID when neither creation nor readback can be confirmed', async () => {
    const requestId = '3ccd9427-1bc8-44b3-aab5-0bc9fd430e6e';
    const scope = getDocumentCreationScope('cash-order');
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json('Касса недоступна.', { status: 400 }));
    vi.stubGlobal('fetch', fetch);

    await expect(apiService.createCashOrder({ ...draft, createRequestId: requestId })).rejects.toThrow('не подтверждено');
    expect(readPendingDocumentCreations(scope)).toEqual([requestId]);
    expect(sessionStorage.getItem(scope + requestId)).toBe('1');
    await expect(apiService.createCashOrder({ ...draft, createRequestId: requestId })).rejects.toMatchObject({ status: 400 });
    expect(readPendingDocumentCreations(scope)).toEqual([requestId]);
    session.replace('login');
    expect(readPendingDocumentCreations(getDocumentCreationScope('cash-order'))).toEqual([]);
  });

  it('removes the reminder after an unambiguous rejection of the first attempt', async () => {
    const requestId = '3ccd9427-1bc8-44b3-aab5-0bc9fd430e6e';
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json('Укажите сумму.', { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiService.createCashOrder({ ...draft, createRequestId: requestId })).rejects.toMatchObject({ status: 400 });
    expect(readPendingDocumentCreations(getDocumentCreationScope('cash-order'))).toEqual([]);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
