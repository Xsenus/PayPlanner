import { afterEach, expect, it, vi } from 'vitest';
import { apiService } from './api';

afterEach(() => vi.unstubAllGlobals());

it('serializes every planning filter, including false and conflicting identifiers', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('synthetic', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  await apiService.downloadTaskPlanningReport({
    format: 'pdf', search: 'иск & проверка', status: 'all', type: 'task', priority: 'high',
    underControl: false, assigneeUserId: -1, authorUserId: 7, participantRole: 'observer',
    approvalScope: true, metric: 'today', billingStatus: 'internal', untriaged: true,
    clientCaseId: 3, clientId: 4, legalEntityId: 5,
    from: '2026-06-07T18:00:00Z', to: '2026-06-08T18:00:00Z',
    todayFrom: '2026-06-07T15:00:00Z', todayTo: '2026-06-08T15:00:00Z',
  });
  const url = new URL(String(fetchMock.mock.calls[0][0]), 'https://example.test');
  expect(url.pathname).toMatch(/\/tasks\/planning-report\.pdf$/);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    search: 'иск & проверка', status: 'all', type: 'task', priority: 'high',
    underControl: 'false', assigneeUserId: '-1', authorUserId: '7', participantRole: 'observer',
    approvalScope: 'true', metric: 'today', billingStatus: 'internal', untriaged: 'true',
    clientCaseId: '3', clientId: '4', legalEntityId: '5',
    from: '2026-06-07T18:00:00Z', to: '2026-06-08T18:00:00Z',
    todayFrom: '2026-06-07T15:00:00Z', todayTo: '2026-06-08T15:00:00Z',
  });
});

it('uses separate noncached admin reads and explicit writes for the task plan, never the case registry', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(
    JSON.stringify({ showGeneratedAt: false }), { status: 200, headers: { 'Content-Type': 'application/json' } },
  ));
  vi.stubGlobal('fetch', fetchMock);
  await apiService.getTaskPlanningPrintSettings();
  await apiService.updateTaskPlanningPrintSettings({ showGeneratedAt: false });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const [[readUrl, read], [writeUrl, write]] = fetchMock.mock.calls;
  expect(String(readUrl)).toMatch(/\/tasks\/planning\/print\/settings$/);
  expect(writeUrl).toBe(readUrl);
  expect(read?.cache).toBe('no-store');
  expect(read?.method ?? 'GET').toBe('GET');
  expect(write?.method).toBe('PUT');
  expect(write?.body).toBe('{"showGeneratedAt":false}');
});
