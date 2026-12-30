import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpFailure } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { BankStatementImportBatchDetail } from '../../types';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { PendingBankImports } from './PendingBankImports';

const { pending, read, claim, seen, toast } = vi.hoisted(() => ({
  pending: vi.fn(), read: vi.fn(), claim: vi.fn(), seen: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), showToast: vi.fn(), dismissToast: vi.fn() },
}));
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiService: {
    getPendingBankStatementImports: pending,
    getBankStatementImport: read,
    claimBankStatementImport: claim,
    markBankStatementImportSeen: seen,
  },
}));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toast }));

const scope = 'employee-7:role-2:own';
const claimId = '00112233445566778899aabbccddeeff';
const secondClaimId = 'ffeeddccbbaa99887766554433221100';
const stamp = '2026-10-20T20:30:00Z';
const reservation = (id: number) => ({
  claimId: id === 1 ? claimId : secondClaimId, expiresAt: new Date(Date.now() + 120_000).toISOString(),
});

function batch(id: number, page = 1, search = ''): BankStatementImportBatchDetail {
  return {
    id, fileName: `bank-${id}.csv`, fileHash: 'synthetic', fileSize: 100, status: 'AppliedWithErrors',
    companyName: 'Тестовая компания', moneyAccountName: 'Счёт в долларах', createdAt: stamp,
    rowsRead: 120, createdRows: 119, skippedRows: 0, errorRows: 1, rollbackRows: 0,
    rowsTotal: 120, rowsPage: page, rowsPageSize: 50, rowsSearch: search || null, rowsMatched: search ? 65 : null,
    hasReprocessableRows: true,
    rows: [{
      id: id * 100 + page, rowNumber: 1 + (page - 1) * 50, date: '2026-10-20', createdAt: stamp,
      direction: 'Income', amount: 25.5, currency: 'USD', moneyOperationId: 55, status: 'Created',
      counterpartyName: `Контрагент ${id}/${page}`, paymentOrderNumber: '123',
    }],
  };
}

function delayed<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

async function advance(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
  // The acknowledgement starts in a passive effect after React commits the portal.
  await act(async () => {});
}

const dialog = (id = 1) => within(screen.getByRole('dialog', { name: `bank-${id}.csv` }));
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Закрыть импорт' }));

