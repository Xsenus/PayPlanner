import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  apiMock, authState, createTask, permissionsState, renderJournal, setupTaskJournalTests,
} from './TaskJournal.test-support';

describe('saved approval queue in the task card', () => {
  setupTaskJournalTests();

  it.each(['legacy', 'modern'] as const)('hands off the decision between two employees after reopening the %s card', async (taskCardWindowMode) => {
    const first = { id: 301, userId: 7, displayName: 'Первый проверяющий', role: 'approver', sortOrder: 0 } as const;
    const last = { id: 417, userId: 11, displayName: 'Второй проверяющий', role: 'approver', sortOrder: 1 } as const;
    const settings = { taskCardWindowMode, approvalQuickActionMode: 'separateButton' } as const;
    const submitted = createTask({
      status: 'onApproval', result: 'Итог проверки', authorUserId: 8, assigneeUserId: 9,
      updatedAt: '2026-12-17T01:00:00.0000001Z',
      // Порядок массива не обязан совпадать с очередью, сохранённой для этой задачи.
      participants: [{ ...last, approvalStatus: 'pending' }, { ...first, approvalStatus: 'pending' }],
    });
    const advanced = createTask({
      ...submitted, updatedAt: '2026-12-17T01:00:00.0000002Z',
      participants: [{ ...last, approvalStatus: 'pending' }, { ...first, approvalStatus: 'approved' }],
    });

    // Каждый вход в карточку заново читает снимок журнала; транспорт заменён учебными ответами.
    async function open(task: typeof submitted, employee: typeof first | typeof last, current: typeof first | typeof last) {
      authState.isAdmin = false;
      permissionsState.taskCanEdit = false;
      authState.user = { id: employee.userId, fullName: employee.displayName, email: 'workflow@example.invalid' };
      apiMock.getTaskJournalItem.mockResolvedValue(task);
      apiMock.getTaskCompletionRoute.mockResolvedValue({
        active: true, required: false, reviewerName: current.displayName, source: 'manual',
        canReturnForCorrection: false, canCompleteWithoutApproval: false, message: null,
      });
      const view = await renderJournal([task], { settings });
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
      const step = within(card.getByTestId('task-current-approval-step'));
      expect(await step.findByText(current.displayName)).toBeTruthy();
      return { view, card };
    }

    const waiting = await open(submitted, last, first);
    expect(waiting.card.queryByTestId('task-open-approval-decision')).toBeNull();
    waiting.view.unmount();

    const start = await open(submitted, first, first);
    fireEvent.click(start.card.getByTestId('task-open-approval-decision'));
    const intermediate = within(await screen.findByTestId('task-approval-decision-prompt'));
    expect(intermediate.queryByRole('button', { name: 'Согласовать и завершить' })).toBeNull();
    expect(intermediate.queryByRole('button', { name: 'Согласовать и отправить исполнителю' })).toBeNull();
    apiMock.updateTaskJournalApproval.mockResolvedValueOnce(advanced);
    fireEvent.click(intermediate.getByRole('button', { name: 'Согласовать' }));
    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledExactlyOnceWith(
      submitted.id, 'approved', submitted.result, first.id, undefined, undefined, submitted.updatedAt,
    ));
    await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
    start.view.unmount();

    const previous = await open(advanced, first, last);
    expect(previous.card.queryByTestId('task-open-approval-decision')).toBeNull();
    previous.view.unmount();

    const end = await open(advanced, last, last);
    fireEvent.click(end.card.getByTestId('task-open-approval-decision'));
    const final = within(await screen.findByTestId('task-approval-decision-prompt'));
    expect(final.getByRole('button', { name: 'Согласовать и отправить исполнителю' })).toBeTruthy();
    expect(final.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    fireEvent.click(final.getByRole('button', { name: 'Согласовать и завершить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenNthCalledWith(
      2, advanced.id, 'approved', advanced.result, last.id, 'complete', undefined, advanced.updatedAt,
    ));
    expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledTimes(2);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });
});
