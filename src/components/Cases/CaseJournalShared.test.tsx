import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService, type CaseJournalDraft, type CaseJournalRow } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { JournalDocumentDownload, JournalDocumentPicker } from './CaseJournalShared';
import { useCaseJournal } from './useCaseJournal';

const request = vi.fn<typeof fetch>();
const at = '2026-11-30T20:13:45.001Z';
const draft: CaseJournalDraft<'postal'> = {
  direction: 'incoming', itemType: 'letter', correspondent: 'Канцелярия', subject: 'Запрос',
  occurredAt: at, status: 'registered', documentId: null,
};
const row: CaseJournalRow<'postal'> = { ...draft, id: 91, entryId: 19, version: 1, createdAt: at, authorName: 'Автор' };
const page = (items: unknown[], total = items.length, page = 1, pageSize = 20) =>
  Response.json({ page, pageSize, items, total });
const url = (index: number) => new URL(String(request.mock.calls[index][0]), 'https://example.test');
function pending() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

let session: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => {
  session = documentCopyTestSession();
  vi.stubGlobal('fetch', request.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  session.restore();
});

describe('case journal transport and ownership', () => {
  it('encodes filters and sends only editable fields with the original UTC instant and version', async () => {
    request.mockResolvedValueOnce(page([])).mockResolvedValueOnce(Response.json(row));
    await apiService.getCaseJournal(7, 'postal', {
      page: 2, pageSize: 20, search: 'Суд & № 7', status: 'sent', direction: 'outgoing', order: 'asc',
    });
    expect(url(0).pathname).toMatch(/\/v2\/cases\/7\/journals\/postal$/);
    expect(Object.fromEntries(url(0).searchParams)).toEqual({
      page: '2', pageSize: '20', search: 'Суд & № 7', status: 'sent', direction: 'outgoing', order: 'asc',
    });
    const operationId = crypto.randomUUID();
    await apiService.saveCaseJournal(7, 'postal', { ...row, operationId, expectedVersion: 1 });
    expect(request.mock.calls[1][1]).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ ...draft, entryId: 19, operationId, expectedVersion: 1 });
  });

  it('discards a late read after a scope change and loads history without carrying list filters', async () => {
    const slow = pending();
    request.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page([row]))
      .mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([row]));
    const { result, rerender } = renderHook(id => useCaseJournal('postal', id, true), { initialProps: 7 });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    rerender(8);
    await waitFor(() => expect(result.current.items).toEqual([row]));
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => slow.resolve(page([{ ...row, id: 8 }])));
    expect(result.current.items).toEqual([row]);
    act(() => { result.current.setSearch('С'); result.current.setSearch('Суд'); result.current.setStatus('sent'); });
    expect(result.current.items).toHaveLength(0);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(url(2).searchParams.get('search')).toBe('Суд');
    act(() => result.current.setEntryId(19));
    await waitFor(() => expect(result.current.items).toEqual([row]));
    expect(Object.fromEntries(url(3).searchParams)).toEqual({ entryId: '19', order: 'desc', page: '1', pageSize: '20' });
    request.mockResolvedValueOnce(page([row]));
    act(() => result.current.setEntryId(null));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(5));
    expect(url(4).searchParams.get('search')).toBe('Суд');
    expect(url(4).searchParams.get('status')).toBe('sent');
    expect(url(4).searchParams.has('entryId')).toBe(false);
  });

  it('coalesces double submit and preserves the operation ID when retrying a lost acknowledgement', async () => {
    const lost = pending();
    request.mockResolvedValueOnce(page([])).mockReturnValueOnce(lost.promise)
      .mockResolvedValueOnce(Response.json(row)).mockResolvedValueOnce(page([row]));
    const { result } = renderHook(() => useCaseJournal('postal', 7, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    let first!: Promise<boolean>;
    await act(async () => {
      first = result.current.save(draft);
      expect(await result.current.save(draft)).toBe(false);
    });
    expect(result.current.saving).toBe(true);
    await act(async () => {
      lost.resolve(new Response(null, { status: 204 }));
      expect(await first).toBe(false);
    });
    expect(result.current.saveError).toBeTruthy();
    await act(async () => { expect(await result.current.save({ ...draft })).toBe(true); });
    await waitFor(() => expect(result.current.items).toEqual([row]));
    expect(request).toHaveBeenCalledTimes(4);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).operationId).toMatch(/^[\da-f-]{36}$/);
    expect(request.mock.calls[1][1]?.body).toBe(request.mock.calls[2][1]?.body);
  });

  it('keeps the conflict visible after reloading and never resubmits a stale edit automatically', async () => {
    request.mockResolvedValueOnce(page([row]))
      .mockResolvedValueOnce(Response.json({ message: 'Есть новая версия.' }, { status: 409 }))
      .mockResolvedValueOnce(page([{ ...row, id: 92, version: 2 }]));
    const { result } = renderHook(() => useCaseJournal('postal', 7, true));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => { expect(await result.current.save({ ...draft, entryId: 19, expectedVersion: 1 })).toBe(false); });
    await waitFor(() => expect(result.current.items[0]?.version).toBe(2));
    expect(result.current.saveError).toContain('Есть новая версия');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('keeps an untracked letter identity through edits until a separate draft starts', async () => {
    const mail = { ...draft, trackingNumber: null };
    request.mockResolvedValueOnce(page([])).mockResolvedValue(new Response(null, { status: 204 }));
    const { result } = renderHook(() => useCaseJournal('postal', 7, true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { expect(await result.current.save(mail)).toBe(false); });
    await act(async () => { expect(await result.current.save({ ...mail, subject: 'Правка' })).toBe(false); });
    const operation = (index: number) => JSON.parse(String(request.mock.calls[index][1]?.body)).operationId;
    expect(operation(2)).toBe(operation(1));
    act(() => result.current.beginDraft());
    await act(async () => { expect(await result.current.save(mail)).toBe(false); });
    expect(operation(3)).not.toBe(operation(1));
  });

  it('blocks writes for a read-only user and hides previously loaded rows when access is revoked', async () => {
    request.mockResolvedValueOnce(page([row])).mockResolvedValueOnce(new Response(null, { status: 403 }));
    const { result } = renderHook(() => useCaseJournal('postal', 7, false));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(await result.current.save(draft)).toBe(false);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.accessDenied).toBe(true));
    expect(result.current.items).toEqual([]);
    expect(result.current.total).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rejects a malformed status and unrelated entries in history', async () => {
    request.mockResolvedValueOnce(page([{ ...row, status: 'other' }])).mockResolvedValueOnce(page([row]));
    const { result } = renderHook(() => useCaseJournal('postal', 7, true));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    act(() => result.current.setEntryId(27));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.items).toEqual([]);
  });

  it('does not report a missing enforcement balance as zero', async () => {
    request.mockResolvedValueOnce(page([{
      ...row, proceedingNumber: '25/26', department: 'ОСП', debtor: 'Должник', action: 'Запрос',
      amount: 135, balance: null, status: 'active',
    }]));
    const { result } = renderHook(() => useCaseJournal('enforcement', 7, false));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.items).toEqual([]);
  });

  it('keeps a denied write blocked even when the user can still read the list', async () => {
    request.mockResolvedValueOnce(page([row])).mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(page([row]));
    const { result } = renderHook(() => useCaseJournal('postal', 7, true));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => { expect(await result.current.save(draft)).toBe(false); });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.accessDenied).toBe(true);
    expect(await result.current.save(draft)).toBe(false);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('does not accept an in-flight edit after switching cases', async () => {
    const slow = pending();
    request.mockResolvedValueOnce(page([])).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page([]));
    const { result, rerender } = renderHook(id => useCaseJournal('postal', id, true), { initialProps: 7 });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let save!: Promise<boolean>;
    act(() => { save = result.current.save(draft); });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    rerender(8);
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => {
      slow.resolve(Response.json(row));
      expect(await save).toBe(false);
    });
    expect(result.current.saving).toBe(false);
    expect(result.current.saveError).toBeNull();
  });
});

