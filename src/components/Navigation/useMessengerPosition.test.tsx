import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSENGER_POSITION_KEY, useMessengerPosition } from './useMessengerPosition';

const api = vi.hoisted(() => ({ getUserSetting: vi.fn(), upsertUserSetting: vi.fn() }));
vi.mock('../../services/api', () => ({ apiService: api }));

const initial = { anchorId: 'notifications', side: 'before' } as const;
const next = { anchorId: 'tasks', side: 'after' } as const;

describe('useMessengerPosition', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    api.getUserSetting.mockResolvedValue({ value: JSON.stringify(initial) });
  });

  it('restores the confirmed position when saving fails', async () => {
    api.upsertUserSetting.mockRejectedValue(new Error('response failed'));
    const { result } = renderHook(() => useMessengerPosition('first'));
    await waitFor(() => expect(result.current.position).toEqual(initial));
    const error = vi.fn();
    await act(async () => { await result.current.save(next, error); });
    expect(result.current.position).toEqual(initial);
    expect(error).toHaveBeenCalledOnce();
  });

  it('does not send a queued move through a different account', async () => {
    let finish!: () => void;
    api.upsertUserSetting.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    api.getUserSetting.mockResolvedValueOnce({ value: JSON.stringify(initial) }).mockResolvedValueOnce(null);
    const { result, rerender } = renderHook(({ owner }) => useMessengerPosition(owner), { initialProps: { owner: 'first' } });
    await waitFor(() => expect(result.current.position).toEqual(initial));
    act(() => {
      void result.current.save(next, vi.fn());
      void result.current.save({ anchorId: 'calendar', side: 'before' }, vi.fn());
    });
    expect(api.upsertUserSetting).toHaveBeenCalledTimes(1);
    rerender({ owner: 'second' });
    expect(result.current.position).toBeNull();
    await act(async () => { finish(); });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.position).toBeNull();
    expect(api.upsertUserSetting).toHaveBeenCalledTimes(1);
    expect(api.upsertUserSetting).toHaveBeenCalledWith(MESSENGER_POSITION_KEY, JSON.stringify(next),
      expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }));
  });
});
