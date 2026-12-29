import { setupTaskJournalTests, apiMock, toastMock, authState, permissionsState, todayAt, toDatetimeLocalInputValue, createTask, renderJournal, openFirstTaskForEdit } from './TaskJournal.test-support';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TASK_JOURNAL_REALTIME_EVENT } from '../../services/realtimeNotifications';
import { type TaskJournalItem } from '../../utils/taskJournalStore';
import { FORCED_TASK_SNOOZE_STORAGE_KEY, getForcedTaskApprovalSnoozeKey, getForcedTaskDeadlineChangeSnoozeKey, getForcedTaskSnoozeStorageKey, snoozeForcedTaskActions } from '../../utils/forcedTaskActionSnoozes';

describe('TaskJournal', () => {
  setupTaskJournalTests();

  const reviewedTask = () => createTask({
    status: 'onApproval', assigneeUserId: 9, result: 'Первая сдача', updatedAt: '2026-12-18T01:00:00.1234567Z',
    participants: [{ id: 77, userId: 7, role: 'approver', displayName: 'Проверяющий', approvalStatus: 'pending' }],
  });

  it.each([
    ['legacy', 'complete'], ['modern', 'complete'], ['legacy', 'revision'], ['modern', 'revision'],
    ['legacy', 'prompt'], ['modern', 'prompt'],
  ] as const)('pins the displayed version across a billing refresh and keeps the %s %s decision on conflict', async (taskCardWindowMode, action) => {
    const task = reviewedTask();
    apiMock.updateTaskJournalApproval.mockRejectedValueOnce(new Error('HTTP 409 - Изменено'));
    await renderJournal([task], { settings: { taskCardWindowMode } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    if (action === 'complete') fireEvent.click(card.getByRole('button', { name: 'Согласовать' }));
    if (action === 'revision') {
      fireEvent.click(card.getByRole('button', { name: 'На доработку' }));
      fireEvent.change(screen.getByLabelText('Комментарий для исполнителя'), { target: { value: 'Поправить сумму' } });
    }
    apiMock.getTaskJournalItem.mockResolvedValue({ ...task, updatedAt: '2026-12-18T01:00:00.1234568Z', result: 'Повторная сдача' });
    act(() => window.dispatchEvent(new CustomEvent('pp.task_journal.changed', { detail: { bulkBillingIds: [task.id] } })));
    await waitFor(() => expect(apiMock.getTaskJournalItem).toHaveBeenCalledWith(task.id));
    if (action === 'prompt') {
      fireEvent.click(card.getByTestId('task-open-approval-decision'));
      expect(within(await screen.findByTestId('task-approval-decision-prompt')).getByText('Первая сдача')).toBeTruthy();
    }
    const submit = screen.getByRole('button', { name: action === 'revision' ? 'Отправить на доработку с поправками'
      : action === 'prompt' ? 'Согласовать и завершить' : /Согласовать и завершить задачу/ });
    fireEvent.click(submit);
    await screen.findByText(/перечитайте результат перед решением/);
    expect(submit).toHaveProperty('disabled', true);
    if (action === 'revision') expect(screen.getByLabelText('Комментарий для исполнителя')).toHaveProperty('value', 'Поправить сумму');
    fireEvent.click(submit);
    expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledExactlyOnceWith(task.id,
      action === 'revision' ? 'revisionRequested' : 'approved', action === 'revision' ? 'Поправить сумму' : task.result, 77,
      action === 'revision' ? undefined : 'complete', undefined, task.updatedAt);
  });

  it('keeps a revision comment and a null task version on a conflict from the journal', async () => {
    apiMock.updateTaskJournalApproval.mockRejectedValueOnce(new Error('HTTP 409 Conflict'));
    const task = { ...reviewedTask(), updatedAt: null };
    await renderJournal([task]);
    fireEvent.click(screen.getByRole('button', { name: 'Действие по согласованию' }));
    const prompt = within(await screen.findByTestId('task-approval-decision-prompt'));
    const comment = prompt.getByLabelText('Комментарий для возврата на доработку');
    fireEvent.change(comment, { target: { value: 'Уточнить срок' } });
    const submit = prompt.getByRole('button', { name: 'Вернуть на доработку' });
    fireEvent.click(submit);
    await prompt.findByText(/перечитайте результат перед решением/);
    expect(comment).toHaveProperty('value', 'Уточнить срок');
    expect(submit).toHaveProperty('disabled', true);
    expect(prompt.getByRole('button', { name: 'Согласовать и завершить' })).toHaveProperty('disabled', true);
    expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledExactlyOnceWith(101, 'revisionRequested', 'Уточнить срок', 77,
      undefined, undefined, null);
  });


  it('shows only tasks that reached the current approver in approvals mode', async () => {
    authState.isAdmin = false;

    const approvalTask = createTask({
      id: 201,
      title: 'Согласовать проект',
      status: 'onApproval',
      assigneeUserId: 8,
      participants: [
        { userId: 7, role: 'approver', displayName: 'Администратор', sortOrder: 0, approvalStatus: 'pending' },
      ],
    });
    const laterApprovalTask = createTask({
      id: 202,
      title: 'Ждет предыдущего согласующего',
      status: 'onApproval',
      assigneeUserId: 8,
      participants: [
        { userId: 9, role: 'approver', displayName: 'Первый согласующий', sortOrder: 0, approvalStatus: 'pending' },
        { userId: 7, role: 'approver', displayName: 'Администратор', sortOrder: 1, approvalStatus: 'pending' },
      ],
    });
    const regularTask = createTask({
      id: 203,
      title: 'Обычная задача',
      status: 'new',
      assigneeUserId: 7,
    });

    await renderJournal([approvalTask, laterApprovalTask, regularTask], {
      mode: 'approvals',
      waitForTitle: approvalTask.title,
    });

    expect(screen.getByRole('heading', { name: 'Согласования' })).toBeTruthy();
    expect(screen.getAllByText(approvalTask.title).length).toBeGreaterThan(0);
    expect(screen.queryByText(laterApprovalTask.title)).toBeNull();
    expect(screen.queryByText(regularTask.title)).toBeNull();
  });

  it('shows pending deadline change requests in approvals mode for the reviewer', async () => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };

    const deadlineRequestTask = createTask({
      id: 204,
      title: 'Перенести срок подготовки документов',
      status: 'new',
      authorUserId: 8,
      authorName: 'Постановщик',
      assigneeUserId: 7,
      assigneeName: 'Исполнитель',
      activeDeadlineChangeRequests: [
        {
          id: 901,
          taskJournalItemId: 204,
          requestedByUserId: 7,
          requestedByName: 'Исполнитель',
          reviewerUserId: 8,
          reviewerName: 'Постановщик',
          currentDueAt: todayAt(18),
          requestedDueAt: todayAt(20),
          reason: 'Нужно дождаться документы от клиента',
          status: 'pending',
          decisionDueAt: null,
          decisionComment: null,
          decidedByUserId: null,
          decidedByName: null,
          decidedAt: null,
          createdCommentId: 501,
          decisionCommentId: null,
          createdAt: todayAt(12),
          updatedAt: todayAt(12),
        },
      ],
    });
    const regularTask = createTask({
      id: 205,
      title: 'Обычная задача без согласования',
      status: 'new',
      authorUserId: 8,
      assigneeUserId: 7,
    });

    await renderJournal([deadlineRequestTask, regularTask], {
      mode: 'approvals',
      waitForTitle: deadlineRequestTask.title,
    });

    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(
      expect.objectContaining({ includeDeadlineChangeRequests: true }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getAllByText(deadlineRequestTask.title).length).toBeGreaterThan(0);
    expect(screen.getByTestId('task-deadline-change-request-badge-204')).toBeTruthy();
    expect(screen.getAllByText('Запрос переноса срока').length).toBeGreaterThan(0);
    expect(screen.queryByText(regularTask.title)).toBeNull();
  });

  describe.each(['legacy', 'modern'] as const)('routed decisions: %s', (mode) => {
    const deadlineRequest = () => ({ id: 902, taskJournalItemId: 101, requestedByUserId: 8,
      requestedByName: 'Исполнитель', reviewerUserId: 7, reviewerName: 'Постановщик',
      currentDueAt: todayAt(18), requestedDueAt: todayAt(20), reason: 'Синтетическая причина',
      status: 'pending', decisionDueAt: null, decisionComment: null, decidedByUserId: null,
      decidedByName: null, decidedAt: null, createdCommentId: 501, decisionCommentId: null,
      createdAt: todayAt(12), updatedAt: todayAt(12) });
    async function openDeadline(options: { nextRouteTaskId?: number } = {}) {
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([deadlineRequest()]);
      await renderJournal([createTask({ authorUserId: 7, assigneeUserId: 8 }), createTask({ id: 102, title: 'Другая задача' })],
        { withRoute: true, unmountOnTaskClose: true, nextRouteTaskId: options.nextRouteTaskId, settings: { taskCardWindowMode: mode } });
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(await within(card).findByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));
      const prompt = await screen.findByTestId('deadline-change-decision-prompt');
      expect(screen.getByTestId(`task-${mode}-card-window`)).toBeTruthy();
      expect(screen.queryByTestId('returned-to-case')).toBeNull();
      return prompt;
    }
    it('refreshes a routed decision when settings change and dismisses it only after reassignment', async () => {
      const prompt = await openDeadline();
      const comment = within(prompt).getByLabelText('Комментарий к решению');
      fireEvent.change(comment, { target: { value: 'Черновик согласования' } });
      const changed = () => act(() => window.dispatchEvent(new CustomEvent(TASK_JOURNAL_REALTIME_EVENT, {
        detail: { settingsChanged: true },
      })));
      const firstReads = apiMock.getTaskJournalDeadlineChangeRequests.mock.calls.length;
      changed();
      await waitFor(() => expect(apiMock.getTaskJournalDeadlineChangeRequests.mock.calls.length).toBeGreaterThan(firstReads));
      expect(within(prompt).getByDisplayValue('Черновик согласования')).toBeTruthy();
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{
        ...deadlineRequest(), reviewerUserId: 9, requiresIndependentReviewer: true,
      }]);
      changed();
      await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull(), { timeout: 3000 });
      expect(screen.getByTestId(`task-${mode}-card-window`)).toBeTruthy();
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
      expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    });

    it('removes the protected decision when an additional executor is still listed as reviewer', async () => {
      const request = { ...deadlineRequest(), requiresIndependentReviewer: true };
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([request]);
      await renderJournal([createTask({ authorUserId: 7, assigneeUserId: 8, activeDeadlineChangeRequests: [request],
        participants: [{ id: 71, role: 'assignee', userId: 7, displayName: 'Второй исполнитель' }] })],
        { settings: { taskCardWindowMode: mode, restrictExecutorDeadlineChanges: false } });
      expect(screen.queryByRole('button', { name: 'Рассмотреть запрос переноса срока' })).toBeNull();
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${mode}-card-window`));
      expect(await card.findByText(/Синтетическая причина/)).toBeTruthy();
      expect(card.queryByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' })).toBeNull();
    });

    it('closes the same pending request if its reviewer changes during review', async () => {
      const request = { ...deadlineRequest(), requiresIndependentReviewer: true };
      const task = createTask({ authorUserId: 7, assigneeUserId: 8, dueAt: request.currentDueAt, activeDeadlineChangeRequests: [request] });
      await renderJournal([task], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      const prompt = await screen.findByTestId('deadline-change-decision-prompt');
      expect(within(prompt).getByRole('button', { name: 'Согласовать перенос' })).toHaveProperty('disabled', false);
      apiMock.getTaskJournalItems.mockResolvedValue({ items: [{ ...task, authorUserId: 9,
        activeDeadlineChangeRequests: [{ ...request, reviewerUserId: 9 }] }], page: 1, pageSize: 100, total: 1 });
      act(() => window.dispatchEvent(new CustomEvent(TASK_JOURNAL_REALTIME_EVENT)));
      await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull(), { timeout: 3000 });
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
      expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    });

    it('refreshes an open decision when only the requester’s restriction changes and keeps the draft', async () => {
      const request = { ...deadlineRequest(), deadlineRestrictionAppliesToRequester: false };
      const task = createTask({ authorUserId: 7, assigneeUserId: 8, dueAt: todayAt(15), activeDeadlineChangeRequests: [request] });
      await renderJournal([task], { mode: 'approvals', settings: {
        taskCardWindowMode: mode, restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: false,
      } });
      const prompt = within(await screen.findByTestId('deadline-change-decision-prompt'));
      const approval = prompt.getByRole('button', { name: 'Согласовать перенос' });
      const dueAt = prompt.getByLabelText('Новый срок задачи');
      const comment = prompt.getByLabelText('Комментарий к решению');
      expect(approval).toHaveProperty('disabled', false);
      fireEvent.change(dueAt, { target: { value: '2027-02-15T15:25' } });
      fireEvent.change(comment, { target: { value: 'Проверяю перенос' } });
      for (const restricted of [true, false]) {
        apiMock.getTaskJournalItems.mockResolvedValue({ items: [{ ...task,
          activeDeadlineChangeRequests: [{ ...request, deadlineRestrictionAppliesToRequester: restricted }],
        }], page: 1, pageSize: 100, total: 1 });
        act(() => window.dispatchEvent(new CustomEvent(TASK_JOURNAL_REALTIME_EVENT)));
        await waitFor(() => expect(approval).toHaveProperty('disabled', restricted), { timeout: 3000 });
        expect(dueAt).toHaveProperty('disabled', restricted);
        expect(dueAt).toHaveProperty('value', '2027-02-15T15:25');
        expect(comment).toHaveProperty('value', 'Проверяю перенос');
        expect(prompt.getByRole('button', { name: 'Отказать' })).toHaveProperty('disabled', false);
      }
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
      expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    });

    it.each([true, false])('checks the requester’s personal rule for outdated requests (%s)', async (selected) => {
      const request = { ...deadlineRequest(), deadlineRestrictionAppliesToRequester: selected };
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([request]);
      await renderJournal([createTask({ authorUserId: 7, assigneeUserId: 8, dueAt: todayAt(15),
        activeDeadlineChangeRequests: [{ ...request, deadlineRestrictionAppliesToRequester: !selected }],
      })],
        { settings: { taskCardWindowMode: mode, restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: !selected } });
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${mode}-card-window`));
      await card.findByText(/Синтетическая причина/);
      expect(Boolean(card.queryByText(/Согласующий должен отклонить прежний запрос/))).toBe(selected);
      fireEvent.click(card.getByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));
      const prompt = within(await screen.findByTestId('deadline-change-decision-prompt'));
      expect(prompt.getByRole('button', { name: 'Согласовать перенос' })).toHaveProperty('disabled', selected);
    });

    it('uses the current deadline from the card even while the journal still shows the old deadline', async () => {
      const request = { ...deadlineRequest(), requiresIndependentReviewer: true };
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{ ...request, actualDueAt: todayAt(15) }]);
      await renderJournal([createTask({ authorUserId: 7, assigneeUserId: 8, dueAt: request.currentDueAt })],
        { settings: { taskCardWindowMode: mode } });
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${mode}-card-window`));
      expect(await card.findByText(/Согласующий должен отклонить прежний запрос/)).toBeTruthy();
      fireEvent.click(card.getByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));
      const prompt = within(await screen.findByTestId('deadline-change-decision-prompt'));
      expect(prompt.getByRole('button', { name: 'Согласовать перенос' })).toHaveProperty('disabled', true);
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    });

    it('only allows declining an independent request after the deadline was moved directly', async () => {
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{ ...deadlineRequest(), requiresIndependentReviewer: true }]);
      await renderJournal([createTask({ authorUserId: 7, assigneeUserId: 8, dueAt: todayAt(15) })],
        { settings: { taskCardWindowMode: mode, restrictExecutorDeadlineChanges: true } });
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${mode}-card-window`));
      expect(await card.findByText(/Согласующий должен отклонить прежний запрос/)).toBeTruthy();
      fireEvent.click(card.getByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));
      const prompt = within(await screen.findByTestId('deadline-change-decision-prompt'));
      expect(prompt.getByRole('button', { name: 'Согласовать перенос' })).toHaveProperty('disabled', true);
      expect(prompt.getByLabelText('Новый срок задачи')).toHaveProperty('disabled', true);
      fireEvent.change(prompt.getByLabelText('Комментарий к решению'), { target: { value: 'Уже перенесено' } });
      fireEvent.click(prompt.getByRole('button', { name: 'Отказать' }));
      await waitFor(() => expect(apiMock.rejectTaskJournalDeadlineChangeRequest).toHaveBeenCalledWith(101, 902, { comment: 'Уже перенесено' }));
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    });

    it.each(['approve', 'reject'] as const)('keeps the card until a successful deadline %s and then returns to the case', async (decision) => {
      const prompt = await openDeadline();
      fireEvent.change(within(prompt).getByLabelText('Комментарий к решению'), { target: { value: 'Синтетическое решение' } });
      fireEvent.click(within(prompt).getByRole('button', { name: decision === 'approve' ? 'Согласовать перенос' : 'Отказать' }));
      await screen.findByTestId('returned-to-case');
      expect(decision === 'approve' ? apiMock.approveTaskJournalDeadlineChangeRequest : apiMock.rejectTaskJournalDeadlineChangeRequest)
        .toHaveBeenCalledWith(101, 902, expect.objectContaining({ comment: 'Синтетическое решение' }));
    });
    it('retains the selected deadline and decision comment after a network failure and sends them on retry', async () => {
      apiMock.approveTaskJournalDeadlineChangeRequest.mockRejectedValueOnce(new Error('Синтетический отказ сети'));
      const prompt = await openDeadline();
      const date = new Date(deadlineRequest().requestedDueAt);
      date.setHours(date.getHours() + 2);
      const input = within(prompt).getByLabelText('Новый срок задачи') as HTMLInputElement;
      const selected = toDatetimeLocalInputValue(date);
      fireEvent.change(input, { target: { value: selected } });
      fireEvent.change(within(prompt).getByLabelText('Комментарий к решению'), { target: { value: 'Новый срок согласован' } });
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));
      await within(prompt).findByText('Синтетический отказ сети');
      expect(input.value).toBe(selected);
      expect((within(prompt).getByLabelText('Комментарий к решению') as HTMLTextAreaElement).value).toBe('Новый срок согласован');
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));
      await waitFor(() => expect(apiMock.approveTaskJournalDeadlineChangeRequest).toHaveBeenCalledTimes(2));
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).toHaveBeenNthCalledWith(2, 101, 902, {
        approvedDueAt: date.toISOString(), comment: 'Новый срок согласован',
      });
    });

    it('keeps the card on error and after snoozing the decision', async () => {
      apiMock.approveTaskJournalDeadlineChangeRequest.mockRejectedValueOnce(new Error('Синтетический отказ сети'));
      const prompt = await openDeadline();
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));
      await within(prompt).findByText('Синтетический отказ сети');
      expect(screen.queryByTestId('returned-to-case')).toBeNull();
      fireEvent.click(within(prompt).getByText('Отложить')); fireEvent.click(within(prompt).getByRole('button', { name: '10 мин' }));
      await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull());
      expect(screen.getByTestId(`task-${mode}-card-window`)).toBeTruthy();
    });
    it('does not close another routed task from a delayed deadline response', async () => {
      let finish!: (task: TaskJournalItem) => void;
      apiMock.approveTaskJournalDeadlineChangeRequest.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      apiMock.getTaskJournalItem.mockImplementation(async (id: number) => id === 102
        ? createTask({ id: 102, title: 'Другая задача' }) : createTask({ authorUserId: 7, assigneeUserId: 8 }));
      const prompt = await openDeadline({ nextRouteTaskId: 102 });
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));
      await waitFor(() => expect(apiMock.approveTaskJournalDeadlineChangeRequest).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
      await waitFor(() => expect((within(screen.getByTestId(`task-${mode}-card-window`)).getByTestId('task-title-input') as HTMLInputElement).value).toBe('Другая задача'));
      await act(async () => finish(createTask({ dueAt: todayAt(20) })));
      expect(screen.queryByTestId('returned-to-case')).toBeNull();
      expect(screen.getByTestId(`task-${mode}-card-window`)).toBeTruthy();
      expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull();
      expect((screen.getByTestId('task-title-input') as HTMLInputElement).value).toBe('Другая задача');
    });
    it('ignores a late approval response after navigation to another routed task', async () => {
      let finish!: (task: TaskJournalItem) => void;
      const pendingTask = createTask({ status: 'onApproval', result: 'Работа выполнена', authorUserId: 8, assigneeUserId: 8,
        participants: [{ id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' }] });
      const otherTask = createTask({ id: 102, title: 'Другая задача' });
      apiMock.updateTaskJournalApproval.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      apiMock.getTaskJournalItem.mockImplementation(async (id: number) => id === 102 ? otherTask : pendingTask);
      await renderJournal([pendingTask, otherTask], { withRoute: true, unmountOnTaskClose: true, nextRouteTaskId: 102,
        settings: { taskCardWindowMode: mode } });
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(within(card).getByTestId('task-open-approval-decision'));
      const prompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать и завершить' }));
      await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
      await waitFor(() => expect((screen.getByTestId('task-title-input') as HTMLInputElement).value).toBe('Другая задача'));
      await act(async () => finish({ ...pendingTask, status: 'done' }));
      expect(screen.queryByTestId('returned-to-case')).toBeNull();
      expect((screen.getByTestId('task-title-input') as HTMLInputElement).value).toBe('Другая задача');
      expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
    });
    it('clears the routed decision after returning to the journal in the same component', async () => {
      const task = createTask({ status: 'onApproval', result: 'Работа выполнена', authorUserId: 8, assigneeUserId: 8,
        participants: [{ id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' }] });
      await renderJournal([task], { withRoute: true, settings: { taskCardWindowMode: mode } });
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(within(card).getByTestId('task-open-approval-decision'));
      const prompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать и завершить' }));
      await screen.findByTestId('task-view-controls');
      await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
      expect(screen.queryByTestId(`task-${mode}-card-window`)).toBeNull();
    });
    it('preserves the modal deadline decision in the approvals journal with a route callback', async () => {
      const request = deadlineRequest(); const task = createTask({ authorUserId: 7, assigneeUserId: 8, activeDeadlineChangeRequests: [request] });
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([request]);
      await renderJournal([task], { withRoute: true, mode: 'approvals', settings: { taskCardWindowMode: mode } });
      const automatic = await screen.findByTestId('deadline-change-decision-prompt');
      fireEvent.click(within(automatic).getByText('Отложить')); fireEvent.click(within(automatic).getByRole('button', { name: '10 мин' }));
      await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull());
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(await within(card).findByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));
      const prompt = await screen.findByTestId('deadline-change-decision-prompt');
      expect(screen.queryByTestId(`task-${mode}-card-window`)).toBeNull();
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));
      await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull());
      expect(apiMock.approveTaskJournalDeadlineChangeRequest).toHaveBeenCalledWith(101, 902, expect.any(Object));
    });
    it('keeps the routed approval decision available until the approver finishes', async () => {
      await renderJournal([createTask({ status: 'onApproval', result: 'Работа выполнена', authorUserId: 8, assigneeUserId: 8,
        participants: [{ id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' }] })],
      { withRoute: true, unmountOnTaskClose: true, settings: { taskCardWindowMode: mode } });
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(within(card).getByTestId('task-open-approval-decision'));
      const prompt = await screen.findByTestId('task-approval-decision-prompt');
      expect(screen.queryByTestId('returned-to-case')).toBeNull();
      expect(screen.getByTestId(`task-${mode}-card-window`)).toBeTruthy();
      fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать и завершить' }));
      await screen.findByTestId('returned-to-case');
      expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(101, 'approved', 'Работа выполнена', 77, 'complete', undefined, todayAt(9));
    });
  });

  it('shows a forced decision prompt for deadline change requests in approvals mode', async () => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };
    const requestedDueAt = todayAt(20);

    const deadlineRequestTask = createTask({
      id: 206,
      title: 'Согласовать перенос срока документов',
      status: 'new',
      authorUserId: 8,
      authorName: 'Постановщик',
      assigneeUserId: 7,
      assigneeName: 'Исполнитель',
      activeDeadlineChangeRequests: [
        {
          id: 902,
          taskJournalItemId: 206,
          requestedByUserId: 7,
          requestedByName: 'Исполнитель',
          reviewerUserId: 8,
          reviewerName: 'Постановщик',
          currentDueAt: todayAt(18),
          requestedDueAt,
          reason: 'Документы будут готовы завтра',
          status: 'pending',
          decisionDueAt: null,
          decisionComment: null,
          decidedByUserId: null,
          decidedByName: null,
          decidedAt: null,
          createdCommentId: 501,
          decisionCommentId: null,
          createdAt: todayAt(12),
          updatedAt: todayAt(12),
        },
      ],
    });

    await renderJournal([deadlineRequestTask], {
      mode: 'approvals',
      waitForTitle: deadlineRequestTask.title,
    });

    const prompt = await screen.findByTestId('deadline-change-decision-prompt');
    expect(within(prompt).getByText('У вас запросили перенос срока по задаче')).toBeTruthy();
    expect(within(prompt).getByText('Документы будут готовы завтра')).toBeTruthy();

    const approvedDueAtInput = within(prompt).getByLabelText('Новый срок задачи') as HTMLInputElement;
    expect(approvedDueAtInput.value).toBe(toDatetimeLocalInputValue(new Date(requestedDueAt)));
    const changedDueAt = new Date(requestedDueAt);
    changedDueAt.setHours(changedDueAt.getHours() + 2);
    fireEvent.change(approvedDueAtInput, {
      target: { value: toDatetimeLocalInputValue(changedDueAt) },
    });

    fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать перенос' }));

    await waitFor(() => expect(apiMock.approveTaskJournalDeadlineChangeRequest).toHaveBeenCalledWith(206, 902, {
      approvedDueAt: changedDueAt.toISOString(),
      comment: null,
    }));
  });

  it('closes a forced deadline prompt when its task was deleted elsewhere', async () => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };
    const deletedTask = createTask({
      id: 208,
      title: 'Удалённая задача с переносом срока',
      authorUserId: 8,
      assigneeUserId: 7,
      activeDeadlineChangeRequests: [{
        id: 904,
        taskJournalItemId: 208,
        requestedByUserId: 7,
        requestedByName: 'Исполнитель',
        reviewerUserId: 8,
        reviewerName: 'Постановщик',
        currentDueAt: todayAt(18),
        requestedDueAt: todayAt(20),
        reason: 'Ожидаем документы',
        status: 'pending',
        decisionDueAt: null,
        decisionComment: null,
        decidedByUserId: null,
        decidedByName: null,
        decidedAt: null,
        createdCommentId: 501,
        decisionCommentId: null,
        createdAt: todayAt(12),
        updatedAt: todayAt(12),
      }],
    });
    apiMock.getTaskJournalItem.mockRejectedValueOnce(new Error('HTTP 404 Not Found at /api/tasks/208'));

    await renderJournal([deletedTask], { mode: 'approvals' });

    await screen.findByTestId('deadline-change-decision-prompt');
    await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull());
    expect(toastMock.info).toHaveBeenCalledWith(
      expect.stringContaining('Задача уже удалена'),
      'Согласования',
    );
    expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it('opens the deadline change decision from a journal row without entering the task', async () => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };
    const task = createTask({
      id: 207,
      title: 'Быстро рассмотреть перенос',
      authorUserId: 8,
      assigneeUserId: 7,
      activeDeadlineChangeRequests: [{
        id: 903,
        taskJournalItemId: 207,
        requestedByUserId: 7,
        requestedByName: 'Исполнитель',
        reviewerUserId: 8,
        reviewerName: 'Постановщик',
        currentDueAt: todayAt(18),
        requestedDueAt: todayAt(20),
        reason: 'Ожидаем документы',
        status: 'pending',
        decisionDueAt: null,
        decisionComment: null,
        decidedByUserId: null,
        decidedByName: null,
        decidedAt: null,
        createdCommentId: 501,
        decisionCommentId: null,
        createdAt: todayAt(12),
        updatedAt: todayAt(12),
      }],
    });

    await renderJournal([task], { waitForTitle: task.title });

    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(
      expect.objectContaining({ includeDeadlineChangeRequests: true }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Рассмотреть запрос переноса срока' }));

    const prompt = await screen.findByTestId('deadline-change-decision-prompt');
    expect(within(prompt).getByText('Ожидаем документы')).toBeTruthy();
    expect(within(prompt).getByRole('button', { name: 'Согласовать перенос' })).toBeTruthy();
    expect(within(prompt).getByRole('button', { name: 'Отказать' })).toBeTruthy();
  });

  it('lets the reviewer snooze a deadline change decision in the approvals journal', async () => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };
    const deadlineRequestTask = createTask({
      id: 206,
      title: 'Согласовать перенос срока документов',
      status: 'new',
      authorUserId: 8,
      activeDeadlineChangeRequests: [
        {
          id: 902,
          taskJournalItemId: 206,
          requestedByUserId: 7,
          requestedByName: 'Исполнитель',
          reviewerUserId: 8,
          reviewerName: 'Постановщик',
          currentDueAt: todayAt(18),
          requestedDueAt: todayAt(20),
          reason: 'Документы будут готовы завтра',
          status: 'pending',
          decisionDueAt: null,
          decisionComment: null,
          decidedByUserId: null,
          decidedByName: null,
          decidedAt: null,
          createdCommentId: 501,
          decisionCommentId: null,
          createdAt: todayAt(12),
          updatedAt: todayAt(12),
        },
      ],
    });

    await renderJournal([deadlineRequestTask], { mode: 'approvals' });

    const prompt = await screen.findByTestId('deadline-change-decision-prompt');
    fireEvent.click(within(prompt).getByText('Отложить'));
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
    try {
      fireEvent.click(within(prompt).getByRole('button', { name: '30 мин' }));
      expect(toastMock.error).toHaveBeenCalledWith('Не удалось отложить: хранилище браузера недоступно.', 'Журнал задач');
      expect(screen.getByTestId('deadline-change-decision-prompt')).toBeTruthy();
    } finally { write.mockRestore(); }
    fireEvent.click(within(prompt).getByText('Отложить'));
    fireEvent.click(within(prompt).getByRole('button', { name: '30 мин' }));

    await waitFor(() => expect(screen.queryByTestId('deadline-change-decision-prompt')).toBeNull());
    expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    const snoozes = JSON.parse(window.localStorage.getItem(getForcedTaskSnoozeStorageKey(8)!) || '{}') as Record<string, number>;
    expect(snoozes[getForcedTaskDeadlineChangeSnoozeKey(206, 902)]).toBeGreaterThan(Date.now());
  });

  it('shows approval action buttons only for the current approver in queue', async () => {
    await renderJournal([
      createTask({
        status: 'onApproval',
        assigneeUserId: 10, assigneeName: 'Исполнитель',
        participants: [
          { userId: 9, role: 'approver', displayName: 'Первый согласующий', sortOrder: 0, approvalStatus: 'pending' },
          { userId: 7, role: 'approver', displayName: 'Администратор', sortOrder: 1, approvalStatus: 'pending' },
        ],
      }),
    ]);

    await openFirstTaskForEdit();

    expect(screen.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'На доработку' })).toBeNull();
  });

  it.each([
    ['legacy', false, 'completionButton'], ['modern', false, 'separateButton'],
    ['legacy', true, 'separateButton'], ['modern', true, 'completionButton'],
  ] as const)('blocks self-approval from the journal and %s card in a manual queue (admin %s, %s)', async (taskCardWindowMode, admin, approvalQuickActionMode) => {
    authState.isAdmin = admin;
    const task = createTask({
      status: 'onApproval', authorUserId: 8, assigneeUserId: admin ? 7 : 9,
      participants: [
        { id: 76, userId: 7, role: 'assignee', displayName: 'Исполнитель' },
        { id: 77, userId: 7, role: 'approver', displayName: 'Исполнитель', approvalStatus: 'pending' },
      ],
    });
    await renderJournal([task], {
      mode: 'approvals', settings: { taskCardWindowMode, approvalQuickActionMode, completionApprovalMode: 'off' },
    });
    expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
    expect(screen.getByRole('button', { name: 'Действие по согласованию' })).toHaveProperty('disabled', true);
    if (approvalQuickActionMode === 'separateButton') {
      expect(screen.getByRole('button', { name: 'Рассмотреть согласование' })).toHaveProperty('disabled', true);
    }
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.queryByTestId('task-open-approval-decision')).toBeNull();
    expect(card.queryByRole('button', { name: 'Согласовать' })).toBeNull();
    expect(card.queryByRole('button', { name: 'На доработку' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it('opens the work approval window from a journal row without entering the task', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    const task = createTask({
      assigneeUserId: 9, assigneeName: 'Исполнитель',
      status: 'onApproval',
      result: 'Работа сдана исполнителем.',
      participants: [
        { id: 78, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
      ],
    });

    await renderJournal([task], { settings: { approvalQuickActionMode: 'separateButton' } });

    fireEvent.click(screen.getByRole('button', { name: 'Рассмотреть согласование' }));
    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    expect(within(prompt).getByText('Работа сдана исполнителем.')).toBeTruthy();
    expect(within(prompt).getByRole('button', { name: 'Согласовать и завершить' })).toBeTruthy();
    expect(within(prompt).getByRole('button', { name: 'Вернуть на доработку' })).toBeTruthy();
  });

  it('shows a forced approval decision prompt for the current approver in approvals mode', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;

    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        result: 'Исполнитель подготовил документы и приложил результат.',
        participants: [
          { id: 76, userId: 6, role: 'approver', displayName: 'Первый согласующий', sortOrder: 0, approvalStatus: 'approved' },
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 1, approvalStatus: 'pending' },
          { id: 78, userId: 8, role: 'approver', displayName: 'Следующий согласующий', sortOrder: 2, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    expect(within(prompt).getByRole('heading', { name: 'У вас задача на согласовании' })).toBeTruthy();
    expect(within(prompt).getByText('Исполнитель подготовил документы и приложил результат.')).toBeTruthy();

    fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать' }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'approved',
      'Исполнитель подготовил документы и приложил результат.',
      77,
      undefined,
      undefined,
      todayAt(9),
    ));
  });

  it('keeps the approvals journal accessible when the same task was snoozed in the global prompt', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    window.localStorage.setItem(getForcedTaskSnoozeStorageKey(7)!, JSON.stringify({
      [getForcedTaskApprovalSnoozeKey(101)]: Date.now() + 10 * 60_000,
    }));

    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
    expect(screen.getByTestId('task-view-controls')).toBeTruthy();
  });

  describe.each(['legacy', 'modern'] as const)('employee-scoped snoozes: %s', (mode) => {
    const approvalTask = (userId: number) => createTask({
      assigneeUserId: 9, assigneeName: 'Исполнитель',
      status: 'onApproval', authorUserId: 8, result: 'Результат ожидает согласования',
      participants: [{ id: 77, userId, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' }],
    });

    it.each(['read', 'write'] as const)('keeps the decision open when browser storage cannot %s the snooze', async (failure) => {
      authState.isAdmin = false;
      await renderJournal([approvalTask(7)], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      const prompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.click(within(prompt).getByText('Отложить'));
      const storage = failure === 'read'
        ? vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage unavailable'); })
        : vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
      try {
        fireEvent.click(within(prompt).getByRole('button', { name: '10 мин' }));
        expect(toastMock.error).toHaveBeenCalledWith('Не удалось отложить: хранилище браузера недоступно.', 'Журнал задач');
        expect(screen.getByTestId('task-approval-decision-prompt')).toBeTruthy();
      } finally { storage.mockRestore(); }
      fireEvent.click(within(prompt).getByText('Отложить'));
      fireEvent.click(within(prompt).getByRole('button', { name: '10 мин' }));
      await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
    });

    it('isolates employee reloads and preserves the journal and an explicitly opened task draft', async () => {
      authState.isAdmin = false;
      const first = await renderJournal([approvalTask(7)], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      const firstPrompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.click(within(firstPrompt).getByText('Отложить'));
      fireEvent.click(within(firstPrompt).getByRole('button', { name: '10 мин' }));
      await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
      const firstStored = window.localStorage.getItem(getForcedTaskSnoozeStorageKey(7)!);
      first.unmount();

      const legacy = JSON.stringify({ [getForcedTaskApprovalSnoozeKey(101)]: Date.now() + 86_400_000 });
      window.localStorage.setItem(FORCED_TASK_SNOOZE_STORAGE_KEY, legacy);
      authState.user = { id: 8, fullName: 'Следующий согласующий', email: 'next@example.local' };
      const second = await renderJournal([approvalTask(8)], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      const secondPrompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.click(within(secondPrompt).getByText('Отложить'));
      fireEvent.click(within(secondPrompt).getByRole('button', { name: '30 мин' }));
      await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
      expect(window.localStorage.getItem(getForcedTaskSnoozeStorageKey(7)!)).toBe(firstStored);
      expect(window.localStorage.getItem(FORCED_TASK_SNOOZE_STORAGE_KEY)).toBe(legacy);
      expect(JSON.parse(window.localStorage.getItem(getForcedTaskSnoozeStorageKey(8)!) || '{}')[getForcedTaskApprovalSnoozeKey(101)])
        .toBeGreaterThan(Date.now());
      second.unmount();

      await renderJournal([approvalTask(8)], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
      expect(screen.getByTestId('task-view-controls')).toBeTruthy();
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(within(card).getAllByRole('button', { name: 'Редактировать задачу' })[0]);
      const title = within(await screen.findByTestId(`task-${mode}-card-window`)).getByTestId('task-title-input') as HTMLInputElement;
      await waitFor(() => expect(title.disabled).toBe(false));
      fireEvent.change(title, { target: { value: 'Мой несохранённый заголовок' } });
      act(() => {
        snoozeForcedTaskActions(7, [getForcedTaskApprovalSnoozeKey(101)], 60);
        window.dispatchEvent(new StorageEvent('storage', { key: getForcedTaskSnoozeStorageKey(7) }));
      });
      expect((within(screen.getByTestId(`task-${mode}-card-window`)).getByTestId('task-title-input') as HTMLInputElement).value)
        .toBe('Мой несохранённый заголовок');
      expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    });

    it('keeps an explicit approval review draft open after scoped storage and change events', async () => {
      authState.isAdmin = false;
      snoozeForcedTaskActions(7, [getForcedTaskApprovalSnoozeKey(101)], 10);
      await renderJournal([approvalTask(7)], { mode: 'approvals', settings: { taskCardWindowMode: mode } });
      expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
      fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
      const card = await screen.findByTestId(`task-${mode}-card-window`);
      fireEvent.click(within(card).getByTestId('task-open-approval-decision'));
      const prompt = await screen.findByTestId('task-approval-decision-prompt');
      fireEvent.change(within(prompt).getByLabelText('Комментарий для возврата на доработку'), { target: { value: 'Не потерять решение' } });
      act(() => {
        snoozeForcedTaskActions(7, [getForcedTaskApprovalSnoozeKey(101)], 30);
        snoozeForcedTaskActions(8, [getForcedTaskApprovalSnoozeKey(101)], 60);
        window.dispatchEvent(new StorageEvent('storage', { key: getForcedTaskSnoozeStorageKey(7) }));
        window.dispatchEvent(new StorageEvent('storage', { key: getForcedTaskSnoozeStorageKey(8) }));
      });
      expect((within(screen.getByTestId('task-approval-decision-prompt')).getByLabelText('Комментарий для возврата на доработку') as HTMLTextAreaElement).value)
        .toBe('Не потерять решение');
      expect(screen.getByTestId('task-view-controls')).toBeTruthy();
      expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    });
  });

  it('lets the approver snooze the journal decision prompt without resolving the task', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;

    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    fireEvent.click(within(prompt).getByText('Отложить'));
    fireEvent.click(within(prompt).getByRole('button', { name: '10 мин' }));

    await waitFor(() => expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull());
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    const snoozes = JSON.parse(window.localStorage.getItem(getForcedTaskSnoozeStorageKey(7)!) || '{}') as Record<string, number>;
    expect(snoozes[getForcedTaskApprovalSnoozeKey(101)]).toBeGreaterThan(Date.now());
  });

  it('does not show the forced approval decision prompt to admin when admin is not the current approver', async () => {
    authState.isAdmin = true;
    authState.user = { id: 99, fullName: 'Admin viewer', email: 'admin-viewer@example.com' };
    permissionsState.taskCanEdit = false;

    await renderJournal([
      createTask({
        title: 'Task for another approver',
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        result: 'Work result is ready.',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Current approver', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    expect(screen.queryByTestId('task-approval-decision-prompt')).toBeNull();
  });

  it('requires a revision comment in the forced approval decision prompt', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;

    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        result: 'Результат на проверку.',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    fireEvent.click(within(prompt).getByRole('button', { name: 'Вернуть на доработку' }));

    expect(within(prompt).getByText('Напишите, что нужно исправить перед повторным согласованием.')).toBeTruthy();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();

    fireEvent.change(within(prompt).getByLabelText('Комментарий для возврата на доработку'), {
      target: { value: 'Нужно приложить акт и уточнить дату.' },
    });
    fireEvent.change(within(prompt).getByLabelText('Срок доработки'), {
      target: { value: '2099-01-10T10:30' },
    });
    fireEvent.click(within(prompt).getByRole('button', { name: 'Вернуть на доработку' }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'revisionRequested',
      'Нужно приложить акт и уточнить дату.',
      77,
      undefined,
      expect.any(String),
      todayAt(9),
    ));
  });

  it('lets the final approver complete the task from the forced approval decision prompt', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;

    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        result: 'Все работы выполнены.',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { mode: 'approvals' });

    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    fireEvent.click(within(prompt).getByRole('button', { name: 'Согласовать и завершить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'approved',
      'Все работы выполнены.',
      77,
      'complete',
      undefined,
      todayAt(9),
    ));
  });

  it.each(['legacy', 'modern'] as const)('opens the shared approval window from the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        result: 'Итог работы передан на проверку.',
        participants: [
          { id: 79, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, approvalQuickActionMode: 'separateButton' } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const buttonName = taskCardWindowMode === 'modern' ? 'Открыть окно согласования' : 'Открыть окно решения';
    fireEvent.click(within(card).getByRole('button', { name: buttonName }));

    const prompt = await screen.findByTestId('task-approval-decision-prompt');
    expect(within(prompt).getByText('Итог работы передан на проверку.')).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('keeps save available while an editable task awaits approval in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = true;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        authorUserId: 7,
        result: 'Готово к согласованию.',
        participants: [
          { id: 79, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, approvalQuickActionMode: 'completionButton', restrictExecutorEditing: false } });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const description = within(card).getByTestId('task-description-field');
    fireEvent.change(description, { target: { value: 'Исправленное описание перед решением.' } });

    expect(within(card).getByRole('button', { name: 'Сохранить' })).toBeTruthy();
    expect(within(card).getAllByRole('button', { name: 'Открыть окно согласования' }).length).toBeGreaterThan(0);
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem.mock.calls[0][1]).toEqual(expect.objectContaining({
      description: 'Исправленное описание перед решением.',
      status: 'onApproval',
    }));
  });

  it('opens approval from the green action in completion-button mode', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { approvalQuickActionMode: 'completionButton' } });

    expect(screen.queryByRole('button', { name: 'Рассмотреть согласование' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Действие по согласованию' }));

    expect(await screen.findByTestId('task-approval-decision-prompt')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it('disables completion and shows a separate approval action in separate-button mode', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { approvalQuickActionMode: 'separateButton' } });

    const completion = screen.getByRole('button', { name: 'Действие по согласованию' });
    expect((completion as HTMLButtonElement).disabled).toBe(true);
    const approval = screen.getByRole('button', { name: 'Рассмотреть согласование' });
    fireEvent.click(approval);

    expect(await screen.findByTestId('task-approval-decision-prompt')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('routes the completion action to approval in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, approvalQuickActionMode: 'completionButton' } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getAllByRole('button', { name: 'Открыть окно согласования' })[0]);

    expect(screen.getByText('Завершить согласование')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('disables completion in the %s task card when a separate approval action is configured', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, approvalQuickActionMode: 'separateButton' } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const completionButtons = within(card).getAllByRole('button', { name: 'Задача находится на согласовании' });
    expect(completionButtons.length).toBeGreaterThan(0);
    completionButtons.forEach((button) => expect((button as HTMLButtonElement).disabled).toBe(true));
  });

  it('lets the current final approver choose whether to complete the task from view mode', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Согласовать' }));
    expect(screen.getByText('Завершить согласование')).toBeTruthy();
    expect(screen.getByText(
      'Исполнитель получит уведомление о согласовании, а задача будет закрыта и перейдет в статус «Готово».',
    )).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Согласовать и завершить задачу/ }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'approved',
      '',
      77,
      'complete',
      undefined,
      todayAt(9),
    ));
  });

  it('lets the current final approver approve and return the task to the assignee', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Согласовать' }));
    fireEvent.click(screen.getByRole('button', { name: /Согласовать и отправить исполнителю/ }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'approved',
      '',
      77,
      'returnToAssignee',
      undefined,
      todayAt(9),
    ));
  });

  it('requires a review before returning an approval task to revision', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'На доработку' }));
    expect(screen.getByText('Рецензия на доработку')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Отправить на доработку с поправками' }));
    expect(screen.getByText('Напишите рецензию: что именно нужно исправить перед повторным согласованием.')).toBeTruthy();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Комментарий для исполнителя'), {
      target: { value: 'Исправить дату и приложить документ.' },
    });
    fireEvent.change(screen.getByTestId('task-revision-due-at-input'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить на доработку с поправками' }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'revisionRequested',
      'Исправить дату и приложить документ.',
      77,
      undefined,
      undefined,
      todayAt(9),
    ));
  });

  it('passes a revision due date when the approver fills it in', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Согласующий', email: 'approver@example.com' };
    permissionsState.taskCanEdit = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9, assigneeName: 'Исполнитель',
        status: 'onApproval',
        participants: [
          { id: 77, userId: 7, role: 'approver', displayName: 'Согласующий', sortOrder: 0, approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'На доработку' }));
    fireEvent.change(screen.getByLabelText('Комментарий для исполнителя'), {
      target: { value: 'Исправить дату.' },
    });
    fireEvent.change(screen.getByTestId('task-revision-due-at-input'), {
      target: { value: '2099-01-10T10:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить на доработку с поправками' }));

    await waitFor(() => expect(apiMock.updateTaskJournalApproval).toHaveBeenCalledWith(
      101,
      'revisionRequested',
      'Исправить дату.',
      77,
      undefined,
      expect.any(String),
      todayAt(9),
    ));
  });

  it('shows agreed tasks as approved for the executor after approval', async () => {
    await renderJournal([
      createTask({
        status: 'approved',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'approved' },
        ],
      }),
    ]);

    expect(screen.getByText('Согласовано: Согласующий')).toBeTruthy();
    expect(screen.getByDisplayValue('Согласовано')).toBeTruthy();
  });
});