describe('case journal documents', () => {
  const doc = { id: 33, version: 1, clientCaseId: 7, originalFileName: 'Решение.pdf', documentType: 'Суд' };
  it('loads the picker on demand, pages and searches within the case, then selects the exact document', async () => {
    const change = vi.fn();
    request.mockResolvedValueOnce(page([doc], 51, 1, 10))
      .mockResolvedValueOnce(page([{ ...doc, id: 41, originalFileName: 'Протокол.pdf' }], 51, 2, 10))
      .mockResolvedValueOnce(page([doc], 1, 1, 10));
    render(<JournalDocumentPicker caseId={7} value={null} onChange={change} />);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать документ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вперёд' }));
    expect(await screen.findByText('Протокол.pdf')).toBeTruthy();
    expect(url(1).searchParams.get('page')).toBe('2');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Решение' } });
    fireEvent.click(await screen.findByText('Решение.pdf'));
    expect(Object.fromEntries(url(2).searchParams)).toEqual({
      clientCaseId: '7', latestOnly: 'true', page: '1', pageSize: '10', search: 'Решение',
    });
    expect(change).toHaveBeenCalledWith(33);
  });

  it('never offers a document from another case', async () => {
    request.mockResolvedValueOnce(page([{ ...doc, clientCaseId: 8 }], 1, 1, 10));
    render(<JournalDocumentPicker caseId={7} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать документ' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(doc.originalFileName)).toBeNull();
  });

  it('downloads only after an explicit click with the current credentials', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:journal-test');
    request.mockResolvedValueOnce(new Response('file'));
    render(<JournalDocumentDownload caseId={7} documentId={33} documentName={doc.originalFileName} />);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Скачать Решение/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0][1]).toMatchObject({
      cache: 'no-store', headers: { Authorization: expect.stringMatching(/^Bearer /) },
    });
  });

  it('uses the case download route and discards files arriving after a new login', async () => {
    const slow = pending();
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:journal-test');
    request.mockReturnValueOnce(slow.promise);
    render(<JournalDocumentDownload caseId={7} documentId={33} documentName={doc.originalFileName} />);
    fireEvent.click(screen.getByRole('button', { name: /Скачать Решение/ }));
    expect(url(0).pathname).toMatch(/\/v2\/cases\/7\/documents\/33\/download$/);
    session.replace();
    await act(async () => slow.resolve(new Response('file')));
    expect(create).not.toHaveBeenCalled();
  });
});