describe('BANK-05 PendingBankImports', () => {
  let session: ReturnType<typeof documentCopyTestSession>;
  let tabHidden: boolean;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    session = documentCopyTestSession();
    tabHidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => tabHidden);
    pending.mockResolvedValue({ batchIds: [1] });
    read.mockImplementation(async (id: number, page: number, search: string) => batch(id, page, search));
    claim.mockImplementation(async (id: number) => reservation(id));
    seen.mockResolvedValue({ seen: true });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    session.restore();
  });

  it('shows one read-only package at a time and acknowledges only a mounted dialog', async () => {
    let ids = [1, 2];
    const visibleAtAck: boolean[] = [];
    pending.mockImplementation(async () => ({ batchIds: [...ids] }));
    seen.mockImplementation(async (id: number) => {
      visibleAtAck.push(Boolean(screen.queryByRole('dialog', { name: `bank-${id}.csv` })));
      ids = ids.filter((current) => current !== id);
      return { seen: true };
    });
    render(<PendingBankImports scope={scope} />);
    await advance(1499);
    expect(pending).not.toHaveBeenCalled();
    await advance(1);
    expect(pending).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(read).toHaveBeenCalledWith(1, 1, '', expect.any(AbortSignal));
    expect(claim).toHaveBeenCalledWith(1, expect.any(AbortSignal));
    expect(seen).toHaveBeenCalledWith(1, claimId, expect.any(AbortSignal));
    expect(visibleAtAck).toEqual([true]);
    const first = dialog();
    expect(document.activeElement).toBe(first.getByRole('button', { name: 'Закрыть импорт' }));
    expect(first.getByText('25,50 USD')).toBeTruthy();
    expect(first.getByText('Поручение №123')).toBeTruthy();
    expect(first.queryByRole('button', { name: /Откатить|Повторить|Открыть.*операцию/ })).toBeNull();
    expect(first.queryByRole('columnheader', { name: 'Действия' })).toBeNull();
    await advance(60_000);
    expect(claim).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(first.getByRole('searchbox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(1499);
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(1);
    expect(dialog(2).getByText('Контрагент 2/1')).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenLastCalledWith(2, secondClaimId, expect.any(AbortSignal));
    expect(visibleAtAck).toEqual([true, true]);
    close();
    await advance(1500);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it.each(['dialog', 'invoice', 'case editor', 'deferred', 'hidden'])('waits for %s before claiming a package', async (mode) => {
    const blocker = render(mode === 'dialog' ? <div role="dialog" aria-modal="true" aria-label="Форма" />
      : mode === 'invoice' ? <form id="invoice-edit-form"><input defaultValue="Черновик" /></form>
      : mode === 'case editor' ? <div id="case-edit-form"><textarea defaultValue="Черновик" /></div> : null);
    tabHidden = mode === 'hidden';
    const view = render(<PendingBankImports scope={scope} deferred={mode === 'deferred'} />);
    await advance(1500);
    await advance(3000);
    expect(pending).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'bank-1.csv' })).toBeNull();
    expect(claim).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
    blocker.unmount();
    tabHidden = false;
    view.rerender(<PendingBankImports scope={scope} deferred={false} />);
    await advance(3000);
    expect(dialog().getByText('Контрагент 1/1')).toBeTruthy();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('checks for a newly opened form again after loading the detail', async () => {
    const detail = delayed<BankStatementImportBatchDetail>();
    read.mockReturnValueOnce(detail.promise);
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    expect(read).toHaveBeenCalledTimes(1);
    const blocker = render(<div role="dialog" aria-modal="true" aria-label="Документ" />);
    await act(async () => { detail.resolve(batch(1)); });
    expect(claim).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'bank-1.csv' })).toBeNull();
    blocker.unmount();
    await advance(3000);
    expect(dialog().getByText('Контрагент 1/1')).toBeTruthy();
  });

  it.each(['pending-403', 'read-403', 'read-error', 'wrong-id', 'claim-403', 'claim-409'])(
    'does not show or acknowledge an unconfirmed package on %s', async (mode) => {
      const forbidden = new ApiHttpFailure(403, 'Нет доступа');
      if (mode === 'pending-403') pending.mockRejectedValueOnce(forbidden);
      if (mode === 'read-403') read.mockRejectedValueOnce(forbidden);
      if (mode === 'read-error') read.mockRejectedValueOnce(new Error('Нет связи'));
      if (mode === 'wrong-id') read.mockResolvedValueOnce(batch(9));
      if (mode === 'claim-403') claim.mockRejectedValueOnce(forbidden);
      if (mode === 'claim-409') claim.mockRejectedValueOnce(new ApiHttpFailure(409, 'Уже открыто в другой сессии'));
      render(<PendingBankImports scope={scope} />);
      await advance(1500);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(seen).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(mode === 'pending-403' ? 0 : 1);
      expect(claim).toHaveBeenCalledTimes(mode.startsWith('claim-') ? 1 : 0);
    },
  );

  it('polls an empty queue again after a minute', async () => {
    pending.mockResolvedValueOnce({ batchIds: [] });
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    await advance(59_999);
    expect(pending).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    await advance(1);
    expect(pending).toHaveBeenCalledTimes(2);
    expect(dialog().getByText('Контрагент 1/1')).toBeTruthy();
  });

  it('skips rolled-back packages and expired claims without marking either as seen', async () => {
    pending.mockResolvedValueOnce({ batchIds: [3, 1, 2] });
    read.mockResolvedValueOnce({ ...batch(3), status: 'RolledBack', rolledBackAt: stamp });
    claim.mockResolvedValueOnce({ ...reservation(1), expiresAt: new Date(Date.now() - 1000).toISOString() });
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    expect(claim.mock.calls.map(([id]) => id)).toEqual([1, 2]);
    expect(dialog(2).getByText('Контрагент 2/1')).toBeTruthy();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(2, secondClaimId, expect.any(AbortSignal));
  });

  it.each(['network', 'missing-seen'])('retries only the original acknowledgement on %s', async (mode) => {
    if (mode === 'network') seen.mockRejectedValueOnce(new Error('Нет связи'));
    else seen.mockResolvedValueOnce({ seen: false });
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    const first = screen.getByRole('dialog');
    expect(seen).toHaveBeenCalledTimes(1);
    await advance(2999);
    expect(seen).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenNthCalledWith(1, 1, claimId, expect.any(AbortSignal));
    expect(seen).toHaveBeenNthCalledWith(2, 1, claimId, expect.any(AbortSignal));
    expect(screen.getByRole('dialog')).toBe(first);
    await advance(3000);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it.each([403, 409])('closes a package without retrying after acknowledgement returns %i', async (status) => {
    seen.mockRejectedValueOnce(new ApiHttpFailure(status, 'Просмотр недоступен'));
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await advance(3000);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not reopen an unconfirmed package or close its successor on a late acknowledgement conflict', async () => {
    pending.mockResolvedValue({ batchIds: [1, 2] });
    seen.mockRejectedValueOnce(new Error('Нет связи'))
      .mockResolvedValueOnce({ seen: true })
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Срок показа истёк'));
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    close();
    await advance(1500);
    expect(dialog(2).getByText('Контрагент 2/1')).toBeTruthy();
    await advance(1500);
    expect(seen.mock.calls.map(([id, key]) => [id, key])).toEqual([[1, claimId], [2, secondClaimId], [1, claimId]]);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(dialog(2).getByText('Контрагент 2/1')).toBeTruthy();
  });

  it('removes the open dialog and cancels its pending acknowledgement on a role change', async () => {
    const late = delayed<{ seen: boolean }>();
    seen.mockReturnValueOnce(late.promise);
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    const signal = seen.mock.calls[0][2] as AbortSignal;
    expect(dialog().getByText('Контрагент 1/1')).toBeTruthy();
    pending.mockResolvedValue({ batchIds: [] });
    act(() => {
      window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, {
        detail: { source: 'realtime', reason: 'user-role-changed' },
      }));
    });
    expect(signal.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { late.resolve({ seen: false }); });
    await advance(3000);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it.each(['unmount', 'scope', 'actor'])('ignores an old claim after %s', async (mode) => {
    const previous = delayed<ReturnType<typeof reservation>>();
    claim.mockReturnValueOnce(previous.promise);
    const view = render(<PendingBankImports scope={scope} />);
    await advance(1500);
    const signal = claim.mock.calls[0][1] as AbortSignal;
    if (mode === 'unmount') view.unmount();
    if (mode === 'scope') view.rerender(<PendingBankImports scope="employee-7:role-3:all" />);
    if (mode === 'actor') session.replace('actor');
    if (mode !== 'actor') expect(signal.aborted).toBe(true);
    await act(async () => { previous.resolve(reservation(1)); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen).not.toHaveBeenCalled();
    if (mode === 'scope') {
      pending.mockResolvedValueOnce({ batchIds: [2] });
      await advance(1500);
      expect(dialog(2).getByText('Контрагент 2/1')).toBeTruthy();
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenCalledWith(2, secondClaimId, expect.any(AbortSignal));
    }
  });

  it('does not replace the visible rows with a result for another search', async () => {
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    read.mockResolvedValueOnce(batch(1, 2, 'Другой фильтр'));
    fireEvent.change(dialog().getByRole('searchbox'), { target: { value: 'Оплата' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Найти' }));
    await advance(0);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(dialog().getByText('Контрагент 1/1')).toBeTruthy();
    expect(dialog().queryByText('Контрагент 1/2')).toBeNull();
    expect(seen).toHaveBeenCalledOnce();
  });

  it('keeps the confirmed filter on paging, resets search, and discards a late result after closing', async () => {
    render(<PendingBankImports scope={scope} />);
    await advance(1500);
    const view = dialog();
    const search = view.getByRole('searchbox');
    fireEvent.change(search, { target: { value: '  ёжик  ' } });
    fireEvent.click(view.getByRole('button', { name: 'Найти' }));
    await advance(0);
    expect(read).toHaveBeenLastCalledWith(1, 1, 'ёжик', expect.any(AbortSignal));
    expect(view.getByText('Поиск: «ёжик». Найдено: 65 из 120.')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'Черновик' } });
    fireEvent.click(view.getByRole('button', { name: 'Далее' }));
    await advance(0);
    expect(read).toHaveBeenLastCalledWith(1, 2, 'ёжик', expect.any(AbortSignal));
    expect(view.getByText('Контрагент 1/2')).toBeTruthy();
    expect(search).toHaveProperty('value', 'Черновик');
    fireEvent.click(view.getByRole('button', { name: 'Сбросить поиск' }));
    await advance(0);
    expect(read).toHaveBeenLastCalledWith(1, 1, '', expect.any(AbortSignal));
    expect(search).toHaveProperty('value', '');

    const late = delayed<BankStatementImportBatchDetail>();
    read.mockReturnValueOnce(late.promise);
    fireEvent.change(search, { target: { value: 'поздний' } });
    fireEvent.click(view.getByRole('button', { name: 'Найти' }));
    await advance(0);
    const signal = read.mock.calls.at(-1)![3] as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(view.getByRole('button', { name: 'Найти' })).toHaveProperty('disabled', true);
    close();
    expect(signal.aborted).toBe(true);
    await act(async () => { late.resolve(batch(1, 1, 'поздний')); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
