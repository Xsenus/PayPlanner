import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadTaskWeekSchedule } from './taskWeekSchedule';
import type { TaskJournalItem } from '../utils/taskJournalStore';

const apiMock = vi.hoisted(() => ({ getTaskJournalItems: vi.fn() }));
vi.mock('./api', () => ({ apiService: apiMock }));

const task = (id: number) => ({ id } as TaskJournalItem);
const request = () => ({
  from: '2026-09-20T16:00:00.000Z',
  to: '2026-09-28T07:59:59.999Z',
  assigneeKeys: ['user:7'],
  calendarView: false,
  signal: new AbortController().signal,
});

describe('loadTaskWeekSchedule', () => {
  beforeEach(() => apiMock.getTaskJournalItems.mockReset());

  it('CAL-02 loads one paged group with the original eight-hour margins and no journal filters', async () => {
    apiMock.getTaskJournalItems
      .mockResolvedValueOnce({ items: [task(1), task(2)], page: 1, total: 3 })
      .mockResolvedValueOnce({ items: [task(3)], page: 2, total: 3 });
    const params = { ...request(), assigneeKeys: ['user:7', 'user:8', 'user:7'], calendarView: true };

    expect((await loadTaskWeekSchedule(params)).map((item) => item.id)).toEqual([1, 2, 3]);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(2);
    expect(apiMock.getTaskJournalItems).toHaveBeenNthCalledWith(1, {
      from: params.from, to: params.to, status: 'active', assigneeUserIds: [7, 8],
      calendarView: true, includeOngoing: true, page: 1, pageSize: 200, sortBy: 'dueAt', sortDir: 'asc',
    }, { signal: params.signal });
    expect(apiMock.getTaskJournalItems.mock.calls[1][0]).toEqual({ ...apiMock.getTaskJournalItems.mock.calls[0][0], page: 2 });
  });

  const keys = (count: number) => Array.from({ length: count }, (_, i) => `user:${i + 1}`);

  it('CAL-02 chunks a large selection and counts a shared appointment once across groups', async () => {
    apiMock.getTaskJournalItems
      .mockResolvedValueOnce({ items: [task(1), task(2)], total: 2 })
      .mockResolvedValueOnce({ items: [task(2)], total: 2 })
      .mockResolvedValueOnce({ items: [task(3)], total: 2 })
      .mockResolvedValueOnce({ items: [task(3), task(4)], total: 2 });
    const params = { ...request(), assigneeKeys: [...keys(301), ...keys(301)] };
    expect(await loadTaskWeekSchedule(params)).toEqual([task(1), task(2), task(3), task(4)]);
    const calls = apiMock.getTaskJournalItems.mock.calls.map(([filter]) => filter);
    expect(calls.every((filter) => filter.includeOngoing === true)).toBe(true);
    expect(calls.map(({ page }) => page)).toEqual([1, 1, 2, 1]);
    expect(calls[0].assigneeUserIds).toEqual(Array.from({ length: 150 }, (_, i) => i + 1));
    expect(calls[1].assigneeUserIds).toEqual(Array.from({ length: 150 }, (_, i) => i + 151));
    expect(calls[2].assigneeUserIds).toEqual(calls[1].assigneeUserIds);
    expect(calls[3]).toMatchObject({ assigneeUserId: 301, calendarView: false });
    expect(calls[3].assigneeUserIds).toBeUndefined();
  });

  it.each([
    { items: [], total: 1 },
    { items: [task(2)], total: 1, page: 2 },
    { items: [task(0)], total: 1 },
    { items: [{ ...task(1), updatedAt: '2026-09-25T09:00:00Z' }], total: 1 },
  ])('CAL-02 rejects the entire schedule for an incomplete or inconsistent next group %o', async second => {
    apiMock.getTaskJournalItems
      .mockResolvedValueOnce({ items: [task(1)], total: 1 })
      .mockResolvedValueOnce(second);
    await expect(loadTaskWeekSchedule({ ...request(), assigneeKeys: keys(302) })).rejects.toThrow(/Повторите загрузку/);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(2);
  });

  it('CAL-02 rejects more tasks than requested in a page even when the total agrees', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: Array.from({ length: 201 }, (_, i) => task(i + 1)), total: 201 });
    await expect(loadTaskWeekSchedule(request())).rejects.toThrow('Повторите загрузку');
  });

  it('CAL-02 never retries a denied group as an unrestricted list', async () => {
    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('HTTP 403'));
    await expect(loadTaskWeekSchedule({ ...request(), assigneeKeys: keys(302) })).rejects.toThrow('HTTP 403');
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('CAL-02 does not silently skip a malformed ID in the selected group', async () => {
    await expect(loadTaskWeekSchedule({ ...request(), assigneeKeys: ['name:юрист', 'user:0'] })).rejects.toThrow('исполнителей');
    await expect(loadTaskWeekSchedule({ ...request(), assigneeKeys: ['user:7', 'user:0'] })).rejects.toThrow('исполнителей');
    expect(apiMock.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('uses one permission-scoped weekly query for legacy named assignees', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [task(1)], total: 1 });
    await loadTaskWeekSchedule({ ...request(), assigneeKeys: ['user:7', 'name:исполнитель'] });
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
    const filter = apiMock.getTaskJournalItems.mock.calls[0][0];
    expect(filter.includeOngoing).toBe(true);
    expect(filter.assigneeUserId).toBeUndefined();
    expect(filter.assigneeUserIds).toBeUndefined();
    expect(filter).toMatchObject({ calendarView: false, status: 'active', from: request().from, to: request().to });
  });

  it('does not fetch an unassigned schedule', async () => {
    expect(await loadTaskWeekSchedule({ ...request(), assigneeKeys: [] })).toEqual([]);
    expect(apiMock.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('does not present a partial schedule as complete after a failed page', async () => {
    apiMock.getTaskJournalItems
      .mockResolvedValueOnce({ items: [task(1)], total: 2 })
      .mockRejectedValueOnce(new Error('network error'));
    await expect(loadTaskWeekSchedule(request())).rejects.toThrow('network error');
  });

  it('rejects incomplete pages rather than claiming that missing appointments are free', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], total: 2 });
    await expect(loadTaskWeekSchedule(request())).rejects.toThrow('Не удалось загрузить расписание полностью');
  });

  it.each([
    { items: [task(1)], total: 2 },
    { items: [task(2)], total: 1 },
    { items: [task(2), task(3)], total: 2 },
  ])('rejects inconsistent availability across pages: %o', async (secondPage) => {
    apiMock.getTaskJournalItems
      .mockResolvedValueOnce({ items: [task(1)], total: 2 })
      .mockResolvedValueOnce(secondPage);
    await expect(loadTaskWeekSchedule(request())).rejects.toThrow('Расписание изменилось');
  });

  it('stops paging when the user closes the dialog or switches weeks', async () => {
    const controller = new AbortController();
    apiMock.getTaskJournalItems.mockImplementationOnce(async () => {
      controller.abort();
      return { items: [task(1)], total: 3 };
    });
    await expect(loadTaskWeekSchedule({ ...request(), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });
});
