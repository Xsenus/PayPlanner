import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TASK_JOURNAL_EVENT } from '../../utils/taskJournalStore';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { apiMock, authState, createTask, dialogMock, renderJournal, setupTaskJournalTests, taskScheduleFailure, toastMock } from './TaskJournal.test-support';

describe('TaskJournal calendar load: changing duration', () => {
  setupTaskJournalTests();
  const heading = 'Календарь задач';
  const base = Date.parse('2026-06-04T05:00:00Z');
  const at = (minute: number) => new Date(base + minute * 60_000).toISOString();
  const payment = {
    contractorPaymentEnabled: true, contractorPaymentAmount: 1250, contractorPaymentDueDate: null,
    contractorPaymentOnResult: true, contractorPaymentResultDelayDays: 0,
  };
  const mount = async (policy: 'warn' | 'block', offset = 61, restricted = false) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T07:00:00Z'));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'day', calendarConflictPolicy: policy,
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Asia/Novosibirsk' } : null);
    const participant = { role: 'assignee' as const, userId: 9, displayName: 'Второй исполнитель' };
    const tasks = [
      createTask({ ...payment, dueAt: at(0), plannedDurationMinutes: 60, isUnderControl: true, participants: [participant] }),
      createTask({ id: 102, dueAt: at(offset), title: 'Не показывать название', isUnderControl: false,
        assigneeUserId: 8, assigneeName: 'Другой сотрудник', participants: [participant] }),
    ];
    const journal = await renderJournal(tasks, { initialView: 'calendar', withRoute: true, withRoleRerender: true,
      settings: { restrictExecutorEditing: false, restrictExecutorDeadlineChanges: restricted,
        canDirectlyMoveOtherAuthorDeadline: false },
      nextRouteTaskId: 103, underControlOnly: true, periodMode: 'day' });
    await screen.findByRole('button', { name: '+15 мин' });
    apiMock.getTaskJournalItems.mockClear();
    return { ...journal, tasks };
  };
  const click = (shrink = false) => fireEvent.click(screen.getByRole('button', { name: shrink ? '−15 мин' : '+15 мин' }));
  it('CAL-06 disables both resize controls for an executor subject to deadline approval', async () => {
    await mount('warn', 60, true);
    for (const name of ['−15 мин', '+15 мин']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveProperty('disabled', true);
      fireEvent.click(button);
    }
    expect(apiMock.getTaskJournalItems).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });
  const deferResizeConfirmation = () => {
    let answer!: (accepted: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { answer = resolve; }));
    return answer;
  };

  it.each(['block', 'warn'] as const)('handles new overlap for a co-executor in %s mode without disclosing a hidden title', async policy => {
    await mount(policy);
    const answer = policy === 'warn' ? deferResizeConfirmation() : null;
    click();
    if (policy === 'block') {
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
        'Увеличение длительности заблокировано: в это время исполнитель занят.', heading));
      expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        description: expect.stringMatching(/занят|пересеч/i),
      })));
      expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toContain('Не показывать название');
      expect(apiMock.previewTaskSchedule).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        plannedDurationMinutes: 75, expectedDueAt: at(0), dueAt: at(0),
      }), expect.objectContaining({ signal: expect.objectContaining({ aborted: false }) }));
      expect(apiMock.previewTaskSchedule.mock.invocationCallOrder[0]).toBeLessThan(dialogMock.confirm.mock.invocationCallOrder[0]);
      click();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
      await act(async () => answer?.(true));
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
        'Длительность обновлена, но у исполнителя есть пересечение по времени.', heading));
      expect(dialogMock.confirm).toHaveBeenCalledOnce();
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        ...payment, plannedDurationMinutes: 75, dueAt: at(0), expectedDueAt: at(0),
        calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'warn', expectedUpdatedAt: expect.any(String) },
        scheduleConfirmationToken: 'preview-token',
      }));
      const [, preview] = apiMock.previewTaskSchedule.mock.calls[0];
      expect(preview.scheduleConfirmationToken).toBeUndefined();
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, { ...preview, scheduleConfirmationToken: 'preview-token' });
    }
    const checks = apiMock.getTaskJournalItems.mock.calls.map(([query]) => query).filter(query => query.assigneeUserId || query.assigneeUserIds);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ assigneeUserIds: [7, 9], calendarView: true, to: new Date(base + 75 * 60_000 - 1).toISOString() });
    expect(checks[0].assigneeUserId).toBeUndefined();
  });

  it('CAL-06 does not save or ask twice when a confirmed resize preview is stale', async () => {
    await mount('warn');
    apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure({ token: 'changed-schedule' }));
    click();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(apiMock.previewTaskSchedule).toHaveBeenCalledOnce();
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      plannedDurationMinutes: 75, scheduleConfirmationToken: 'preview-token',
    }));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('CAL-06 leaves duration unchanged when preview fails and requests a fresh token on retry', async () => {
    await mount('warn');
    apiMock.previewTaskSchedule.mockRejectedValueOnce(new Error('HTTP 403'));
    click();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    apiMock.previewTaskSchedule.mockResolvedValueOnce({ scheduleConfirmationToken: 'fresh-token' });
    click();
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      plannedDurationMinutes: 75, scheduleConfirmationToken: 'fresh-token',
    })));
    expect(apiMock.previewTaskSchedule).toHaveBeenCalledTimes(2);
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
  });

  it.each(['accept', 'cancel', 'block', 'unmount'] as const)(
    'CAL-06 handles a server-only resize conflict on %s', async action => {
      const journal = await mount(action === 'block' ? 'block' : 'warn', 75);
      apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure());
      const answer = action === 'block' ? null : deferResizeConfirmation();
      click();
      if (answer) {
        await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          description: expect.stringMatching(/занят|пересеч/i),
        })));
        expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toMatch(/Название скрытой задачи|server-token/);
        expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce();
        if (action === 'unmount') journal.unmount();
        await act(async () => answer(action !== 'cancel'));
      } else {
        await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
      }
      const [, original] = apiMock.updateTaskJournalItem.mock.calls[0];
      expect(original).toMatchObject({ plannedDurationMinutes: 75, dueAt: at(0), expectedDueAt: at(0) });
      expect(original.scheduleConfirmationToken).toBeUndefined();
      expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
      expect(dialogMock.confirm).toHaveBeenCalledTimes(action === 'block' ? 0 : 1);
      if (action === 'accept') {
        await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
        expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(2);
        expect(apiMock.updateTaskJournalItem).toHaveBeenLastCalledWith(101, { ...original, scheduleConfirmationToken: 'server-token' });
      } else {
        expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce();
        expect(toastMock.success).not.toHaveBeenCalled();
      }
    },
  );

  it('CAL-06 cancels a visible resize conflict, then changes the original duration once after confirmation', async () => {
    const { tasks } = await mount('warn');
    tasks[1] = { ...tasks[1], isUnderControl: true, title: 'Встреча второго исполнителя' };
    fireEvent(window, new CustomEvent(TASK_JOURNAL_EVENT));
    await screen.findAllByText(tasks[1].title);
    const article = screen.getAllByRole('article').find(node => within(node).queryByText(tasks[0].title));
    if (!article) throw new Error('Нет исходной задачи в панели загрузки.');
    const increase = within(article).getByRole('button', { name: '+15 мин' });
    const answer = deferResizeConfirmation();
    fireEvent.click(increase);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      description: expect.stringContaining(tasks[1].title),
    })));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    await act(async () => answer(false));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(increase).toHaveProperty('disabled', false);
    apiMock.previewTaskSchedule.mockResolvedValueOnce({ scheduleConfirmationToken: 'retry-token' });
    fireEvent.click(increase);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(expect.stringContaining(tasks[1].title), heading));
    expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
    expect(apiMock.previewTaskSchedule).toHaveBeenCalledTimes(2);
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      plannedDurationMinutes: 75, dueAt: at(0), scheduleConfirmationToken: 'retry-token',
    }));
  });

  it.each(['cancel', 'role', 'another user', 'another task', 'changed data', 'unmount'] as const)(
    'CAL-06 does not write a pending resize after %s', async change => {
      const journal = await mount('warn');
      const answer = deferResizeConfirmation();
      click();
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      if (change === 'unmount') journal.unmount();
      else if (change === 'role') {
        fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
          detail: { source: 'realtime', reason: 'user-role-changed' },
        }));
      } else if (change === 'another user') {
        authState.user = { ...authState.user, id: 17 };
        fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
      } else if (change === 'another task') {
        const other = createTask({ id: 103, title: 'Следующая задача' });
        apiMock.getTaskJournalItem.mockResolvedValueOnce(other);
        fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
        await waitFor(() => expect(screen.getByTestId('task-title-input')).toHaveProperty('value', other.title));
      } else if (change === 'changed data') {
        journal.tasks[0] = { ...journal.tasks[0], title: 'Длительность уже изменена', plannedDurationMinutes: 90 };
        fireEvent(window, new CustomEvent(TASK_JOURNAL_EVENT));
        await screen.findAllByText(journal.tasks[0].title);
      }
      await act(async () => answer(change !== 'cancel'));
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
      if (change === 'cancel') expect(screen.getByRole('button', { name: '+15 мин' })).toHaveProperty('disabled', false);
    },
  );

  it('allows an exactly adjacent slot even in block mode', async () => {
    await mount('block', 75);
    click();
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      ...payment, plannedDurationMinutes: 75, dueAt: at(0), expectedDueAt: at(0),
      calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
    })));
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(dialogMock.confirm).not.toHaveBeenCalled();
  });

  it('shortens an already overlapping task without requesting availability', async () => {
    await mount('block', 5);
    click(true);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      ...payment, plannedDurationMinutes: 45, dueAt: at(0), expectedDueAt: at(0),
      calendarChange: { operation: 'resize', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
    })));
    expect(apiMock.getTaskJournalItems.mock.calls.some(([query]) => query.assigneeUserId || query.assigneeUserIds)).toBe(false);
    expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
    expect(dialogMock.confirm).not.toHaveBeenCalled();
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
    expect(dialogMock.confirm).not.toHaveBeenCalled();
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
