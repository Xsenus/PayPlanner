import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { apiMock, authState, createTask, renderJournal, setupTaskJournalTests, toastMock } from './TaskJournal.test-support';

describe('TaskJournal calendar load: changing duration', () => {
  setupTaskJournalTests();
  const heading = 'Календарь задач';
  const base = Date.parse('2026-06-04T05:00:00Z');
  const at = (minute: number) => new Date(base + minute * 60_000).toISOString();
  const payment = {
    contractorPaymentEnabled: true, contractorPaymentAmount: 1250, contractorPaymentDueDate: null,
    contractorPaymentOnResult: true, contractorPaymentResultDelayDays: 0,
  };
  const mount = async (policy: 'warn' | 'block', offset = 61) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T07:00:00Z'));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'day', calendarConflictPolicy: policy,
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Asia/Novosibirsk' } : null);
    const participant = { role: 'assignee' as const, userId: 9, displayName: 'Второй исполнитель' };
    const journal = await renderJournal([
      createTask({ ...payment, dueAt: at(0), plannedDurationMinutes: 60, isUnderControl: true, participants: [participant] }),
      createTask({ id: 102, dueAt: at(offset), title: 'Не показывать название', isUnderControl: false,
        assigneeUserId: 8, assigneeName: 'Другой сотрудник', participants: [participant] }),
    ], { initialView: 'calendar', withRoute: true, withRoleRerender: true, underControlOnly: true, periodMode: 'day' });
    await screen.findByRole('button', { name: '+15 мин' });
    apiMock.getTaskJournalItems.mockClear();
    return journal;
  };
  const click = (shrink = false) => fireEvent.click(screen.getByRole('button', { name: shrink ? '−15 мин' : '+15 мин' }));

  it.each(['block', 'warn'] as const)('handles new overlap for a co-executor in %s mode without disclosing a hidden title', async policy => {
    await mount(policy);
    click();
    if (policy === 'block') {
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
        'Увеличение длительности заблокировано: в это время исполнитель занят.', heading));
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
        'Длительность обновлена, но у исполнителя есть пересечение по времени.', heading));
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        ...payment, plannedDurationMinutes: 75, dueAt: at(0), expectedDueAt: at(0),
        calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'warn', expectedUpdatedAt: expect.any(String) },
      }));
    }
    const checks = apiMock.getTaskJournalItems.mock.calls.map(([query]) => query).filter(query => query.assigneeUserId);
    expect(checks.map(query => query.assigneeUserId)).toEqual([7, 9]);
    expect(checks[1].to).toBe(new Date(base + 75 * 60_000 - 1).toISOString());
  });

  it('allows an exactly adjacent slot even in block mode', async () => {
    await mount('block', 75);
    click();
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      ...payment, plannedDurationMinutes: 75, dueAt: at(0), expectedDueAt: at(0),
      calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
    })));
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('shortens an already overlapping task without requesting availability', async () => {
    await mount('block', 5);
    click(true);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      ...payment, plannedDurationMinutes: 45, dueAt: at(0), expectedDueAt: at(0),
      calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
    })));
    expect(apiMock.getTaskJournalItems.mock.calls.some(([query]) => query.assigneeUserId)).toBe(false);
  });

  it('keeps the old duration when availability is incomplete, then allows a retry', async () => {
    await mount('warn', 75);
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], total: 1 });
    click();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      'Не удалось проверить занятость исполнителей. Длительность не изменена. Повторите попытку.', heading));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    click();
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
  });

  it.each(['role', 'another user', 'unmount'] as const)('drops a pending read and does not send a stale change after %s', async lifetime => {
    const journal = await mount('block');
    let complete!: () => void;
    apiMock.getTaskJournalItems.mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ items: [], total: 0 });
    }));
    click();
    click();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
    const signal: AbortSignal = apiMock.getTaskJournalItems.mock.calls[0][1].signal;
    if (lifetime === 'unmount') journal.unmount();
    else if (lifetime === 'role') fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
      detail: { source: 'realtime', reason: 'user-role-changed' },
    }));
    else {
      authState.user = { ...authState.user, id: 17 };
      fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
    }
    expect(signal.aborted).toBe(true);
    await act(async () => { complete(); });
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });
});
