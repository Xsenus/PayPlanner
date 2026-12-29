import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { notifyTaskJournalSettingsChanged, TASK_JOURNAL_REALTIME_EVENT } from '../../services/realtimeNotifications';
import {
  apiMock, authState, casesState, createTask, dialogMock, renderJournal, setupTaskJournalTests,
} from './TaskJournal.test-support';

const clientLabel = 'Клиент для выбранных задач';
const caseLabel = 'Дело для выбранных задач';
const authorLabel = 'Массово изменить постановщика';
const executorLabel = 'Массово назначить исполнителя';
const dueLabel = 'Массово изменить срок';
const panel = () => within(screen.getByTestId('task-bulk-actions'));
const apply = () => panel().getByRole('button', { name: 'Применить' }) as HTMLButtonElement;
const change = (label: string, value: string) => fireEvent.change(panel().getByLabelText(label), { target: { value } });

async function chooseClient(name: RegExp) {
  fireEvent.focus(panel().getByRole('combobox', { name: clientLabel }));
  const options = await screen.findByRole('listbox', { name: clientLabel });
  fireEvent.click(within(options).getByRole('option', { name }));
}

async function selectTasks(...tasks: ReturnType<typeof createTask>[]) {
  await renderJournal(tasks);
  for (const task of tasks) {
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
  }
}

