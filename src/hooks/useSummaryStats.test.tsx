import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSummaryStats } from './useSummaryStats';
import type { SummaryBucket, SummaryStats } from '../types';

const getSummaryStatsMock = vi.hoisted(() => vi.fn());

vi.mock('../services/api', () => ({
  apiService: {
    getSummaryStats: getSummaryStatsMock,
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function bucket(amount: number): SummaryBucket {
  return {
    totalAmount: amount,
    totalCount: 1,
    collectedAmount: amount,
    completedAmount: amount,
    completedCount: 1,
    pendingAmount: 0,
    pendingCount: 0,
    overdueAmount: 0,
    overdueCount: 0,
    remainingAmount: 0,
  };
}

function summary(clientId: number, amount: number): SummaryStats {
  return {
    from: '2026-07-01',
    to: '2026-07-31',
    clientId,
    income: bucket(amount),
    expense: bucket(0),
    netCompleted: amount,
    netCollected: amount,
    netTotal: amount,
    netRemaining: 0,
  };
}

describe('useSummaryStats', () => {
  beforeEach(() => {
    getSummaryStatsMock.mockReset();
  });

  it('invalidates totals when the search scope changes and supports requests without a scope', async () => {
    const calendar = deferred<SummaryStats>();
    const payments = deferred<SummaryStats>();
    getSummaryStatsMock.mockResolvedValueOnce(summary(1, 50))
      .mockReturnValueOnce(calendar.promise).mockReturnValueOnce(payments.promise);
    const { rerender, result } = renderHook(
      (filterScope: 'calendar' | 'payments' | undefined) => useSummaryStats({ filterScope, q: 'июль' }),
      { initialProps: undefined as 'calendar' | 'payments' | undefined },
    );
    await waitFor(() => expect(result.current.data?.income.totalAmount).toBe(50));
    expect(getSummaryStatsMock.mock.calls[0][0].filterScope).toBeUndefined();
    rerender('calendar');
    expect(result.current.data).toBeNull();
    expect(getSummaryStatsMock.mock.calls[1][0]).toMatchObject({ filterScope: 'calendar', q: 'июль' });
    await act(async () => { calendar.resolve(summary(1, 70)); });
    expect(result.current.data?.income.totalAmount).toBe(70);

    rerender('payments');
    expect(result.current.data).toBeNull();
    expect(getSummaryStatsMock.mock.calls[2][0]).toMatchObject({ filterScope: 'payments', q: 'июль' });
    await act(async () => { payments.resolve(summary(1, 0)); });
    expect(result.current.data?.income.totalAmount).toBe(0);
  });

  it.each(['contractId', 'invoiceId', 'actId'] as const)(
    'invalidates the previous amount when %s changes and keeps the confirmed zero',
    async key => {
      const next = deferred<SummaryStats>();
      getSummaryStatsMock.mockResolvedValueOnce(summary(1, 750)).mockReturnValueOnce(next.promise);
      const filters = { clientId: 1, caseId: 3, contractId: 4, invoiceId: 5, actId: 6, status: 'Processing' as const };
      const { rerender, result } = renderHook(
        (params: typeof filters) => useSummaryStats(params),
        { initialProps: filters },
      );
      await waitFor(() => expect(result.current.data?.income.totalAmount).toBe(750));
      const changed = { ...filters, [key]: 9 };
      rerender(changed);
      expect(result.current.data).toBeNull();
      expect(result.current.loading).toBe(true);
      expect(getSummaryStatsMock.mock.calls[1][0]).toMatchObject(changed);

      await act(async () => { next.resolve(summary(1, 0)); });
      expect(result.current.loading).toBe(false);
      expect(result.current.data?.income.totalAmount).toBe(0);
    },
  );

  it('hides the previous summary on the first render of a new period and after a failed request', async () => {
    const previous = { ...summary(1, 750), isPartial: true };
    const current = deferred<SummaryStats>();
    getSummaryStatsMock.mockResolvedValueOnce(previous).mockReturnValueOnce(current.promise)
      .mockRejectedValueOnce(new Error('Unavailable'));
    const july = { clientId: 1, caseId: 3, from: '2026-07-01', to: '2026-07-31', q: 'one' };
    const august = { ...july, from: '2026-08-01', to: '2026-08-31' };
    const seen: (SummaryStats | null)[] = [];
    const { rerender, result } = renderHook((filters: typeof july) => {
      const state = useSummaryStats(filters);
      seen.push(state.data);
      return state;
    }, { initialProps: july });
    await waitFor(() => expect(result.current.data).toEqual(previous));

    seen.length = 0;
    rerender(august);
    expect(seen[0]).toBeNull();
    expect(result.current.loading).toBe(true);
    expect(getSummaryStatsMock.mock.calls[1][0]).toMatchObject(august);
    await act(async () => { current.resolve({ ...summary(1, 0), ...august }); });
    expect(result.current.data?.income.totalAmount).toBe(0);

    rerender({ ...august, caseId: 4, q: 'two' });
    await waitFor(() => expect(result.current.error).toBe('Unavailable'));
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('does not reuse a previous result for a new reload token or an empty response', async () => {
    const next = deferred<SummaryStats | null>();
    getSummaryStatsMock.mockResolvedValueOnce(summary(1, 500)).mockReturnValueOnce(next.promise);
    const { result, rerender } = renderHook(
      (reloadToken: number) => useSummaryStats({ period: 'this-month', reloadToken }),
      { initialProps: 1 },
    );
    await waitFor(() => expect(result.current.data?.income.totalAmount).toBe(500));
    rerender(2);
    expect(getSummaryStatsMock.mock.calls[1][0]).toMatchObject({ period: 'this-month', r: 2 });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);

    await act(async () => { next.resolve(null); });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('aborts an obsolete aggregation and keeps the latest result', async () => {
    const oldRequest = deferred<SummaryStats>();
    const newRequest = deferred<SummaryStats>();
    getSummaryStatsMock.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);

    const { rerender, result } = renderHook(
      ({ clientId }) => useSummaryStats({ clientId }),
      { initialProps: { clientId: 1 } },
    );

    await waitFor(() => expect(getSummaryStatsMock).toHaveBeenCalledTimes(1));
    const oldSignal = getSummaryStatsMock.mock.calls[0][1]?.signal as AbortSignal;

    rerender({ clientId: 2 });

    await waitFor(() => expect(getSummaryStatsMock).toHaveBeenCalledTimes(2));
    expect(oldSignal.aborted).toBe(true);

    await act(async () => {
      newRequest.resolve(summary(2, 200));
    });
    await waitFor(() => expect(result.current.data?.clientId).toBe(2));

    await act(async () => {
      oldRequest.resolve(summary(1, 100));
    });
    expect(result.current.data?.clientId).toBe(2);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('aborts the active aggregation before a manual refresh and on unmount', async () => {
    getSummaryStatsMock.mockReturnValue(new Promise(() => undefined));
    const { result, unmount } = renderHook(() => useSummaryStats({ period: 'this-month' }));

    await waitFor(() => expect(getSummaryStatsMock).toHaveBeenCalledTimes(1));
    const firstSignal = getSummaryStatsMock.mock.calls[0][1]?.signal as AbortSignal;

    act(() => {
      void result.current.refresh();
    });

    await waitFor(() => expect(getSummaryStatsMock).toHaveBeenCalledTimes(2));
    const secondSignal = getSummaryStatsMock.mock.calls[1][1]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal.aborted).toBe(false);

    unmount();

    expect(secondSignal.aborted).toBe(true);
  });
});
