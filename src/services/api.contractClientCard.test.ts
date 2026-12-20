import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from './api';
import { documentCopyTestSession } from '../test/documentCopySession';
import type { ContractInput } from '../types';

const input: ContractInput = { number: 'Д-Тест', date: '2026-01-01', billingMode: 'Actual', status: 'Draft', isOpenEnded: true, clients: [] };
let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { session = documentCopyTestSession(); });
afterEach(() => { vi.unstubAllGlobals(); session.restore(); });

describe('обновление договора из карточки клиента', () => {
  it.each([404, 409])('при HTTP %i не переходит на обычное сохранение', async code => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'Откройте договор заново' }),
      { status: code, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const clientCardBaseline = { status: 'Concluded' as const, version: '2026-04-01T05:30:12.123456Z' };
    await expect(apiService.updateContract(41, { ...input, clientCardBaseline })).rejects.toMatchObject({ status: code });
    expect(fetch).toHaveBeenCalledOnce();
    expect(new URL(String(fetch.mock.calls[0][0]), 'https://fixture.local').pathname).toMatch(/\/contracts\/41\/client-card$/);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ clientCardBaseline });
  });

  it('обычная полная карточка использует прежний маршрут', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await apiService.updateContract(41, input);
    expect(new URL(String(fetch.mock.calls[0][0]), 'https://fixture.local').pathname).toMatch(/\/contracts\/41$/);
  });
});