describe('TaskJournal bulk links', () => {
  setupTaskJournalTests();

  it('refreshes only deadline settings on a settings signal and preserves the bulk draft', async () => {
    await selectTasks(createTask({ assigneeUserId: 8 }));
    change(executorLabel, '7');
    change(dueLabel, '2027-02-15T14:25');
    const reads = apiMock.getTaskJournalItems.mock.calls.length;
    act(() => { window.dispatchEvent(new CustomEvent(TASK_JOURNAL_REALTIME_EVENT)); });
    await waitFor(() => expect(apiMock.getTaskJournalItems.mock.calls.length).toBeGreaterThan(reads));
    expect(apiMock.getTaskJournalSettings).toHaveBeenCalledOnce();
    expect(panel().queryByRole('button', { name: 'Оставить прежние сроки' })).toBeNull();

    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: true,
    });
    act(() => {
      notifyTaskJournalSettingsChanged();
      notifyTaskJournalSettingsChanged();
    });
    await panel().findByRole('button', { name: 'Оставить прежние сроки' });
    expect(apiMock.getTaskJournalSettings).toHaveBeenCalledTimes(2);
    expect(apiMock.getTaskJournalAssignees).toHaveBeenCalledOnce();
    expect(panel().getByLabelText(executorLabel)).toHaveProperty('value', '7');
    expect(panel().getByLabelText(dueLabel)).toHaveProperty('value', '2027-02-15T14:25');
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('updates the personal restriction in the mounted %s card without resetting edits', async mode => {
    await renderJournal([createTask()], { withRoute: true, settings: {
      taskCardWindowMode: mode, restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: false,
    } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const cardId = `task-${mode}-card-window`;
    fireEvent.click(within(await screen.findByTestId(cardId)).getAllByRole('button', { name: 'Редактировать задачу' })[0]);
    const card = await screen.findByTestId(cardId);
    const dueAt = within(card).getByTestId('task-due-at-input');
    expect(dueAt).toHaveProperty('disabled', false);
    fireEvent.change(within(card).getByTestId('task-title-input'), { target: { value: 'Мой черновик' } });
    const original = (dueAt as HTMLInputElement).value;
    fireEvent.change(dueAt, { target: { value: '2027-02-15T15:25' } });
    for (const restricted of [true, false]) {
      apiMock.getTaskJournalSettings.mockResolvedValueOnce({
        restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: restricted,
        taskCardWindowMode: mode === 'legacy' ? 'modern' : 'legacy',
      });
      act(() => { notifyTaskJournalSettingsChanged(); });
      await waitFor(() => expect(dueAt).toHaveProperty('disabled', restricted));
      if (restricted) {
        expect(dueAt).toHaveProperty('value', '2027-02-15T15:25');
        fireEvent.click(within(card).getByRole('button', { name: 'Вернуть исходный срок' }));
        expect(dueAt).toHaveProperty('value', original);
        expect(within(card).queryByRole('button', { name: 'Вернуть исходный срок' })).toBeNull();
      }
      expect(screen.getByTestId(cardId)).toBe(card);
      expect(within(card).getByTestId('task-title-input')).toHaveProperty('value', 'Мой черновик');
    }
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('waits for the personal deadline rule before offering the bulk date and keeps the chosen executor', async () => {
    let release!: () => void;
    const settingsDelay = new Promise<void>(resolve => { release = resolve; });
    const task = createTask({ assigneeUserId: 8 });
    try {
      await renderJournal([task], { settingsDelay, settings: {
        restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: true,
      } });
      fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
      expect(panel().getByText(/Загружаем правила переноса срока/)).toBeTruthy();
      expect(panel().getByLabelText(dueLabel)).toHaveProperty('disabled', true);
      fireEvent.click(panel().getByRole('button', { name: /Выбрать: Массово изменить срок/ }));
      expect(screen.queryByRole('dialog', { name: 'Выбор даты' })).toBeNull();
      change(executorLabel, '7');
      await act(async () => release());
      await waitFor(() => expect(panel().getByLabelText(dueLabel)).toHaveProperty('disabled', false));
      expect(panel().getByLabelText(executorLabel)).toHaveProperty('value', '7');
      change(dueLabel, '2027-02-15T14:25');
      expect(panel().getByRole('button', { name: 'Оставить прежние сроки' })).toBeTruthy();
      expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it('allows changing only the executor when deadline settings fail', async () => {
    apiMock.getTaskJournalSettings.mockRejectedValueOnce(new Error('Synthetic settings failure'));
    await selectTasks(createTask({ assigneeUserId: 8 }));
    expect(await panel().findByText(/Не удалось загрузить правила переноса срока/)).toBeTruthy();
    expect(panel().getByLabelText(dueLabel)).toHaveProperty('disabled', true);
    change(executorLabel, '7');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith({
      ids: [101], assigneeUserId: 7,
    }));
  });

  it('retries failed deadline settings without losing the selection or applying another employee’s restriction', async () => {
    apiMock.getTaskJournalSettings.mockRejectedValueOnce(new Error('Synthetic settings failure'));
    const task = createTask({ assigneeUserId: 8 });
    await renderJournal([task], { settings: {
      restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: false,
    } });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    change(executorLabel, '7');
    fireEvent.click(await panel().findByRole('button', { name: 'Повторить загрузку' }));
    await waitFor(() => expect(panel().getByLabelText(dueLabel)).toHaveProperty('disabled', false));
    expect(apiMock.getTaskJournalSettings).toHaveBeenCalledTimes(2);
    expect(panel().getByLabelText(executorLabel)).toHaveProperty('value', '7');
    change(dueLabel, '2027-02-15T14:25');
    expect(panel().queryByRole('button', { name: 'Оставить прежние сроки' })).toBeNull();
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith({
      ids: [101], assigneeUserId: 7, dueAt: expect.stringContaining('2027-02-15'),
      expectedDueAtById: { [task.id]: task.dueAt },
    }));
  });

  it.each([1, 2])('applies author, executor and deadline together for %i selected tasks', async count => {
    const tasks = [createTask(), createTask({ id: 102, title: 'Ещё задача', updatedAt: null })].slice(0, count);
    await renderJournal(tasks, { assignees: [
      { id: 9, name: 'Исполнитель отдела', email: 'worker@example.test' },
      { id: 10, name: 'Начальник отдела', email: 'author@example.test' },
    ] });
    for (const task of tasks) fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    if (count === 1) change(executorLabel, '9');
    change(authorLabel, '10');
    change(dueLabel, '2027-02-15T14:25');
    if (count === 2) change(executorLabel, '9');
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apply().disabled).toBe(false));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1));
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: expect.arrayContaining(tasks.map(task => task.id)), authorUserId: 10, assigneeUserId: 9,
      dueAt: expect.stringContaining('2027-02-15'),
      expectedDueAtById: Object.fromEntries(tasks.map(task => [task.id, task.dueAt])),
      expectedUpdatedAtById: Object.fromEntries(tasks.map(task => [task.id, task.updatedAt])),
    });
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/Начальник отдела.*Исполнитель отдела.*14:25/s),
    }));
  });

  it('warns when a role change prevents a direct move and lets the user exclude only the deadline', async () => {
    const task = createTask({ assigneeUserId: 7, authorUserId: 8 });
    await renderJournal([task], { settings: { restrictExecutorDeadlineChanges: true, canDirectlyMoveOtherAuthorDeadline: true } });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    change(dueLabel, '2027-02-15T14:25');
    expect(panel().queryByRole('button', { name: 'Оставить прежние сроки' })).toBeNull();
    change(authorLabel, '7');
    change(executorLabel, '7');
    fireEvent.click(panel().getByRole('button', { name: 'Оставить прежние сроки' }));
    expect(panel().getByLabelText<HTMLInputElement>(dueLabel).value).toBe('');
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: [task.id], authorUserId: 7, assigneeUserId: 7, expectedUpdatedAtById: { [task.id]: task.updatedAt },
    }));
  });

  it('takes the edited calendar date and time when the panel is applied directly', async () => {
    await selectTasks(createTask());
    change(authorLabel, '7');
    change(executorLabel, '7');
    fireEvent.click(panel().getByRole('button', { name: /Выбрать: Массово изменить срок/ }));
    const calendar = within(screen.getByRole('dialog', { name: 'Выбор даты' }));
    fireEvent.click(calendar.getByRole('button', { name: 'Сегодня' }));
    fireEvent.change(calendar.getByLabelText('Часы'), { target: { value: '16' } });
    fireEvent.change(calendar.getByLabelText('Минуты'), { target: { value: '38' } });
    fireEvent.mouseDown(apply());
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1));
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      authorUserId: 7, assigneeUserId: 7, dueAt: expect.any(String),
    }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('16:38'),
    }));
  });

  it('discards every pending field when the selection is cleared', async () => {
    const task = createTask();
    await selectTasks(task);
    change(authorLabel, '7');
    change(executorLabel, '7');
    change(dueLabel, '2027-02-15T14:25');
    change('Массово изменить приоритет', 'urgent');
    fireEvent.click(panel().getByRole('button', { name: 'Снять выбор' }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    for (const label of [authorLabel, executorLabel, dueLabel, 'Массово изменить приоритет']) {
      expect(panel().getByLabelText<HTMLInputElement>(label).value).toBe('');
    }
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('combines the author, company and open case with exact task versions and priority', async () => {
    const task = createTask();
    await selectTasks(task, createTask({ id: 102, title: 'Вторая задача', updatedAt: null }));
    change(authorLabel, '7');
    change('Массово изменить приоритет', 'urgent');
    await chooseClient(/Ромашка/);
    expect(apply().disabled).toBe(true);
    change(caseLabel, '200');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: expect.arrayContaining([101, 102]), authorUserId: 7, priority: 'urgent',
      legalEntityId: 20, clientCaseId: 200, expectedUpdatedAtById: { 101: task.updatedAt, 102: null },
    }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/Ромашка.*КОРПОРАТИВНЫЙ СПОР/s),
    }));
  });

  it('requires an explicit client-only choice and respects cancellation before unlinking', async () => {
    await selectTasks(createTask({ clientBillingClassification: 'internal' }));
    await chooseClient(/Иванов Иван/);
    expect(apply().disabled).toBe(true);
    change(caseLabel, 'none');
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/без дела/i),
    })));
    await waitFor(() => expect(apply().disabled).toBe(false));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10, clientCaseId: null,
    })));
  });

  it('never sends a client when an administrator changes only the author', async () => {
    const task = createTask();
    await selectTasks(task);
    change(authorLabel, '7');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: [101], authorUserId: 7, expectedUpdatedAtById: { 101: task.updatedAt },
    }));
  });

  it('discards a pending change when the set of selected tasks changes', async () => {
    const first = createTask();
    const second = createTask({ id: 102, title: 'Другая задача' });
    await selectTasks(first, second);
    change(authorLabel, '7');
    await chooseClient(/Иванов Иван/);
    change(caseLabel, 'none');
    let accept!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { accept = resolve; }));
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('checkbox', { name: `Выбрать задачу ${second.title}` }));
    await act(async () => accept(true));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    expect((panel().getByLabelText(authorLabel) as HTMLSelectElement).value).toBe('');
    expect((panel().getByRole('combobox', { name: clientLabel }) as HTMLInputElement).value).toBe('');
  });

  it('cannot submit unconfirmed search text, then restores the previous client with Escape', async () => {
    await selectTasks(createTask());
    await chooseClient(/Ромашка/);
    change(caseLabel, '200');
    const input = panel().getByRole('combobox', { name: clientLabel }) as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Иванов' } });
    expect(apply().disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toContain('Ромашка');
    expect(apply().disabled).toBe(false);
  });

  it('does not offer an author override to a regular employee', async () => {
    authState.isAdmin = false;
    await selectTasks(createTask({ authorUserId: 7 }));
    expect(panel().queryByLabelText(authorLabel)).toBeNull();
  });

  it.each(['ready', 'loading', 'error'])('offers the first client without a case and still requires billing (cases: %s)', async state => {
    casesState.loading = state === 'loading';
    if (state === 'error') casesState.error = new Error('Не удалось получить список дел');
    const task = createTask({ clientId: null, clientCaseId: null, clientName: undefined, clientBillingClassification: 'internal' });
    await selectTasks(task);
    await chooseClient(/Иванов Иван/);
    expect(panel().getByLabelText<HTMLSelectElement>(caseLabel).value).toBe('none');
    if (state === 'error') {
      fireEvent.click(panel().getByRole('button', { name: 'Не удалось загрузить дела. Повторить' }));
      expect(casesState.refresh).toHaveBeenCalledTimes(1);
    }
    expect(panel().getByLabelText<HTMLSelectElement>('Учёт при первой привязке').disabled).toBe(false);
    expect(panel().getByText(/Для платной задачи выберите дело/)).toBeTruthy();
    expect(panel().queryByText(/Прежние связи с делами будут сняты/)).toBeNull();
    expect(apply().disabled).toBe(true);
    expect(panel().queryByRole('option', { name: 'Платные' })).toBeNull();
    change('Учёт при первой привязке', 'internal');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({
      ids: [101], clientId: 10, clientCaseId: null, clientBillingClassification: 'internal',
      expectedUpdatedAtById: { 101: task.updatedAt },
    }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringMatching(/Иванов.*без дела.*внутренними/s),
    }));
    expect(dialogMock.confirm).not.toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('связи с делами будут сняты'),
    }));
  });

  it.each([1, 2])('clears the visible client-only choice without submitting (%i selected)', async count => {
    const tasks = Array.from({ length: count }, (_, index) => createTask({
      id: 101 + index, title: `Поручение ${index + 1}`, clientId: null, clientCaseId: null, clientName: undefined,
    }));
    await selectTasks(...tasks);
    await chooseClient(/Иванов Иван/);
    expect(panel().getByRole<HTMLInputElement>('combobox', { name: clientLabel }).value).toContain('Иванов Иван');
    expect(panel().getByLabelText<HTMLSelectElement>(caseLabel).selectedOptions[0].textContent).toBe('Только клиент, без дела');
    change('Учёт при первой привязке', 'internal');
    fireEvent.click(panel().getByRole('button', { name: 'Снять выбор' }));
    expect(screen.queryByTestId('task-bulk-actions')).toBeNull();
    for (const task of tasks) {
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: `Выбрать задачу ${task.title}` }).checked).toBe(false);
    }
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('requires a new decision after changing the client or switching between case and client only', async () => {
    await selectTasks(createTask({ clientId: null, clientCaseId: null, clientBillingClassification: 'internal' }));
    await chooseClient(/Иванов Иван/);
    change('Учёт при первой привязке', 'internal');
    expect(apply().disabled).toBe(false);
    change(caseLabel, '100');
    expect(apply().disabled).toBe(true);
    change('Учёт при первой привязке', 'billable');
    expect(apply().disabled).toBe(false);
    await chooseClient(/Ромашка/);
    expect(apply().disabled).toBe(true);
    expect(panel().getByLabelText<HTMLSelectElement>(caseLabel).value).toBe('none');
    expect(panel().getByLabelText<HTMLSelectElement>('Учёт при первой привязке').value).toBe('');
    change(caseLabel, '200');
    change('Учёт при первой привязке', 'billable');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      legalEntityId: 20, clientCaseId: 200, clientBillingClassification: 'billable',
    })));
  });

  it('requires an explicit case choice for mixed selections before detaching an existing case', async () => {
    await selectTasks(
      createTask({ clientId: null, clientCaseId: null, clientBillingClassification: 'internal' }),
      createTask({ id: 102, title: 'С делом', clientBillingClassification: 'internal' }),
    );
    await chooseClient(/Ромашка/);
    expect(panel().getByLabelText<HTMLSelectElement>(caseLabel).value).toBe('');
    expect(apply().disabled).toBe(true);
    change(caseLabel, 'none');
    expect(panel().getByText(/Прежние связи с делами будут сняты/)).toBeTruthy();
    expect(apply().disabled).toBe(true);
    change('Учёт при первой привязке', 'internal');
    fireEvent.click(apply());
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('Прежние связи с делами будут сняты'),
    })));
  });

  it('requires a separate explicit billing decision for a first attachment', async () => {
    await selectTasks(createTask({ clientId: null, clientCaseId: null, clientName: undefined }));
    await chooseClient(/Иванов Иван/);
    change(caseLabel, 'none');
    expect(apply().disabled).toBe(true);
    change('Учёт при первой привязке', 'internal');
    fireEvent.click(apply());
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10, clientCaseId: null, clientBillingClassification: 'internal',
    })));
  });

  it('hides stale and closed cases, blocks removing the case for a billable task', async () => {
    casesState.staleCases = [...casesState.cases, { ...casesState.cases[0], id: 201, title: 'Закрытое дело', status: 'Closed' }];
    await selectTasks(createTask({ clientBillingClassification: 'billable' }));
    await chooseClient(/Иванов Иван/);
    expect(panel().queryByText('Закрытое дело')).toBeNull();
    expect(panel().queryByText('КОРПОРАТИВНЫЙ СПОР')).toBeNull();
    expect(panel().getByText('БАНКРОТСТВО')).toBeTruthy();
    change(caseLabel, '100');
    expect(apply().disabled).toBe(false);
    await chooseClient(/Ромашка/);
    expect(apply().disabled).toBe(true);
    expect(panel().queryByText('БАНКРОТСТВО')).toBeNull();
    expect(panel().queryByText(/Только клиент, без дела/)).toBeNull();
  });
});
