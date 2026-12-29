import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePayments } from './usePayments';
import type { Payment } from '../types';

const getPaymentsMock = vi.hoisted(() => vi.fn());

vi.mock('../services/api', () => ({
  apiService: {
    getPayments: getPaymentsMock,
  },
}));

const payment = (id: number): Payment => ({
  id,
  amount: id * 100,
  paidAmount: 0,
  outstandingAmount: id * 100,
  status: 'Pending',
  type: 'Income',
  date: `2026-07-${String(id).padStart(2, '0')}`,
  plannedDate: `2026-07-${String(id).padStart(2, '0')}`,
  description: '',
  isPaid: false,
  notes: '',
  systemNotes: '',
  rescheduleCount: 0,
  hasPartialPayment: false,
  createdAt: '2026-07-01T00:00:00Z',
});

describe('usePayments', () => {
  beforeEach(() => {
    getPaymentsMock.mockReset();
  });

  it('hides the old error on the very first render of a new date range', async () => {
    getPaymentsMock.mockRejectedValueOnce(new Error('Июль недоступен')).mockReturnValueOnce(new Promise(() => {}));
    const seen: Array<{ loading: boolean; error: string | null }> = [];
    const { result, rerender } = renderHook((from: string) => {
      const state = usePayments(from);
      seen.push({ loading: state.loading, error: state.error });
      return state;
    }, { initialProps: '2026-07-01' });
    await waitFor(() => expect(result.current.error).toBe('Июль недоступен'));
    seen.length = 0;
    rerender('2026-08-01');
    expect(seen[0]).toEqual({ loading: true, error: null });
  });

  it('shows loading on retry until a valid page arrives and keeps an empty page during later polls', async () => {
    let finish!: (rows: Payment[]) => void;
    let fail!: (error: Error) => void;
    getPaymentsMock.mockRejectedValueOnce(new Error('Недоступно'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const { result } = renderHook(() => usePayments('2026-07-01', '2026-07-31'));
    await waitFor(() => expect(result.current.error).toBe('Недоступно'));
    expect(result.current.loading).toBe(false);

    act(() => { void result.current.refresh(); void result.current.refresh(); });
    expect(getPaymentsMock).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ loading: true, refreshing: false, error: null });
    await act(async () => finish([]));
    expect(result.current).toMatchObject({ loading: false, refreshing: false, error: null, payments: [] });

    act(() => { void result.current.refresh(); });
    expect(result.current).toMatchObject({ loading: false, refreshing: true, error: null });
    await act(async () => fail(new Error('Нет связи')));
    expect(result.current).toMatchObject({ loading: false, refreshing: false, error: 'Нет связи' });
  });

  it.each([true, false])('keeps the warning during a pending retry of a stale page (empty %s)', async empty => {
    const rows = empty ? [] : [payment(1)];
    let finish!: (next: Payment[]) => void;
    getPaymentsMock.mockResolvedValueOnce(rows).mockRejectedValueOnce(new Error('Нет связи'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() => usePayments('2026-07-01'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.error).toBe('Нет связи');
    act(() => { void result.current.refresh(); });
    expect(result.current).toMatchObject({ refreshing: true, error: 'Нет связи', payments: rows });
    await act(async () => finish([payment(2)]));
    expect(result.current).toMatchObject({ refreshing: false, error: null, payments: [payment(2)] });
  });

  it('separates the default installment filter from an explicit request to show parents', async () => {
    getPaymentsMock.mockResolvedValueOnce([payment(1)]).mockReturnValueOnce(new Promise(() => {}));
    const seen: number[] = [];
    const { result, rerender } = renderHook(({ show }: { show: boolean }) => {
      const state = usePayments('2026-07-01', undefined, show ? { excludeInstallmentParents: false } : {});
      seen.push(state.payments.length);
      return state;
    }, { initialProps: { show: false } });
    await waitFor(() => expect(result.current.payments).toHaveLength(1));
    const previousRefresh = result.current.refresh;
    seen.length = 0;
    rerender({ show: true });
    expect(seen[0]).toBe(0);
    expect(result.current.loading).toBe(true);
    expect(getPaymentsMock.mock.calls[1][0].excludeInstallmentParents).toBe(false);
    await act(async () => { await previousRefresh(); });
    expect(getPaymentsMock).toHaveBeenCalledTimes(2);
  });

  it('keeps successful rows after a background failure and clears the error on recovery', async () => {
    getPaymentsMock.mockResolvedValueOnce([payment(1)]).mockRejectedValueOnce(new Error('Нет связи'))
      .mockResolvedValueOnce([payment(2)]);
    const { result } = renderHook(() => usePayments());
    await waitFor(() => expect(result.current.payments).toEqual([payment(1)]));
    await act(async () => { await result.current.refresh(); });
    expect(result.current).toMatchObject({ loading: false, error: 'Нет связи', payments: [payment(1)] });
    await act(async () => { await result.current.refresh(); });
    expect(result.current).toMatchObject({ loading: false, error: null, payments: [payment(2)] });
  });

  it('stops active requests and ignores retry callbacks while finance is disabled', async () => {
    getPaymentsMock.mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook((enabled: boolean) => usePayments(undefined, undefined, { enabled }),
      { initialProps: true });
    const retry = result.current.refresh;
    const signal = getPaymentsMock.mock.calls[0][1].signal as AbortSignal;
    rerender(false);
    expect(signal.aborted).toBe(true);
    expect(result.current).toMatchObject({ payments: [], loading: false, refreshing: false, error: null });
    await act(async () => { await retry(); await result.current.refresh(); });
    expect(getPaymentsMock).toHaveBeenCalledTimes(1);
  });

  it('does not reuse the first page after returning to a filter while another read is pending', async () => {
    let finish!: (rows: Payment[]) => void;
    getPaymentsMock.mockResolvedValueOnce([payment(1)]).mockReturnValueOnce(new Promise(() => {}))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook((from) => usePayments(from, '2026-07-31'),
      { initialProps: '2026-07-01' });
    await waitFor(() => expect(result.current.payments).toEqual([payment(1)]));
    rerender('2026-07-02');
    rerender('2026-07-01');
    expect(result.current.payments).toEqual([]);
    expect(result.current.loading).toBe(true);
    await act(async () => finish([payment(3)]));
    expect(result.current.payments).toEqual([payment(3)]);
  });

  it('aborts the obsolete calendar request and keeps the latest response', async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: Payment[]) => void> = [];
    getPaymentsMock.mockImplementation((_params, options) => {
      signals.push(options.signal);
      return new Promise((resolve) => resolvers.push(resolve));
    });
    const { rerender, result } = renderHook(
      ({ from }) => usePayments(from, '2026-07-31', { enabled: true }),
      { initialProps: { from: '2026-07-01' } },
    );

    await waitFor(() => expect(getPaymentsMock).toHaveBeenCalledTimes(1));
    expect(signals[0].aborted).toBe(false);

    rerender({ from: '2026-07-02' });

    await waitFor(() => expect(getPaymentsMock).toHaveBeenCalledTimes(2));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);

    await act(async () => {
      resolvers[1]([payment(2)]);
    });
    await waitFor(() => expect(result.current.payments.map((item) => item.id)).toEqual([2]));

    await act(async () => {
      resolvers[0]([payment(1)]);
    });
    expect(result.current.payments.map((item) => item.id)).toEqual([2]);
    expect(result.current.error).toBeNull();
  });

  it.each([
    ['description', 'Поставка'],
    ['notes', 'Обновлённое примечание'],
    ['client', { name: 'Другой клиент' }],
    ['incomeType', { name: 'Возмещение' }],
    ['dealType', { name: 'Сопровождение' }],
    ['paymentSource', { name: 'Другая касса' }],
  ] as const)('refreshes a change in the searchable %s field even with unchanged amounts', async (field, value) => {
    const row = payment(1);
    getPaymentsMock.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row }])
      .mockResolvedValueOnce([{ ...row, [field]: value }]);
    const { result } = renderHook(() => usePayments('2026-07-01', '2026-07-31'));
    await waitFor(() => expect(result.current.payments).toEqual([row]));
    const initial = result.current.payments;
    await act(async () => { await result.current.refresh(); });
    expect(result.current.payments).toBe(initial);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.payments[0]).toMatchObject({ [field]: value });
    expect(result.current.payments).not.toBe(initial);
  });

  it('hides obsolete rows while another period loads and after its request fails', async () => {
    let reject!: (error: Error) => void;
    getPaymentsMock.mockResolvedValueOnce([payment(1)]).mockImplementationOnce(() =>
      new Promise((_, fail) => { reject = fail; }));
    const { result, rerender } = renderHook(({ from }) => usePayments(from, '2026-07-31'), {
      initialProps: { from: '2026-07-01' },
    });
    await waitFor(() => expect(result.current.payments).toHaveLength(1));
    rerender({ from: '2026-07-02' });
    expect(result.current.payments).toEqual([]);
    expect(result.current.loading).toBe(true);
    await act(async () => reject(new Error('Нет данных')));
    expect(result.current.payments).toEqual([]);
    expect(result.current.error).toBe('Нет данных');
    expect(result.current.loading).toBe(false);
  });

  it('aborts the active calendar request when the hook unmounts', async () => {
    let signal: AbortSignal | undefined;
    getPaymentsMock.mockImplementation((_params, options) => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    const { unmount } = renderHook(() => usePayments('2026-07-01', '2026-07-31'));

    await waitFor(() => expect(getPaymentsMock).toHaveBeenCalledTimes(1));
    expect(signal?.aborted).toBe(false);

    unmount();

    expect(signal?.aborted).toBe(true);
  });
});
