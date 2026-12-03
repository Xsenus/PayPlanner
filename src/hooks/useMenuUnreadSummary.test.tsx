import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuUnreadSummaryDto } from '../services/api';
import { TASK_JOURNAL_REALTIME_EVENT } from '../services/realtimeNotifications';
import { emitUserNotificationsChanged } from '../utils/userNotifications';
import { useMenuUnreadSummary } from './useMenuUnreadSummary';

const getMenuUnreadSummary = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ apiService: { getMenuUnreadSummary } }));

describe('useMenuUnreadSummary', () => {
  beforeEach(() => { vi.useFakeTimers(); getMenuUnreadSummary.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shares one polling cadence and coalesces chat read and journal events', async () => {
    getMenuUnreadSummary.mockResolvedValueOnce({ notifications: 4, newTasks: 2, unreadMessages: 7 });
    getMenuUnreadSummary.mockResolvedValue({ notifications: 3, newTasks: 1, unreadMessages: 0 });
    const { result } = renderHook(() => useMenuUnreadSummary(1, 10));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current).toEqual({ notifications: 4, newTasks: 2, unreadMessages: 7 });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitUserNotificationsChanged({ source: 'inbox', reason: 'chat-read' });
      window.dispatchEvent(new Event(TASK_JOURNAL_REALTIME_EVENT));
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(2);
    expect(result.current.unreadMessages).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(59_200); });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(3);
  });

  it('refreshes the invoice counter without changing the task or message counts', async () => {
    getMenuUnreadSummary.mockResolvedValueOnce({ notifications: 4, newTasks: 2, unreadMessages: 7, newInvoices: 1 });
    getMenuUnreadSummary.mockResolvedValue({ notifications: 4, newTasks: 2, unreadMessages: 7, newInvoices: 0 });
    const { result } = renderHook(() => useMenuUnreadSummary(1, 10));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.newInvoices).toBe(1);
    act(() => emitUserNotificationsChanged({ source: 'system', reason: 'invoice-viewed' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current).toEqual({ notifications: 4, newTasks: 2, unreadMessages: 7, newInvoices: 0 });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(2);
  });

  it('drops the previous user request when the account switches', async () => {
    let finish!: (value: MenuUnreadSummaryDto) => void;
    getMenuUnreadSummary.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue({ notifications: 1, newTasks: 0, unreadMessages: 2 });
    const { result, rerender } = renderHook(({ userId }) => useMenuUnreadSummary(userId, 1), { initialProps: { userId: 1 } });
    rerender({ userId: 2 });
    expect(getMenuUnreadSummary.mock.calls[0][0].aborted).toBe(true);
    await act(async () => {
      finish({ notifications: 50, newTasks: 49, unreadMessages: 300 });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ notifications: 1, newTasks: 0, unreadMessages: 2 });
  });

  it('clears cached counters when the same user begins a new session', async () => {
    getMenuUnreadSummary.mockResolvedValueOnce({ notifications: 10, newTasks: 7, unreadMessages: 3 })
      .mockResolvedValue({ notifications: 0, newTasks: 0, unreadMessages: 0 });
    const { result, rerender } = renderHook(({ epoch }) => useMenuUnreadSummary(1, 10, epoch), { initialProps: { epoch: 'old' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.newTasks).toBe(7);
    rerender({ epoch: 'new' });
    expect(result.current.newTasks).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(2);
  });

  it('hides stale totals immediately when permissions change', async () => {
    getMenuUnreadSummary.mockResolvedValueOnce({ notifications: 8, newTasks: 6, unreadMessages: 20 })
      .mockResolvedValue({ notifications: 0, newTasks: 0, unreadMessages: 0 });
    const { result } = renderHook(() => useMenuUnreadSummary(1, 10));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.newTasks).toBe(6);

    act(() => emitUserNotificationsChanged({ source: 'realtime', reason: 'role-permissions-changed' }));
    expect(result.current).toEqual({ notifications: 0, newTasks: 0, unreadMessages: 0, newInvoices: 0 });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(getMenuUnreadSummary).toHaveBeenCalledTimes(2);
  });
});
