import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import {
  apiMock, createTask, dialogMock, openFirstTaskForEdit, renderJournal, setupTaskJournalTests,
  taskScheduleFailure, toastMock, todayAt, toDatetimeLocalInputValue,
} from './TaskJournal.test-support';

describe.each(['legacy', 'modern'] as const)('CAL-06 server conflicts in the %s task card', taskCardWindowMode => {
  setupTaskJournalTests();

  const openDraft = async (policy: 'warn' | 'block', change: 'move' | 'resize') => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'list', periodMode: 'all', statusFilter: 'active', calendarConflictPolicy: policy,
    }));
    const task = createTask({ dueAt: todayAt(11), plannedDurationMinutes: 60 });
    const journal = await renderJournal([task], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, canDirectlyMoveOtherAuthorDeadline: true },
    });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const title = 'Проверить изменённое расписание';
    fireEvent.change(within(card).getByTestId('task-title-input'), { target: { value: title } });
    const dueAt = change === 'move' ? todayAt(16) : task.dueAt;
    const plannedDurationMinutes = change === 'resize' ? 90 : 60;
    if (change === 'move') {
      fireEvent.change(within(card).getByTestId('task-due-at-input'), {
        target: { value: toDatetimeLocalInputValue(new Date(dueAt)) },
      });
    } else {
      const duration = Array.from(card.querySelectorAll('option[value="90"]'))
        .find(option => option.textContent === '1 ч 30 мин')?.closest('select');
      if (!duration) throw new Error('Нет поля длительности в карточке задачи.');
      fireEvent.change(duration, { target: { value: '90' } });
    }
    const save = () => fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
    const expected = {
      title, dueAt, plannedDurationMinutes, expectedDueAt: task.dueAt,
      expectedScheduleVersion: task.updatedAt, expectedPlannedDurationMinutes: 60,
    };
    return { journal, save, expected };
  };

  it.each(['move', 'resize'] as const)('confirms one %s retry with the same draft and original deadline', async change => {
    const { save, expected } = await openDraft('warn', change);
    apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure());
    let answer!: (accepted: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { answer = resolve; }));
    save();
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      description: expect.stringMatching(/занят|пересеч/i),
    })));
    expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toMatch(/Название скрытой задачи|server-token/);
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining(expected));
    const [, first] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(first.scheduleConfirmationToken).toBeUndefined();
    expect(toastMock.success).not.toHaveBeenCalled();
    await act(async () => answer(true));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Задача обновлена.', 'Журнал задач'));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(2);
    expect(apiMock.updateTaskJournalItem).toHaveBeenLastCalledWith(101, { ...first, scheduleConfirmationToken: 'server-token' });
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'block', 'role change', 'second conflict'] as const)(
    'keeps the draft safe on %s and does not repeat confirmation', async action => {
      const { save, expected } = await openDraft(action === 'block' ? 'block' : 'warn', 'move');
      apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure());
      if (action === 'second conflict') apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure({ token: 'changed-token' }));
      let answer!: (accepted: boolean) => void;
      if (action !== 'block') dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { answer = resolve; }));
      save();
      if (action !== 'block') {
        await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
        if (action === 'role change') {
          fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
            detail: { source: 'realtime', reason: 'user-role-changed' },
          }));
        }
        await act(async () => answer(action !== 'cancel'));
      }
      if (action === 'block' || action === 'second conflict') await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(action === 'second conflict' ? 2 : 1);
      expect(dialogMock.confirm).toHaveBeenCalledTimes(action === 'block' ? 0 : 1);
      expect(toastMock.success).not.toHaveBeenCalled();
      if (action !== 'role change') {
        const draft = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
        expect(draft.getByTestId('task-title-input')).toHaveProperty('value', expected.title);
        expect(draft.getByTestId('task-due-at-input')).toHaveProperty('value', toDatetimeLocalInputValue(new Date(expected.dueAt)));
        expect(draft.getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false);
      }
    },
  );

  it('keeps duration locked when the assignee can edit but cannot move the deadline', async () => {
    await renderJournal([createTask()], {
      settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true,
        canDirectlyMoveOtherAuthorDeadline: false },
    });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const duration = Array.from(card.querySelectorAll('option[value="90"]'))
      .find(option => option.textContent === '1 ч 30 мин')?.closest('select');
    expect(duration).toHaveProperty('disabled', true);
    expect(within(card).getByTestId('task-title-input')).toHaveProperty('disabled', false);
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('does not offer a delayed server conflict after closing the journal', async () => {
    const { journal, save } = await openDraft('warn', 'resize');
    let reject!: (error: Error) => void;
    apiMock.updateTaskJournalItem.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    save();
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce());
    journal.unmount();
    await act(async () => reject(taskScheduleFailure()));
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce();
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
