import { setupTaskJournalTests, apiMock, toastMock, authState, offlineCalendarMock, openFirstTaskForEdit, permissionsState, todayAt, toDatetimeLocalInputValue, createTask, renderJournal } from './TaskJournal.test-support';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useLegalEntities } from '../../hooks/useLegalEntities';
import { useClients } from '../../hooks/useClients';
import { formatDateTimeInTimeZone } from '../../utils/timeZoneDate';

describe('TaskJournal', () => {
  setupTaskJournalTests();

  it.each(['calendar', 'timeline'] as const)('opens the list with saved %s when the role can view tasks only', async viewMode => {
    authState.isAdmin = false;
    permissionsState.calendarCanView = false;
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ viewMode, periodMode: 'all' }));

    await renderJournal([createTask({ title: 'Задача из списка' })]);

    expect(screen.getByText('Задача из списка')).toBeTruthy();
    expect(screen.getByTestId('task-view-list').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('task-view-calendar')).toBeNull();
    expect(screen.queryByTestId('task-view-timeline')).toBeNull();
    expect(apiMock.getTaskJournalItems.mock.calls.every(([params]) => !params?.calendarView)).toBe(true);
    expect(offlineCalendarMock.restoreOfflineCalendarAccess).not.toHaveBeenCalled();
  });

  it('discards a pending calendar read after calendar access is removed', async () => {
    authState.isAdmin = false;
    const calendarTask = createTask({ title: 'Задача из календаря' });
    const listTask = createTask({ id: 523, title: 'Задача из журнала' });
    await renderJournal([calendarTask], { initialView: 'calendar', withRoute: true, withRoleRerender: true });

    const calendarResponse = { items: [calendarTask], page: 1, pageSize: 200, total: 1 };
    let finishCalendarRead!: (response: typeof calendarResponse) => void;
    const pendingCalendarRead = new Promise<typeof calendarResponse>(resolve => {
      finishCalendarRead = resolve;
    });
    apiMock.getTaskJournalItems.mockClear();
    apiMock.getTaskJournalItems.mockImplementation(params => params?.calendarView
      ? pendingCalendarRead
      : Promise.resolve({ items: [listTask], page: 1, pageSize: 50, total: 1 }));
    fireEvent.click(screen.getByTestId('task-view-timeline'));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ calendarView: true }), expect.anything(),
    ));

    permissionsState.calendarCanView = false;
    fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
    expect(await screen.findByText(listTask.title)).toBeTruthy();
    await act(async () => finishCalendarRead(calendarResponse));
    expect(screen.queryByText(calendarTask.title)).toBeNull();
    expect(screen.getByText(listTask.title)).toBeTruthy();
  });
  it.each(['legacy', 'modern'] as const)('client caller: %s task card client lookup follows the current role', async taskCardWindowMode => {
    await renderJournal([createTask()], { withRoute: true, withRoleRerender: true, settings: { taskCardWindowMode } });
    fireEvent.click(screen.getByTitle('Просмотр')); await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const first = vi.mocked(useClients).mock.lastCall?.[0]; expect(first?.enabled).toBe(true); expect(first?.ownerScope).toBeTruthy();
    authState.user = { ...authState.user, role: { id: 43 } }; fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
    expect(vi.mocked(useClients).mock.lastCall?.[0]?.ownerScope).not.toBe(first?.ownerScope);
  });
  it.each(['legacy', 'modern'] as const)('directory caller: %s task card uses the current role lookup scope', async taskCardWindowMode => {
    await renderJournal([createTask()], { withRoute: true, withRoleRerender: true, settings: { taskCardWindowMode } });
    fireEvent.click(screen.getByTitle('Просмотр')); await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const first = vi.mocked(useLegalEntities).mock.lastCall?.[0]; expect(first?.enabled).toBe(true);
    authState.user = { ...authState.user, role: { id: 42 } }; fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
    expect(vi.mocked(useLegalEntities).mock.lastCall?.[0]?.ownerScope).not.toBe(first?.ownerScope);
  });


  it.each(['legacy', 'modern'] as const)('separately allows editing another user task in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanDelete = false;
    permissionsState.taskCanEditOthers = true;
    permissionsState.taskCanCompleteOthers = false;
    permissionsState.taskCanDeleteOthers = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9,
        assigneeName: 'Другой исполнитель',
        authorUserId: 8,
        authorName: 'Другой постановщик',
        participants: [],
        status: 'inProgress',
      }),
    ], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).getAllByRole('button', { name: 'Редактировать задачу' }).length).toBeGreaterThan(0);
    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    fireEvent.click(within(card).getAllByRole('button', { name: 'Редактировать задачу' })[0]);
    const status = await screen.findByTestId('task-editor-status-select');
    expect(within(status).queryByText('Готово')).toBeNull();
    expect(within(status).queryByText('На согласовании')).toBeNull();
    expect(within(status).getByText('В работе')).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('preserves assignee approval and comments after edit rights are removed from the open %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { ...authState.user, role: { id: 42 } };
    const task = createTask({ status: 'inProgress', assigneeUserId: 7, authorUserId: 8 });
    await renderJournal([task], {
      withRoute: true, withRoleRerender: true,
      settings: { taskCardWindowMode, restrictExecutorEditing: false },
    });

    await openFirstTaskForEdit();
    const cardId = `task-${taskCardWindowMode}-card-window`;
    const editCard = await screen.findByTestId(cardId);
    expect(within(editCard).getByRole('button', { name: 'Сохранить' })).toBeTruthy();

    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    authState.user = { ...authState.user, role: { id: 43 } };
    fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));

    await screen.findByRole('heading', { name: 'Просмотр задачи' });
    const card = await screen.findByTestId(cardId);
    expect(within(card).queryByRole('button', { name: 'Сохранить' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    const instructions = within(card).getByTestId('task-executor-workflow-hint');
    expect(within(instructions).getByRole('button', { name: 'Написать комментарий' })).toBeTruthy();
    expect(within(instructions).getByRole('button', { name: 'Работа выполнена — отправить на согласование' })).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('does not offer direct completion to a task author with view-only rights in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    await renderJournal([createTask({ status: 'inProgress', authorUserId: 7, assigneeUserId: 9 })], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
  });

  it.each(['legacy', 'modern'] as const)('separately allows completing another user task in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanDelete = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = true;
    permissionsState.taskCanDeleteOthers = false;
    await renderJournal([
      createTask({
        assigneeUserId: 9,
        assigneeName: 'Другой исполнитель',
        authorUserId: 8,
        authorName: 'Другой постановщик',
        participants: [],
        status: 'inProgress',
      }),
    ], { settings: { taskCardWindowMode } });

    expect(screen.queryByTitle('Принять в работу')).toBeNull();
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
    expect(within(card).getAllByRole('button', { name: 'Завершить' }).length).toBeGreaterThan(0);
  });

  it.each(['legacy', 'modern'] as const)('separately allows deleting another user task in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanDelete = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    permissionsState.taskCanDeleteOthers = true;
    await renderJournal([
      createTask({
        assigneeUserId: 9,
        assigneeName: 'Другой исполнитель',
        authorUserId: 8,
        authorName: 'Другой постановщик',
        participants: [],
        status: 'inProgress',
      }),
    ], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    const actionMenuButton = within(card).queryByRole('button', { name: 'Еще' });
    if (actionMenuButton) {
      fireEvent.click(actionMenuButton);
    }
    expect(within(card).getByRole('button', { name: 'Удалить задачу' })).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('allows executor to request deadline change from the %s task card without moving task directly', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        status: 'inProgress',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, completionApprovalRequiredUserIds: [7] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).getByTestId('task-due-at-input')).toHaveProperty('disabled', true);
    expect(within(card).getAllByRole('button', { name: /^Отправить на согласование$/u }).length).toBeGreaterThan(0);
    fireEvent.click(within(card).getByRole('button', { name: /^Запросить перенос срока$/u }));

    const reasonDialog = await screen.findByTestId('deadline-request-reason-dialog');
    const send = within(reasonDialog).getByRole('button', { name: 'Отправить запрос' });
    expect(send).toHaveProperty('disabled', true);
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    fireEvent.change(within(reasonDialog).getByLabelText('Новый срок для запроса переноса'), { target: { value: '2026-05-15T10:30' } });
    expect(send).toHaveProperty('disabled', true);
    fireEvent.change(within(reasonDialog).getByLabelText('Причина запроса'), { target: { value: 'Нужны документы от клиента' } });
    fireEvent.click(send);

    await waitFor(() => expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledWith(101, {
      requestedDueAt: expect.any(String),
      reason: 'Нужны документы от клиента',
    }));
    const requestPayload = apiMock.createTaskJournalDeadlineChangeRequest.mock.calls.at(-1)?.[1];
    expect(toDatetimeLocalInputValue(new Date(requestPayload.requestedDueAt))).toBe('2026-05-15T10:30');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('shows deadline change request to an executor with edit access in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({ assigneeUserId: 7, authorUserId: 8, authorName: 'Постановщик' }),
    ], { settings: { taskCardWindowMode, restrictExecutorEditing: false } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).getAllByRole('button', { name: 'Редактировать задачу' }).length).toBeGreaterThan(0);
    expect(within(card).getByRole('button', { name: /^Запросить перенос срока$/u })).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('does not offer deadline change request to the task author in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Постановщик', email: 'author@example.com' };
    await renderJournal([
      createTask({ assigneeUserId: 7, authorUserId: 7, authorName: 'Постановщик' }),
    ], { settings: { taskCardWindowMode, restrictExecutorEditing: false } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: /^Запросить перенос срока$/u })).toBeNull();
  });

  it.each(['legacy', 'modern'] as const)('retries the deadline list after an initial read error in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    authState.user = { id: 7, fullName: 'Администратор', email: 'deadline-admin@example.test' };
    const task = createTask({ assigneeUserId: 7, authorUserId: 7 });
    await renderJournal([task], {
      settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true },
    });
    apiMock.getTaskJournalDeadlineChangeRequests.mockRejectedValueOnce(new Error('Ошибка чтения'));
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(card.getAllByRole('button', { name: 'Редактировать задачу' })[0]);
    expect(await card.findByText(/Не удалось проверить, есть ли запрос/i)).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([]);
    fireEvent.click(card.getByRole('button', { name: 'Обновить запросы переноса' }));
    await waitFor(() => expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toHaveProperty('disabled', false));
    expect(card.queryByRole('button', { name: 'Обновить запросы переноса' })).toBeNull();
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('retries the deadline list without submitting a second request in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    authState.user = { id: 7, fullName: 'Администратор', email: 'deadline-admin@example.test' };
    const task = createTask({ assigneeUserId: 7, authorUserId: 7 });
    await renderJournal([task], {
      settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(card.getAllByRole('button', { name: 'Редактировать задачу' })[0]);
    await waitFor(() => expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toHaveProperty('disabled', false));
    fireEvent.click(card.getByRole('button', { name: 'Запросить перенос срока' }));
    const dialog = within(await screen.findByTestId('deadline-request-reason-dialog'));
    fireEvent.change(dialog.getByLabelText('Новый срок для запроса переноса'), { target: { value: '2026-05-15T10:30' } });
    fireEvent.change(dialog.getByLabelText('Причина запроса'), { target: { value: 'Жду данные' } });
    apiMock.getTaskJournalDeadlineChangeRequests.mockRejectedValueOnce(new Error('Список временно недоступен'));
    fireEvent.click(dialog.getByRole('button', { name: 'Отправить запрос' }));
    await waitFor(() => expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledOnce());
    expect(await card.findByText(/Запрос отправлен.*повторно/i)).toBeTruthy();
    expect(screen.queryByTestId('deadline-request-reason-dialog')).toBeNull();
    expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{
      id: 902, createdCommentId: 502, taskJournalItemId: task.id, requestedByUserId: 7, requestedByName: 'Исполнитель',
      reviewerUserId: 8, reviewerName: 'Постановщик', currentDueAt: todayAt(18), requestedDueAt: todayAt(20),
      reason: 'Жду данные', status: 'pending', decisionDueAt: null, decisionComment: null, createdAt: todayAt(12),
    }]);
    fireEvent.click(card.getByRole('button', { name: 'Обновить запросы переноса' }));
    expect(await card.findByText('Ожидает решения')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Обновить запросы переноса' })).toBeNull();
    expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledOnce();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('only lets an administrator assigned to their own task request a deadline in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    authState.user = { id: 7, fullName: 'Администратор', email: 'deadline-admin@example.test' };
    const task = createTask({ assigneeUserId: 7, authorUserId: 7 });
    await renderJournal([task], {
      settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true },
    });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getAllByRole('button', { name: 'Редактировать задачу' })[0]);

    expect(within(card).getByTestId('task-due-at-input')).toHaveProperty('disabled', true);
    expect(within(card).getByText('Исполнитель меняет срок через запрос переноса.')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: /^Запросить перенос срока$/u }));
    const dialog = await screen.findByTestId('deadline-request-reason-dialog');
    fireEvent.change(within(dialog).getByLabelText('Новый срок для запроса переноса'), { target: { value: '2026-05-15T10:30' } });
    fireEvent.change(within(dialog).getByLabelText('Причина запроса'), { target: { value: 'Жду исходные данные' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отправить запрос' }));

    await waitFor(() => expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledWith(task.id, {
      requestedDueAt: expect.any(String), reason: 'Жду исходные данные',
    }));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 7, true], ['legacy', 8, false], ['modern', 7, true], ['modern', 8, false],
  ] as const)('applies the configured administrator deadline exception in the %s card for author %s', async (taskCardWindowMode, authorUserId, canMove) => {
    authState.isAdmin = true;
    await renderJournal([createTask({ assigneeUserId: 7, authorUserId })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, canDirectlyMoveSelfAssignedDeadline: true },
    });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(card.getAllByRole('button', { name: 'Редактировать задачу' })[0]);

    expect(card.getByTestId('task-due-at-input')).toHaveProperty('disabled', !canMove);
    expect(Boolean(card.queryByText('Исполнитель меняет срок через запрос переноса.'))).toBe(!canMove);
  });

  it.each(['legacy', 'modern'] as const)('saves an assigned admin’s other-author deadline directly with its original value in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    const task = createTask({ authorUserId: 8, assigneeUserId: 7 });
    await renderJournal([task], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, canDirectlyMoveOtherAuthorDeadline: true },
    });
    await openFirstTaskForEdit();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    const input = card.getByTestId('task-due-at-input');
    expect(input).toHaveProperty('disabled', false);
    expect(card.queryByText('Исполнитель меняет срок через запрос переноса.')).toBeNull();
    const changed = todayAt(16);
    fireEvent.change(input, { target: { value: toDatetimeLocalInputValue(new Date(changed)) } });
    fireEvent.click(card.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(task.id, expect.objectContaining({
      expectedDueAt: task.dueAt, dueAt: changed, authorUserId: 8, assigneeUserId: 7,
    })));
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 'done'], ['legacy', 'cancelled'], ['modern', 'done'], ['modern', 'cancelled'],
  ] as const)('does not let an assigned admin move a %s %s deadline, including when reopening', async (taskCardWindowMode, status) => {
    authState.isAdmin = true;
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ quickFilter: 'all', periodMode: 'all', statusFilter: 'all' }));
    await renderJournal([createTask({ assigneeUserId: 7, authorUserId: 8, status, result: 'Готово' })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, canDirectlyMoveOtherAuthorDeadline: true },
    });
    await openFirstTaskForEdit();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByTestId('task-due-at-input')).toHaveProperty('disabled', true);
    expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
    fireEvent.change(card.getByTestId('task-editor-status-select'), { target: { value: 'inProgress' } });
    expect(card.getByTestId('task-due-at-input')).toHaveProperty('disabled', true);
    expect(card.getByText(/Срок можно изменить только у активной задачи/u)).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([['legacy', 'done'], ['modern', 'cancelled']] as const)('keeps an unsaved %s deadline separate from a %s transition', async (taskCardWindowMode, status) => {
    authState.isAdmin = true;
    await renderJournal([createTask({ authorUserId: 8, assigneeUserId: 7, status: 'inProgress', dueAt: todayAt(18) })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, canDirectlyMoveOtherAuthorDeadline: true },
    });
    await openFirstTaskForEdit();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    const input = card.getByTestId('task-due-at-input');
    const changed = toDatetimeLocalInputValue(new Date(todayAt(16)));
    fireEvent.change(input, { target: { value: changed } });
    fireEvent.change(card.getByTestId('task-editor-status-select'), { target: { value: status } });
    expect(input).toHaveProperty('disabled', true);
    fireEvent.click(card.getByRole('button', { name: 'Сохранить' }));
    expect(toastMock.error).toHaveBeenCalledWith('Сначала сохраните новый срок активной задачи, затем измените статус.', 'Журнал задач');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    fireEvent.change(card.getByTestId('task-editor-status-select'), { target: { value: 'inProgress' } });
    expect(input).toHaveProperty('disabled', false);
    expect(input).toHaveProperty('value', changed);
  });

  it.each([
    ['legacy', true, 7], ['modern', true, null], ['legacy', false, 8], ['modern', false, 8],
  ] as const)('rejects a mismatched other-author exception in %s, admin %s, author %s', async (taskCardWindowMode, admin, authorUserId) => {
    authState.isAdmin = admin;
    await renderJournal([createTask({ authorUserId, assigneeUserId: 7 })], {
      settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true,
        canDirectlyMoveOtherAuthorDeadline: true },
    });
    await openFirstTaskForEdit();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByTestId('task-due-at-input')).toHaveProperty('disabled', true);
    expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toBeTruthy();
  });

  it.each([
    ['legacy', 'inProgress', false, 7],
    ['modern', 'inProgress', true, 9],
    ['legacy', 'done', true, 7],
    ['modern', 'cancelled', true, 7],
  ] as const)('does not show a transfer action in the %s card for status %s, requests %s and assignee %s', async (taskCardWindowMode, status, allowExecutorDeadlineChangeRequests, assigneeUserId) => {
    authState.isAdmin = false;
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ quickFilter: 'all', periodMode: 'all', statusFilter: 'all' }));
    await renderJournal([createTask({ assigneeUserId, status })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, allowExecutorDeadlineChangeRequests },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: /^Запросить перенос срока$/u })).toBeNull();
    if (!allowExecutorDeadlineChangeRequests) {
      expect(within(card).getByText('Прямой перенос исполнителем запрещён. Запросы переноса отключены в настройках.')).toBeTruthy();
    }
  });

  it.each(['legacy', 'modern'] as const)('keeps the superseded request in %s history without blocking a fresh one', async taskCardWindowMode => {
    authState.isAdmin = false;
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{
      id: 909, taskJournalItemId: 101, requestedByUserId: 7, requestedByName: 'Исполнитель', reviewerUserId: 8,
      reviewerName: 'Постановщик', currentDueAt: todayAt(18), requestedDueAt: todayAt(20), reason: 'Ожидаю документы',
      status: 'superseded', requiresIndependentReviewer: true, createdAt: todayAt(12), updatedAt: todayAt(13),
    }]);
    await renderJournal([createTask({ authorUserId: 8, assigneeUserId: 7, dueAt: todayAt(18) })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, allowExecutorDeadlineChangeRequests: true },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const section = within(await screen.findByTestId('task-deadline-change-requests'));
    expect(section.getByText('Заменено')).toBeTruthy();
    expect(section.getByText('Срок изменён напрямую, без решения по запросу')).toBeTruthy();
    expect(section.queryByText('Решение зафиксировано')).toBeNull();
    expect(section.queryByRole('button', { name: /Рассмотреть запрос/u })).toBeNull();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(card.getByRole('button', { name: 'Запросить перенос срока' }));
    expect(await screen.findByLabelText('Новый срок для запроса переноса')).toBeTruthy();
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('retires an already applied request without changing the deadline in %s', async taskCardWindowMode => {
    authState.isAdmin = true;
    const pending = {
      id: 909, taskJournalItemId: 101, requestedByUserId: 8, requestedByName: 'Автор', reviewerUserId: null,
      reviewerName: '', currentDueAt: todayAt(18), requestedDueAt: todayAt(20), actualDueAt: todayAt(20),
      reason: 'Ожидаю документы', status: 'pending', requiresIndependentReviewer: true,
      canSupersedeAppliedRequest: true, createdAt: todayAt(12),
    };
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([pending]);
    apiMock.supersedeAppliedDeadlineRequest.mockResolvedValue({ ...pending, status: 'superseded', canSupersedeAppliedRequest: false });
    await renderJournal([createTask({ authorUserId: 8, assigneeUserId: 7, dueAt: todayAt(20) })], {
      settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true, allowExecutorDeadlineChangeRequests: true },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const section = within(await screen.findByTestId('task-deadline-change-requests'));
    fireEvent.click(await section.findByRole('button', { name: 'Снять запрос без изменения срока' }));
    expect(await section.findByText('Заменено')).toBeTruthy();
    expect(apiMock.supersedeAppliedDeadlineRequest).toHaveBeenCalledWith(101, 909);
    expect(apiMock.approveTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
    expect(apiMock.rejectTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  describe.each(['legacy', 'modern'] as const)('TSK-02 deadline requests in the %s task card', (taskCardWindowMode) => {
    const zone = 'Asia/Kamchatka';
    const pending = {
      id: 904, taskJournalItemId: 101, createdCommentId: 502, status: 'pending',
      requestedByUserId: 7, requestedByName: 'Исполнитель', reviewerUserId: 8, reviewerName: 'Постановщик',
      currentDueAt: '2026-06-03T09:00:00.000Z', requestedDueAt: '2026-06-04T20:30:00.000Z',
      createdAt: '2026-06-02T06:00:00.000Z', reason: 'Нужно получить ответ суда',
      requiresIndependentReviewer: true,
    };

    async function openCard(dueAt = pending.currentDueAt) {
      authState.isAdmin = false;
      authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
      apiMock.getUserSetting.mockImplementation(async (key: string) =>
        key === 'profile.timeZoneId' ? { key, value: zone } : null);
      await renderJournal([createTask({ status: 'inProgress', assigneeName: 'Исполнитель', dueAt })], {
        settings: { taskCardWindowMode, restrictExecutorDeadlineChanges: true },
      });
      fireEvent.click(screen.getByTitle('Просмотр'));
      return within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    }

    it('distinguishes requested, approved and later task deadlines and shows when the decision was made', async () => {
      const approved = {
        ...pending, status: 'approved', decisionDueAt: '2026-06-05T21:45:00.000Z',
        decidedAt: '2026-06-02T16:05:00.000Z', decidedByName: 'Постановщик',
      };
      const rejectedAt = '2026-06-02T15:10:00.000Z';
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([
        approved,
        { ...pending, id: 903, createdCommentId: 501, status: 'rejected', decidedAt: rejectedAt, decisionComment: 'Срок оставлен без изменений' },
        { ...pending, id: 902, createdCommentId: 500, status: 'approved', decisionDueAt: null, decidedAt: null },
        { ...pending, id: 901, createdCommentId: 499, status: 'superseded', decidedAt: rejectedAt },
      ]);
      const card = await openCard('2026-06-08T08:00:00.000Z');
      const section = await card.findByTestId('task-deadline-change-requests');
      const [accepted, rejected, incomplete, superseded] = await within(section).findAllByRole('article');
      const checkDate = (row: HTMLElement, label: string, value: string) => {
        expect.soft(within(row).queryByText(label)?.parentElement?.textContent ?? '', label)
          .toContain(formatDateTimeInTimeZone(value, zone));
      };
      checkDate(accepted, 'Срок на момент запроса', pending.currentDueAt);
      checkDate(accepted, 'Запрошенный срок', pending.requestedDueAt);
      checkDate(accepted, 'Согласованный срок', approved.decisionDueAt);
      checkDate(accepted, 'Решение принято', approved.decidedAt);
      checkDate(rejected, 'Решение принято', rejectedAt);
      for (const row of [rejected, incomplete, superseded]) {
        expect(within(row).queryByText('Согласованный срок')).toBeNull();
      }
      for (const row of [incomplete, superseded]) {
        expect(within(row).queryByText('Решение принято')).toBeNull();
      }
    });

    async function submitRequest(reopen = false) {
      // The POST returns the system comment. Only the following GET supplies the request ID.
      apiMock.createTaskJournalDeadlineChangeRequest.mockResolvedValue({
        id: pending.createdCommentId, taskJournalItemId: 101, authorUserId: 7, authorName: 'Исполнитель',
        kind: 'system', text: 'Исполнитель запросил перенос срока задачи.', createdAt: pending.createdAt,
        metadataJson: JSON.stringify({
          type: 'deadlineChangeRequest', requiresIndependentReviewer: true,
          requestedDueAt: pending.requestedDueAt, reason: pending.reason,
        }),
      });
      let card = await openCard();
      if (reopen) {
        // An in-flight initial check blocks submission. Reopen the card to start
        // a fresh check while the earlier read is still outstanding.
        expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toHaveProperty('disabled', true);
        expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
        fireEvent.click(card.getByRole('button', { name: 'Закрыть' }));
        fireEvent.click(screen.getByTitle('Просмотр'));
        card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
      }
      await waitFor(() => expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toHaveProperty('disabled', false));
      fireEvent.click(card.getByRole('button', { name: 'Запросить перенос срока' }));
      const dialog = within(await screen.findByTestId('deadline-request-reason-dialog'));
      fireEvent.change(dialog.getByLabelText('Новый срок для запроса переноса'), { target: { value: '2026-06-05T08:30' } });
      fireEvent.change(dialog.getByLabelText('Причина запроса'), { target: { value: pending.reason } });
      fireEvent.click(dialog.getByRole('button', { name: 'Отправить запрос' }));
      await waitFor(() => expect(apiMock.getTaskJournalDeadlineChangeRequests).toHaveBeenCalledTimes(reopen ? 3 : 2));
      expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledExactlyOnceWith(101, {
        requestedDueAt: pending.requestedDueAt, reason: pending.reason,
      });
      expect(screen.queryByTestId('deadline-request-reason-dialog')).toBeNull();
      return card;
    }

    it('keeps the pending request when the initial empty list arrives after the confirmed request', async () => {
      let finishInitialRead!: () => void;
      const initialRead = new Promise<typeof pending[]>(resolve => { finishInitialRead = () => resolve([]); });
      apiMock.getTaskJournalDeadlineChangeRequests.mockReturnValueOnce(initialRead).mockResolvedValueOnce([]).mockResolvedValue([pending]);
      const card = await submitRequest(true);
      await act(async () => { finishInitialRead(); await initialRead; });

      expect.soft(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
      const section = within(card.getByTestId('task-deadline-change-requests'));
      expect(section.getByText('Ожидает решения')).toBeTruthy();
      expect(section.getByText('Ожидает решения: Постановщик')).toBeTruthy();
      expect(section.getByText(/Нужно получить ответ суда/)).toBeTruthy();
    });

    it('waits for the matching comment even if a refresh returns only an older decision', async () => {
      const older = { ...pending, id: 903, createdCommentId: 501, status: 'approved' };
      const decided = { ...pending, status: 'rejected', decisionComment: 'Срок остаётся прежним' };
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValueOnce([older])
        .mockResolvedValueOnce([older]).mockResolvedValue([decided, older]);
      const card = await submitRequest();
      expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
      const section = within(card.getByTestId('task-deadline-change-requests'));
      fireEvent.click(section.getByRole('button', { name: 'Обновить запросы переноса' }));
      expect(await section.findByText('Отклонено')).toBeTruthy();
      expect(section.queryByText('Ожидает решения')).toBeNull();
      expect(card.getByRole('button', { name: 'Запросить перенос срока' })).toBeTruthy();
      expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledTimes(1);
    });

    it('keeps confirmation after a failed refresh and retries only the list read', async () => {
      apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error('Сетевой сбой при чтении запросов')).mockResolvedValue([pending]);
      const card = await submitRequest();
      expect.soft(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
      const section = within(card.getByTestId('task-deadline-change-requests'));
      expect(section.getByText('Ожидает решения')).toBeTruthy();
      expect(section.queryByRole('button', { name: /Рассмотреть запрос/ })).toBeNull();
      fireEvent.click(section.getByRole('button', { name: 'Обновить запросы переноса' }));

      await waitFor(() => expect(apiMock.getTaskJournalDeadlineChangeRequests).toHaveBeenCalledTimes(3));
      expect(apiMock.getTaskJournalDeadlineChangeRequests).toHaveBeenLastCalledWith(101);
      const updated = within(card.getByTestId('task-deadline-change-requests'));
      expect(await updated.findByText('Ожидает решения: Постановщик')).toBeTruthy();
      expect(updated.queryByRole('button', { name: 'Обновить запросы переноса' })).toBeNull();
      expect(card.queryByRole('button', { name: 'Запросить перенос срока' })).toBeNull();
      expect(apiMock.createTaskJournalDeadlineChangeRequest).toHaveBeenCalledTimes(1);
    });
  });

  it('shows deadline change requests in the task card', async () => {
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([
      {
        id: 901,
        taskJournalItemId: 101,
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
    ]);

    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
      }),
    ]);

    fireEvent.click(screen.getByTitle('Просмотр'));

    const requestsSection = await screen.findByTestId('task-deadline-change-requests');
    expect(within(requestsSection).getByText('Запросы переноса срока')).toBeTruthy();
    expect(within(requestsSection).getByText('Ожидает решения')).toBeTruthy();
    expect(within(requestsSection).getByText('Исполнитель')).toBeTruthy();
    expect(within(requestsSection).getByText('Ожидает решения: Постановщик')).toBeTruthy();
    expect(within(requestsSection).getByText(/Нужно дождаться документы от клиента/)).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('opens the deadline decision window from the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 8, fullName: 'Постановщик', email: 'author@example.com' };
    apiMock.getTaskJournalDeadlineChangeRequests.mockResolvedValue([{
      id: 904,
      taskJournalItemId: 101,
      requestedByUserId: 7,
      requestedByName: 'Исполнитель',
      reviewerUserId: 8,
      reviewerName: 'Постановщик',
      currentDueAt: todayAt(18),
      requestedDueAt: todayAt(20),
      reason: 'Нужно получить ответ суда',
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
    }]);

    await renderJournal([createTask({ authorUserId: 8, authorName: 'Постановщик' })], {
      settings: { taskCardWindowMode },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const section = await screen.findByTestId('task-deadline-change-requests');
    fireEvent.click(within(section).getByRole('button', { name: 'Рассмотреть запрос: согласовать или отказать' }));

    const prompt = await screen.findByTestId('deadline-change-decision-prompt');
    expect(within(prompt).getByText('Нужно получить ответ суда')).toBeTruthy();
    const approvedDueAtInput = within(prompt).getByLabelText('Новый срок задачи') as HTMLInputElement;
    expect(approvedDueAtInput.value).toBe(toDatetimeLocalInputValue(new Date(todayAt(20))));
  });
});
