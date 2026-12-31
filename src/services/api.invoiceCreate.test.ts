import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceInput } from '../types';
import { apiService } from './api';

describe('invoice creation receipt', () => {
  const original: InvoiceInput = { number: 'СЧ-42', amount: 120, date: '2026-12-23', type: 'Income', status: 'Pending' };
  const clientRequestId = 'eef1eb62-20cb-49cb-b675-4c1a98c27814';
  const command = { ...original, clientRequestId };
  const result = { id: 83, invoiceEntityId: 42 };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the same key only when explicitly retried and accepts both 201 identifiers', async () => {
    const request = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json(result, { status: 201 }));
    vi.stubGlobal('fetch', request);
    await expect(apiService.createInvoice(command)).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    await expect(apiService.createInvoice(command)).resolves.toEqual(result);
    expect(request).toHaveBeenCalledTimes(2);
    for (const [url, init] of request.mock.calls) {
      expect(String(url).endsWith('/invoices')).toBe(true);
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify(command));
    }
  });

  it.each([
    [200, result], [202, result], [204, null], [201, null], [201, { id: result.id }],
    [201, { ...result, id: -1 }], [201, { ...result, invoiceEntityId: 0 }],
    [201, { ...result, id: '83' }], [201, { ...result, invoiceEntityId: 42.5 }],
  ] as const)('rejects an unconfirmed keyed response %s %j without reposting', async (status, body) => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(status === 204
      ? new Response(null, { status }) : Response.json(body, { status }));
    vi.stubGlobal('fetch', request);
    await expect(apiService.createInvoice(command)).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  });

  it('preserves the legacy body, the credit protocol and the update contract', async () => {
    const credit = { ...original, creationCredit: { requestId: 'c16e54a6-21f9-4cb2-8745-62063c5127a2', sellerCompanyId: 7, amount: 10 } };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ id: 83 }))
      .mockResolvedValueOnce(Response.json({ id: 84, sellerCompanyId: 7 }, { status: 201 }))
      .mockResolvedValueOnce(Response.json(result));
    vi.stubGlobal('fetch', request);
    await expect(apiService.createInvoice(original)).resolves.toEqual({ id: 83 });
    await expect(apiService.createInvoice({ ...credit, clientRequestId })).resolves.toMatchObject({ id: 84 });
    await apiService.updateInvoice(83, command);
    expect(request.mock.calls.map(([, init]) => [init?.method, init?.body])).toEqual([
      ['POST', JSON.stringify(original)], ['POST', JSON.stringify(credit)], ['PUT', JSON.stringify(original)],
    ]);
  });
});
