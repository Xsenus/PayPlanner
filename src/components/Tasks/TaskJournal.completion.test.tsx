import { setupTaskJournalTests, apiMock, toastMock, authState, permissionsState, todayAt, createTask, renderJournal, openFirstTaskForEdit } from './TaskJournal.test-support';
import { TaskJournal } from './TaskJournal';
import { hasOpenRouteEditor } from '../../appBrowserHistory';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type TaskJournalItem } from '../../utils/taskJournalStore';

describe('TaskJournal', () => {
  setupTaskJournalTests();

  const unavailable = {
    required: true, reviewerName: null, source: null, canCompleteWithoutApproval: true,
    message: 'Вы отправляете результат. Попросите исполнителя сдать работу или назначьте резервного согласующего.',
  };
  const delegated = () => createTask({
    authorUserId: 7, assigneeUserId: 8, assigneeName: 'Исполнитель', status: 'inProgress',
    completionApprovalRequired: true, result: '',
    participants: [{ userId: 8, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }],
  });

  const selfAssignedReadOnly = () => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    permissionsState.taskCanDelete = false;
    return createTask({
      authorUserId: 7, assigneeUserId: 7, status: 'inProgress', result: '',
      completionApprovalRequired: true, participants: [],
    });
  };

  it.each(['legacy', 'modern', 'list'] as const)('allows a read-only author to submit their own required result for review from %s', async (surface) => {
    const task = selfAssignedReadOnly();
    await renderJournal([task], { settings: {
      taskCardWindowMode: surface === 'list' ? 'legacy' : surface, completionApprovalMode: 'selected',
      executorCompletionAllowedUserIds: [], canCompleteWithoutApproval: false,
    } });
    if (surface !== 'list') fireEvent.click(screen.getByTitle('Просмотр'));
    const view = surface === 'list' ? screen : within(await screen.findByTestId(`task-${surface}-card-window`));
    expect(view.queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
    expect(view.queryByRole('button', { name: /^Завершить( задачу| без согласования)?$/ })).toBeNull();
    if (surface !== 'list') {
      expect(view.getByTestId('task-editor-status-select')).toHaveProperty('disabled', true);
      expect(view.getByTestId('task-title-input')).toHaveProperty('disabled', true);
    }
    fireEvent.click(view.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText('Руководитель отдела (руководитель)');
    expect(prompt.queryByText(/Этапы, добавленные вручную/)).toBeNull();
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Самостоятельная работа' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Самостоятельная работа'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
  });

  it('does not give a read-only author any completion permission when approval is off', async () => {
    await renderJournal([{ ...selfAssignedReadOnly(), completionApprovalRequired: false }], {
      settings: { completionApprovalMode: 'off', executorCompletionAllowedUserIds: [] },
    });
    expect(screen.queryByTitle('Отправить на согласование')).toBeNull();
    expect(screen.queryByTitle('Завершить')).toBeNull();
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId('task-legacy-card-window'));
    expect(card.queryByRole('button', { name: /Отправить на согласование|^Завершить/ })).toBeNull();
    expect(apiMock.getTaskCompletionRoute).not.toHaveBeenCalled();
  });

  it('lets an executor submit to the author from the list without granting direct completion', async () => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanCompleteOthers = false;
    await renderJournal([createTask({ status: 'inProgress', assigneeUserId: 7, authorUserId: 8, participants: [] })], {
      settings: { completionApprovalMode: 'off', executorCompletionAllowedUserIds: [] },
    });
    expect(screen.queryByTitle('Завершить')).toBeNull();
    fireEvent.click(screen.getByTitle('Отправить на согласование'));
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Сдаю результат' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Сдаю результат'));
    expect(apiMock.getTaskCompletionRoute).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('never offers an administrative exception to a regular user in %s', async (surface) => {
    authState.isAdmin = false;
    apiMock.getTaskCompletionRoute.mockResolvedValue(unavailable);
    await renderJournal([delegated()], { settings: {
      taskCardWindowMode: surface === 'list' ? 'legacy' : surface, completionApprovalMode: 'all', canCompleteWithoutApproval: true,
    } });
    if (surface !== 'list') fireEvent.click(screen.getByTitle('Просмотр'));
    const view = surface === 'list' ? screen : within(await screen.findByTestId(`task-${surface}-card-window`));
    fireEvent.click(view.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText(unavailable.message);
    expect(view.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(prompt.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', true);
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('uses the current executor flag when selected users and the task rule are omitted in %s', async (surface) => {
    await renderJournal([{ ...selfAssignedReadOnly(), completionApprovalRequired: null }], { settings: {
      taskCardWindowMode: surface === 'list' ? 'legacy' : surface, completionApprovalMode: 'selected',
      completionApprovalRequiredUserIds: [], completionApprovalRequiredForCurrentUser: true,
    } });
    if (surface !== 'list') fireEvent.click(screen.getByTitle('Просмотр'));
    const view = surface === 'list' ? screen : within(await screen.findByTestId(`task-${surface}-card-window`));
    expect(view.queryByRole('button', { name: 'Завершить' })).toBeNull();
    fireEvent.click(view.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    expect(await prompt.findByText('Руководитель отдела (руководитель)')).toBeTruthy();
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('rechecks the reviewer after a submission failure and preserves the result in %s', async (surface) => {
    apiMock.getTaskCompletionRoute
      .mockResolvedValueOnce({ ...unavailable, reviewerName: 'Иван Иванов', source: 'manager', message: null })
      .mockResolvedValueOnce(unavailable)
      .mockResolvedValueOnce({ ...unavailable, reviewerName: 'Мария Котова', source: 'backup', message: null });
    apiMock.updateTaskJournalStatus.mockRejectedValueOnce(new Error('HTTP 400 - Согласующий недоступен.'));
    await renderJournal([delegated()], { settings: {
      taskCardWindowMode: surface === 'list' ? 'legacy' : surface, completionApprovalMode: 'all', canCompleteWithoutApproval: true,
    } });
    if (surface !== 'list') fireEvent.click(screen.getByTitle('Просмотр'));
    const view = surface === 'list' ? screen : within(await screen.findByTestId(`task-${surface}-card-window`));
    fireEvent.click(view.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText('Иван Иванов (руководитель)');
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Готовый отчёт' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    await prompt.findByText(unavailable.message);
    expect(prompt.queryByText(/Иван Иванов/)).toBeNull();
    expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', true);
    expect(prompt.getByRole('button', { name: 'Завершить без согласования' })).toBeTruthy();
    fireEvent.click(prompt.getByRole('button', { name: 'Проверить маршрут согласования ещё раз' }));
    await prompt.findByText('Мария Котова (резервный согласующий)');
    expect(prompt.getByLabelText('Результат')).toHaveProperty('value', 'Готовый отчёт');
    expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', false);
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Готовый отчёт');
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
  });

  it('ends a stalled preview and ignores a response after timeout', async () => {
    let resolve!: (route: typeof unavailable) => void;
    apiMock.getTaskCompletionRoute.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await renderJournal([delegated()], { settings: { completionApprovalMode: 'all' } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(screen.getByTitle('Отправить на согласование'));
      const prompt = within(screen.getByRole('dialog', { name: 'Отправка на согласование' }));
      expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', true);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
      expect(apiMock.getTaskCompletionRoute.mock.calls[0][1].aborted).toBe(true);
      await act(async () => resolve(unavailable));
      expect(prompt.getByText(/Не удалось узнать согласующего/)).toBeTruthy();
      expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', false);
    } finally {
      vi.useRealTimers();
    }
  });

  const backupRoute = {
    required: true, reviewerUserId: 20, reviewerName: 'Иван Серов', source: 'backup',
    canCompleteWithoutApproval: false, message: null,
  };

  it.each([
    ['legacy', 'requiredFirst', 'restart'], ['modern', 'requiredFirst', 'restart'], ['list', 'requiredFirst', 'restart'],
    ['legacy', 'keepOrder', 'resume'], ['modern', 'keepOrder', 'resume'], ['list', 'keepOrder', 'resume'],
  ] as const)('explains the live recipient in %s with %s and %s after revision', async (surface, stageOrder, onRevision) => {
    const task = createTask({ ...delegated(), status: 'revision', participants: [
      { id: 77, userId: 20, role: 'approver', displayName: 'Иван Серов', sortOrder: 0, approvalStatus: 'approved' },
      { id: 78, userId: 21, role: 'approver', displayName: 'Юрист', sortOrder: 1, approvalStatus: 'revisionRequested' },
    ] });
    apiMock.getTaskCompletionRoute.mockResolvedValue(onRevision === 'restart' ? backupRoute
      : { ...backupRoute, reviewerUserId: 21, reviewerName: 'Юрист', source: 'manual' });
    await renderJournal([task], { settings: {
      completionApprovalMode: 'all', taskCardWindowMode: surface === 'list' ? 'legacy' : surface,
      completionApprovalStageOrder: stageOrder, completionApprovalOnRevision: onRevision,
    } });
    fireEvent.click(screen.getByTitle(surface === 'list' ? 'Отправить на согласование' : 'Просмотр'));
    const preview = await screen.findByTestId('task-completion-route');
    await within(preview).findByText(onRevision === 'restart' ? 'Иван Серов (резервный согласующий)' : 'Юрист (назначен вручную)');
    expect(preview.textContent).toContain('Завершить задачу напрямую нельзя.');
    expect(preview.textContent).toContain(stageOrder === 'requiredFirst' ? 'Обязательный этап стоит первым' : 'его место сохранится');
    expect(preview.textContent).toContain(onRevision === 'restart' ? 'все этапы согласования начнутся заново' : 'с первого непройденного этапа');
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledOnce();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  const openResultWithFile = async (surface: 'legacy' | 'modern' | 'list') => {
    await renderJournal([delegated()], {
      settings: { taskCardWindowMode: surface === 'list' ? 'legacy' : surface, completionApprovalMode: 'all' },
    });
    if (surface !== 'list') fireEvent.click(screen.getByTitle('Просмотр'));
    const view = surface === 'list' ? screen : within(await screen.findByTestId(`task-${surface}-card-window`));
    fireEvent.click(view.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText('Иван Серов (резервный согласующий)');
    const file = new File(['Текст'], 'Отчёт.txt');
    fireEvent.change(prompt.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Готовый отчёт' } });
    const send = prompt.getByRole('button', { name: 'Отправить на согласование' });
    return { prompt, file, send };
  };

  it.each(['legacy', 'modern', 'list'] as const)('rechecks an unavailable backup before uploading a result in %s', async (surface) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(backupRoute).mockResolvedValueOnce(unavailable);
    const { prompt, send } = await openResultWithFile(surface);
    fireEvent.click(send);
    await prompt.findByText(unavailable.message);
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(2);
    expect(prompt.queryByText(/Иван Серов/)).toBeNull();
    expect(prompt.getByRole('button', { name: 'Завершить без согласования' })).toBeTruthy();
    expect(prompt.getByLabelText('Результат')).toHaveProperty('value', 'Готовый отчёт');
    expect(prompt.getByTitle('Отчёт.txt')).toBeTruthy();
    expect(send).toHaveProperty('disabled', true);
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('requires confirmation if the reviewer ID changes under the same name in %s', async (surface) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(backupRoute).mockResolvedValue({ ...backupRoute, reviewerUserId: 21 });
    const { prompt, send, file } = await openResultWithFile(surface);
    fireEvent.click(send);
    fireEvent.click(send);
    await prompt.findByText(/Согласующий изменился/);
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(2);
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(prompt.getByLabelText('Результат')).toHaveProperty('value', 'Готовый отчёт');
    expect(prompt.getByTitle(file.name)).toBeTruthy();
    fireEvent.click(send);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Готовый отчёт'));
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(3);
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledExactlyOnceWith(101, file, undefined);
    expect(apiMock.getTaskCompletionRoute.mock.invocationCallOrder[2]).toBeLessThan(apiMock.uploadTaskJournalFile.mock.invocationCallOrder[0]);
    expect(apiMock.uploadTaskJournalFile.mock.invocationCallOrder[0]).toBeLessThan(apiMock.updateTaskJournalStatus.mock.invocationCallOrder[0]);
  });

  it('stops a file upload if the fresh reviewer lookup is denied', async () => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(backupRoute).mockRejectedValueOnce(new Error('HTTP 403'));
    const { prompt, send } = await openResultWithFile('list');
    fireEvent.click(send);
    await prompt.findByText(/Не удалось проверить согласующего перед загрузкой/);
    expect(prompt.queryByText(/Иван Серов/)).toBeNull();
    expect(prompt.getByTitle('Отчёт.txt')).toBeTruthy();
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('warns about published files and reuses them after a status failure in %s', async (surface) => {
    apiMock.getTaskCompletionRoute.mockResolvedValue(backupRoute);
    apiMock.updateTaskJournalStatus.mockRejectedValueOnce(new Error('HTTP 409 - Не удалось сохранить результат.'));
    const { prompt, send, file } = await openResultWithFile(surface);
    fireEvent.click(send);
    await prompt.findByText(/Вложения уже могли прикрепиться к задаче/);
    expect(apiMock.deleteTaskJournalFile).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(1);
    expect(prompt.getByTitle(file.name)).toBeTruthy();
    apiMock.getTaskJournalFiles.mockResolvedValue([{ id: 601, taskJournalItemId: 101 }]);
    await waitFor(() => expect(send).toHaveProperty('disabled', false));
    fireEvent.click(send);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(2));
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledExactlyOnceWith(101, file, undefined);
    expect(apiMock.deleteTaskJournalFile).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('previews the server reviewer only for the saved participants in the %s card', async (taskCardWindowMode) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({
      required: true, reviewerName: 'Мария Котова', source: 'backup', canCompleteWithoutApproval: false, message: null,
    });
    const task = delegated();
    task.participants?.push({ userId: 12, role: 'approver', displayName: 'Юрист', approvalStatus: 'pending' });
    await renderJournal([task], {
      settings: { taskCardWindowMode, completionApprovalMode: 'selected' },
      assignees: [{ id: 8, name: 'Исполнитель', email: 'worker@example.com' }, { id: 9, name: 'Другой', email: 'other@example.com' }],
    });
    expect(apiMock.getTaskCompletionRoute).not.toHaveBeenCalled();
    await openFirstTaskForEdit();
    const card = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    const preview = card.getByTestId('task-completion-route');
    expect(preview.textContent).toContain('Обязательный согласующий');
    expect(preview.textContent).toContain('Мария Котова (резервный согласующий)');
    expect(preview.textContent).toContain('Этапы, добавленные вручную, сохранятся.');
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledExactlyOnceWith(101, expect.anything());
    fireEvent.change(card.getByTestId('task-assignee-select'), { target: { value: '9' } });
    expect(preview.textContent).toContain('Сохраните изменения');
    expect(preview.textContent).not.toContain('Мария Котова');
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
    expect((apiMock.getTaskCompletionRoute.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    fireEvent.click(card.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    const file = new File(['Текст'], 'Правки.txt');
    fireEvent.change(prompt.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Сделано' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101,
      expect.objectContaining({ status: 'onApproval', result: 'Сделано', assigneeUserId: 9 })));
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledExactlyOnceWith(101, file, undefined);
  });

  it.each(['legacy', 'modern'] as const)('offers a reason before uploading and preserves the %s routed card result and files', async (taskCardWindowMode) => {
    const task = delegated();
    apiMock.getTaskJournalItem.mockResolvedValue(task);
    apiMock.getTaskCompletionRoute.mockResolvedValue(unavailable);
    await renderJournal([task], { withRoute: true, unmountOnTaskClose: true,
      settings: { taskCardWindowMode, completionApprovalMode: 'selected', canCompleteWithoutApproval: true } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(await card.findByText(unavailable.message)).toBeTruthy();
    fireEvent.click(card.getAllByRole('button', { name: 'Отправить на согласование' })[0]);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    expect(prompt.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', true);
    const file = new File(['Текст'], 'Отчёт.txt');
    fireEvent.change(prompt.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: ' Готово к сдаче ' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Завершить без согласования' }));
    const confirm = prompt.getByRole('button', { name: 'Подтвердить завершение без согласования' });
    fireEvent.click(confirm);
    expect(prompt.getByText('Укажите причину завершения без согласования.')).toBeTruthy();
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    fireEvent.change(prompt.getByLabelText('Причина завершения без согласования'), { target: { value: ' Лично проверил ' } });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByTestId('returned-to-case');
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledExactlyOnceWith(101, file, undefined);
    expect(apiMock.completeTaskWithoutApproval).toHaveBeenCalledExactlyOnceWith(101, 'Лично проверил', 'Готово к сдаче');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
  });

  it('checks a prefilled result from the list, cancels stale previews and blocks unauthorized uploads', async () => {
    let finish!: (route: typeof unavailable) => void;
    apiMock.getTaskCompletionRoute.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ ...unavailable, canCompleteWithoutApproval: false });
    await renderJournal([{ ...delegated(), result: 'Результат уже готов' }], {
      settings: { completionApprovalMode: 'all', canCompleteWithoutApproval: true, requireCompletionResult: false },
    });
    const send = screen.getByTitle('Отправить на согласование');
    fireEvent.click(send);
    const first = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    expect(first.getByRole('button', { name: 'Отправить на согласование' })).toHaveProperty('disabled', true);
    fireEvent.click(first.getByRole('button', { name: 'Отмена' }));
    expect((apiMock.getTaskCompletionRoute.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    fireEvent.click(send);
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText(unavailable.message);
    await act(async () => finish(unavailable));
    expect(prompt.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(prompt.getByLabelText('Результат')).toHaveProperty('value', 'Результат уже готов');
    fireEvent.change(prompt.getByTestId('task-completion-file-input'), { target: { files: [new File(['Текст'], 'Отчёт.txt')] } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
  });

  it('switches the list dialog to an authorized exception without resetting the result or files', async () => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(unavailable);
    await renderJournal([delegated()], { settings: { completionApprovalMode: 'all', canCompleteWithoutApproval: true } });
    fireEvent.click(screen.getByTitle('Отправить на согласование'));
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText(unavailable.message);
    const file = new File(['Текст'], 'Отчёт.txt');
    fireEvent.change(prompt.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Результат из списка' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Завершить без согласования' }));
    fireEvent.change(prompt.getByLabelText('Причина завершения без согласования'), { target: { value: 'Проверил сам' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Подтвердить завершение без согласования' }));
    await waitFor(() => expect(apiMock.completeTaskWithoutApproval).toHaveBeenCalledExactlyOnceWith(101, 'Проверил сам', 'Результат из списка'));
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledExactlyOnceWith(101, file, undefined);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
  });

  it('keeps sending available when the older API has no preview', async () => {
    apiMock.getTaskCompletionRoute.mockRejectedValueOnce(new Error('HTTP 404'));
    await renderJournal([delegated()], { settings: { completionApprovalMode: 'all' } });
    fireEvent.click(screen.getByTitle('Отправить на согласование'));
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    await prompt.findByText(/Система проверит маршрут при отправке/);
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Для проверки' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Отправить на согласование' }));
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Для проверки'));
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('does not block saving edits after a denied preview in the %s card', async (taskCardWindowMode) => {
    apiMock.getTaskCompletionRoute.mockRejectedValueOnce(new Error('HTTP 403'));
    await renderJournal([delegated()], { settings: { completionApprovalMode: 'all', taskCardWindowMode, canCompleteWithoutApproval: true } });
    await openFirstTaskForEdit();
    const card = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    await card.findByText(/Система проверит маршрут при отправке/);
    expect(card.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    fireEvent.change(card.getByTestId('task-title-input'), { target: { value: 'Изменённая задача' } });
    fireEvent.click(card.getAllByRole('button', { name: 'Сохранить' }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      title: 'Изменённая задача', status: 'inProgress',
    })));
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('checks the current step without offering resubmission or self-approval in the %s card', async (taskCardWindowMode) => {
    await renderJournal([createTask({ status: 'onApproval', assigneeUserId: 7,
      participants: [{ userId: 7, role: 'approver', displayName: 'Исполнитель', approvalStatus: 'pending' }],
    })], { settings: { completionApprovalMode: 'all', taskCardWindowMode, canCompleteWithoutApproval: true } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.queryByTestId('task-completion-route')).toBeNull();
    expect(card.getByTestId('task-current-approval-step').textContent).toContain('Исполнитель');
    expect(card.queryByTestId('task-open-approval-decision')).toBeNull();
    expect(card.queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledExactlyOnceWith(101, expect.anything());
  });

  it.each(['legacy', 'modern'] as const)('shows an empty active queue without an inert send action in the %s card', async (taskCardWindowMode) => {
    await renderJournal([createTask({ status: 'overdueApproval', participants: [] })], {
      settings: { completionApprovalMode: 'all', taskCardWindowMode },
    });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByTestId('task-current-approval-step').textContent).toContain('В очереди нет согласующего');
    expect(card.queryByRole('button', { name: 'Отправить на согласование' })).toBeNull();
    expect(card.queryByTestId('task-open-approval-decision')).toBeNull();
  });

  const blockedStep = {
    active: true, required: false, reviewerName: null, source: null, blockedParticipantId: 77,
    canReturnForCorrection: true, canCompleteWithoutApproval: false, message: 'У согласующего больше нет доступа к задачам.',
  };
  const stalledTask = () => createTask({
    status: 'onApproval', authorUserId: 7, assigneeUserId: 8, result: 'Работа сдана', updatedAt: '2026-12-01T00:00:00.1234567Z',
    participants: [{ id: 77, userId: 9, role: 'approver', displayName: 'Ранее назначенный', approvalStatus: 'pending' }],
  });

  it.each(['legacy', 'modern'] as const)('replaces a blocked reviewer once without sending the task back in %s', async taskCardWindowMode => {
    const task = stalledTask();
    const changed = { ...task, updatedAt: '2026-12-01T10:03:00.1234560Z',
      participants: task.participants!.map(step => ({ ...step, userId: 10, displayName: 'Новый сотрудник' })),
    };
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(blockedStep).mockResolvedValue({
      active: true, required: false, reviewerUserId: 10, reviewerName: 'Новый сотрудник',
      canReturnForCorrection: false, canCompleteWithoutApproval: false, source: 'manual', message: null,
    });
    apiMock.reassignTaskApproval.mockResolvedValueOnce(changed);
    await renderJournal([task], { settings: { taskCardWindowMode }, assignees: [
      { id: 10, name: 'Новый сотрудник', email: 'review@example.test' },
    ] });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(await card.findByRole('button', { name: 'Сменить согласующего' }));
    const select = card.getByLabelText('Новый согласующий');
    await within(select).findByText('Новый сотрудник');
    fireEvent.change(select, { target: { value: '10' } });
    fireEvent.change(card.getByLabelText('Причина смены согласующего'), { target: { value: '  Отпуск  ' } });
    const send = card.getByRole('button', { name: 'Подтвердить замену' });
    const draft = card.getByPlaceholderText(/Напишите комментарий|Введите комментарий/);
    fireEvent.change(draft, { target: { value: 'Черновик' } });
    expect(send).toHaveProperty('disabled', true);
    expect(card.getByText(/Перед заменой сохраните изменения/)).toBeTruthy();
    expect(apiMock.reassignTaskApproval).not.toHaveBeenCalled();
    fireEvent.change(draft, { target: { value: '' } });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByTestId('task-current-approval-step').textContent).toContain('Новый сотрудник'));
    expect(apiMock.reassignTaskApproval).toHaveBeenCalledExactlyOnceWith(task.id, {
      expectedParticipantId: 77, expectedReviewerId: 9, expectedUpdatedAt: task.updatedAt,
      newReviewerId: 10, reason: 'Отпуск',
    });
    expect(screen.getByTestId('task-result-field')).toHaveProperty('value', task.result);
    expect(screen.queryByText(/Задача возвращена в работу/)).toBeNull();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('lets an administrator replace an available reviewer with a reason in %s', async taskCardWindowMode => {
    const task = { ...stalledTask(), authorUserId: 9, assigneeUserId: 7 };
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({
      active: true, required: false, reviewerUserId: 9, reviewerName: 'Ранее назначенный',
      canReturnForCorrection: false, canCompleteWithoutApproval: false, source: 'manual', message: null,
    });
    apiMock.reassignTaskApproval.mockRejectedValueOnce(new Error('HTTP 409 - Этап изменился.'));
    await renderJournal([task], { settings: { taskCardWindowMode }, assignees: [
      { id: 7, name: 'Исполнитель', email: 'executor@example.test' },
      { id: 9, name: 'Постановщик', email: 'author@example.test' },
      { id: 10, name: 'Замена', email: 'review@example.test' },
    ] });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.click(await card.findByRole('button', { name: 'Сменить согласующего' }));
    const select = card.getByLabelText('Новый согласующий');
    expect(within(select).queryByText('Исполнитель')).toBeNull();
    expect(within(select).queryByText('Постановщик')).toBeNull();
    await within(select).findByText('Замена');
    fireEvent.change(select, { target: { value: '10' } });
    const reason = card.getByLabelText('Причина смены согласующего');
    const send = card.getByRole('button', { name: 'Подтвердить замену' });
    fireEvent.change(reason, { target: { value: '   ' } });
    expect(send).toHaveProperty('disabled', true);
    fireEvent.change(reason, { target: { value: 'Нет возможности согласовать' } });
    fireEvent.click(send);
    await waitFor(() => expect(apiMock.reassignTaskApproval).toHaveBeenCalledExactlyOnceWith(task.id, {
      expectedParticipantId: 77, expectedReviewerId: 9, expectedUpdatedAt: task.updatedAt,
      newReviewerId: 10, reason: 'Нет возможности согласовать',
    }));
    await card.findByText(/Этап изменился/);
    expect(reason).toHaveProperty('value', 'Нет возможности согласовать');
    expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('discards a manual route preview after editing its approvers in %s', async (taskCardWindowMode) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({
      ...unavailable, source: 'manual', reviewerName: 'Ранее назначенный', message: null,
    });
    await renderJournal([{ ...stalledTask(), status: 'inProgress' }], { settings: { taskCardWindowMode, completionApprovalMode: 'all' } });
    await openFirstTaskForEdit();
    const card = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    const preview = within(card.getByTestId('task-completion-route'));
    await preview.findByText('Согласующий по очереди');
    expect(preview.getByText('Ранее назначенный (назначен вручную)')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Удалить согласующего Ранее назначенный' }));
    expect(preview.queryByText(/Ранее назначенный/)).toBeNull();
    expect(preview.getByText(/Сохраните изменения/)).toBeTruthy();
    expect(apiMock.getTaskCompletionRoute).toHaveBeenCalledTimes(1);
  });

  it.each(['legacy', 'modern'] as const)('does not silently return an already empty queue on an ordinary edit in %s', async (taskCardWindowMode) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({ ...blockedStep, blockedParticipantId: null });
    await renderJournal([{ ...stalledTask(), participants: [] }], { settings: { taskCardWindowMode, completionApprovalMode: 'all' } });
    await openFirstTaskForEdit();
    const card = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    await card.findByText(blockedStep.message);
    fireEvent.change(card.getByTestId('task-title-input'), { target: { value: 'Смена названия' } });
    fireEvent.click(card.getAllByRole('button', { name: 'Сохранить' }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      title: 'Смена названия', status: 'onApproval',
    })));
    expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('returns a blocked route once with the original version and no automatic resubmission in %s', async (taskCardWindowMode) => {
    const task = stalledTask();
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(blockedStep);
    const recovered = { ...task, title: 'Задача после возврата', status: 'inProgress', approvalDueAt: null,
      updatedAt: '2026-12-01T00:03:00.1234567Z' };
    apiMock.returnTaskForApprovalCorrection.mockResolvedValueOnce(recovered);
    await renderJournal([task], { settings: { taskCardWindowMode, completionApprovalMode: 'all' } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    await card.findByText(blockedStep.message);
    fireEvent.click(card.getByRole('button', { name: 'Вернуть для исправления маршрута' }));
    const reason = card.getByLabelText('Причина возврата на исправление');
    const confirm = card.getByRole('button', { name: 'Подтвердить возврат' });
    for (const value of ['  ', 'я'.repeat(1001)]) {
      fireEvent.change(reason, { target: { value } });
      fireEvent.click(confirm);
      expect(card.getByText('Укажите причину возврата от 1 до 1000 символов.')).toBeTruthy();
      expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
    }
    fireEvent.change(reason, { target: { value: ' Смена сотрудника ' } });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(/Задача возвращена в работу/);
    const reopened = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(apiMock.returnTaskForApprovalCorrection).toHaveBeenCalledExactlyOnceWith(task.id, 'Смена сотрудника', task.updatedAt, 77);
    expect(reopened.getByTestId('task-editor-status-select')).toHaveProperty('value', 'inProgress');
    expect(reopened.getByTestId('task-title-input')).toHaveProperty('value', recovered.title);
    expect(reopened.getByTestId('task-result-field')).toHaveProperty('value', task.result);
    expect(reopened.queryByTestId('task-current-approval-step')).toBeNull();
    expect(reopened.getAllByRole('button', { name: 'Отправить на согласование' }).length).toBeGreaterThan(0);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('only shows a blocked step diagnosis to a non-admin without edit access in %s', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(blockedStep);
    await renderJournal([stalledTask()], { settings: { taskCardWindowMode, completionApprovalMode: 'off' } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    await card.findByText(blockedStep.message);
    expect(card.queryByRole('button', { name: 'Вернуть для исправления маршрута' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Сменить согласующего' })).toBeNull();
    expect(apiMock.reassignTaskApproval).not.toHaveBeenCalled();
    expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
  });

  it('keeps a recovery reason on version conflict for an empty overdue approval and does not retry', async () => {
    const task = { ...stalledTask(), status: 'overdueApproval' as const, participants: [] };
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({ ...blockedStep, blockedParticipantId: null });
    apiMock.returnTaskForApprovalCorrection.mockRejectedValueOnce(new Error('HTTP 409 - Задача изменилась.'));
    await renderJournal([task]);
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId('task-legacy-card-window'));
    fireEvent.click(await card.findByRole('button', { name: 'Вернуть для исправления маршрута' }));
    fireEvent.change(card.getByLabelText('Причина возврата на исправление'), { target: { value: 'Нет доступного сотрудника' } });
    fireEvent.click(card.getByRole('button', { name: 'Подтвердить возврат' }));
    await card.findByText('Задача изменилась.');
    expect(apiMock.returnTaskForApprovalCorrection).toHaveBeenCalledExactlyOnceWith(101, 'Нет доступного сотрудника', task.updatedAt, null);
    expect(card.getByLabelText('Причина возврата на исправление')).toHaveProperty('value', 'Нет доступного сотрудника');
    expect(card.getByTestId('task-editor-status-select')).toHaveProperty('value', 'overdueApproval');
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it('hides correction for a healthy manual route even for an administrator', async () => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({ ...blockedStep, reviewerName: 'Проверяющий', source: 'manual', message: null });
    await renderJournal([stalledTask()]);
    fireEvent.click(screen.getByTitle('Просмотр'));
    const step = await screen.findByTestId('task-current-approval-step');
    await within(step).findByText('Проверяющий');
    expect(within(step).queryByRole('button', { name: 'Вернуть для исправления маршрута' })).toBeNull();
  });

  it.each(['legacy', 'modern'] as const)('keeps a server-authorized exception separate from blocked queue recovery in %s', async (taskCardWindowMode) => {
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({ ...blockedStep, canCompleteWithoutApproval: true });
    await renderJournal([stalledTask()], { settings: { taskCardWindowMode, completionApprovalMode: 'all' } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    await card.findByText(blockedStep.message);
    expect(card.getByRole('button', { name: 'Вернуть для исправления маршрута' })).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Завершить без согласования' }));
    const prompt = within(await screen.findByRole('dialog', { name: 'Завершение без согласования' }));
    expect(prompt.getByLabelText('Результат')).toHaveProperty('value', 'Работа сдана');
    expect(prompt.getByLabelText('Причина завершения без согласования')).toBeTruthy();
    expect(apiMock.returnTaskForApprovalCorrection).not.toHaveBeenCalled();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalApproval).not.toHaveBeenCalled();
  });

  it('does not replace another card with a delayed route recovery response', async () => {
    const task = stalledTask();
    const other = createTask({ id: 102, title: 'Следующая задача' });
    let finish!: (task: TaskJournalItem) => void;
    apiMock.getTaskJournalItem.mockImplementation(async (id: number) => id === 102 ? other : task);
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(blockedStep);
    apiMock.returnTaskForApprovalCorrection.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    await renderJournal([task, other], { withRoute: true, nextRouteTaskId: other.id });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуть для исправления маршрута' }));
    fireEvent.change(screen.getByLabelText('Причина возврата на исправление'), { target: { value: 'Смена сотрудника' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить возврат' }));
    expect(apiMock.returnTaskForApprovalCorrection).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
    await waitFor(() => expect(screen.getByTestId('task-title-input')).toHaveProperty('value', other.title));
    await act(async () => finish({ ...task, status: 'inProgress' }));
    expect(screen.getByTestId('task-title-input')).toHaveProperty('value', other.title);
    expect(screen.queryByText(/Задача возвращена в работу/)).toBeNull();
  });

  it('asks for task result before quick completion sends a task to approval', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { executorCompletionAllowedUserIds: [7] } });

    fireEvent.click(screen.getByTitle('Отправить на согласование'));

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    expect(screen.getByText('Отправка на согласование')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    expect(screen.getByText('Добавьте результат по задаче перед отправкой на согласование.')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'Работа выполнена, результат готов к проверке.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(
      101,
      'onApproval',
      'Работа выполнена, результат готов к проверке.',
    ));
    expect(toastMock.success).toHaveBeenCalledWith('Задача отправлена на согласование.', 'Журнал задач');
    expect(toastMock.error).not.toHaveBeenCalledWith(
      'Задачу нельзя завершить, пока все согласующие не согласовали её.',
      'Журнал задач',
    );
  });

  it('sends an edited task to approval when approvers are configured', async () => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'pending' },
        ],
      }),
    ], {
      settings: { approvalDueDays: 9 },
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Согласующий', email: 'approver@example.com' },
      ],
    });

    await openFirstTaskForEdit();

    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    expect(screen.getByText('Добавьте результат по задаче перед отправкой на согласование.')).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'Документы подготовлены, проверены и приложены к задаче.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const payload = apiMock.updateTaskJournalItem.mock.calls[0][1];
    const approvalDueAt = new Date(payload.approvalDueAt).getTime();
    expect(approvalDueAt).toBeGreaterThan(Date.now() + 8 * 24 * 60 * 60 * 1000);
    expect(approvalDueAt).toBeLessThan(Date.now() + 10 * 24 * 60 * 60 * 1000);
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'onApproval',
      result: 'Документы подготовлены, проверены и приложены к задаче.',
      approvalDueAt: expect.any(String),
      participants: expect.arrayContaining([
        expect.objectContaining({ role: 'approver', userId: 8, approvalStatus: 'pending' }),
      ]),
    }));
  });

  it.each(['legacy', 'modern'] as const)('allows a fully editable task without approvers to enter approval in the %s card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        status: 'inProgress',
        result: '',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      settings: {
        approvalDueDays: 5,
        taskCardWindowMode,
      },
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Постановщик', email: 'author@example.com' },
      ],
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const sendButtons = within(card).getAllByRole('button', { name: 'Отправить на согласование' });
    expect(sendButtons.length).toBeGreaterThan(0);
    fireEvent.click(sendButtons[0]);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'Результат отправлен постановщику.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'onApproval',
      result: 'Результат отправлен постановщику.',
      approvalDueAt: expect.any(String),
      participants: expect.not.arrayContaining([
        expect.objectContaining({ role: 'approver' }),
      ]),
    }));
  });

  it.each(['legacy', 'modern'] as const)('keeps the approval action visible beside editing in the %s view card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        status: 'inProgress',
        authorUserId: 8,
        authorName: 'Постановщик',
        assigneeUserId: 7,
        assigneeName: 'Администратор',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).getAllByRole('button', { name: 'Редактировать задачу' }).length).toBeGreaterThan(0);
    expect(within(card).getAllByRole('button', { name: 'Отправить на согласование' }).length).toBeGreaterThan(0);
  });

  it('asks for a result before sending a task to approval in the modern task card', async () => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'pending' },
        ],
      }),
    ], {
      settings: { taskCardWindowMode: 'modern' },
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Согласующий', email: 'approver@example.com' },
      ],
    });

    await openFirstTaskForEdit();
    const modernCard = await screen.findByTestId('task-modern-card-window');

    fireEvent.click(within(modernCard).getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    expect(screen.getByText('Добавьте результат по задаче перед отправкой на согласование.')).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'В новом окне результат заполнен перед согласованием.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'onApproval',
      result: 'В новом окне результат заполнен перед согласованием.',
      approvalDueAt: expect.any(String),
      participants: expect.arrayContaining([
        expect.objectContaining({ role: 'approver', userId: 8, approvalStatus: 'pending' }),
      ]),
    }));
  });

  it.each([
    ['legacy', true], ['legacy', false], ['modern', true], ['modern', false],
  ] as const)('corrects a completed result from the %s card with retry and reopening (admin: %s)', async (taskCardWindowMode, admin) => {
    authState.isAdmin = admin;
    const tasks = [createTask({ status: 'done', result: 'Исходный результат с ошибкой', authorUserId: 7, assigneeUserId: 8 })];
    apiMock.getTaskJournalItem.mockImplementation(async () => tasks[0]);
    apiMock.updateTaskJournalStatus.mockImplementation(async (_id, status, result) => {
      tasks[0] = { ...tasks[0], status, result };
      return tasks[0];
    });
    apiMock.updateTaskJournalStatus.mockRejectedValueOnce(new Error('Временный отказ сохранения'));
    await renderJournal(tasks, { settings: { taskCardWindowMode }, waitForTitle: null });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    await screen.findAllByText('Тестовая задача');
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    let card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const input = within(card).getByTestId('task-result-field') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Исправленный результат' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Временный отказ сохранения', 'Журнал задач'));
    expect(input.value).toBe('Исправленный результат');
    expect(tasks[0].result).toBe('Исходный результат с ошибкой');
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(2));
    expect(apiMock.updateTaskJournalStatus).toHaveBeenLastCalledWith(101, 'done', 'Исправленный результат');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect((within(card).getByTestId('task-result-field') as HTMLTextAreaElement).value).toBe('Исправленный результат');
    fireEvent.click(within(card).getByRole('button', { name: 'Отмена' }));
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect((within(card).getByTestId('task-result-field') as HTMLTextAreaElement).value).toBe('Исправленный результат');
    apiMock.updateTaskJournalItem.mockImplementation(async (_id, payload) => {
      tasks[0] = { ...tasks[0], result: payload.result };
      return tasks[0];
    });
    fireEvent.click(within(card).getAllByRole('button', { name: 'Редактировать задачу' })[0]);
    await screen.findByRole('heading', { name: 'Редактировать задачу' });
    fireEvent.change(screen.getByTestId('task-result-field'), { target: { value: 'Результат из полного редактора' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Сохранить' }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101,
      expect.objectContaining({ result: 'Результат из полного редактора', status: 'done' })));
  });

  it.each(['legacy', 'modern'] as const)('validates a corrected result and prevents concurrent saving in the %s card', async (taskCardWindowMode) => {
    const task = createTask({ status: 'done', result: 'Исходный результат' });
    apiMock.getTaskJournalItem.mockResolvedValue(task);
    let complete!: (task: TaskJournalItem) => void;
    const pending = new Promise<TaskJournalItem>((resolve) => { complete = resolve; });
    apiMock.updateTaskJournalStatus.mockReturnValue(pending);
    await renderJournal([task], { settings: { taskCardWindowMode }, waitForTitle: null });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    await screen.findAllByText('Тестовая задача');
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const input = within(card).getByTestId('task-result-field') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить результат' }));
    expect(within(card).getByText('Добавьте результат по задаче перед завершением.')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Исправленный результат' } });
    const save = within(card).getByRole('button', { name: 'Сохранить результат' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(1);
    expect(input.disabled).toBe(true);
    await act(async () => { complete({ ...task, result: 'Исправленный результат' }); await pending; });
    expect(input.disabled).toBe(false);
  });

  it.each(['legacy', 'modern'] as const)('protects a completed result without edit permission in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    const task = createTask({ status: 'done', result: 'Защищённый результат', authorUserId: 8, assigneeUserId: 9 });
    apiMock.getTaskJournalItem.mockResolvedValue(task);
    await renderJournal([task], { settings: { taskCardWindowMode }, waitForTitle: null });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    await screen.findAllByText('Тестовая задача');
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect((within(card).getByTestId('task-result-field') as HTMLTextAreaElement).disabled).toBe(true);
    expect(within(card).getByText('Нет прав на изменение')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Сохранить результат' })).toBeNull();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it('requires a result when completing an approved task from the editor', async () => {
    await renderJournal([
      createTask({
        status: 'approved',
        result: '',
        assigneeUserId: 8,
        assigneeName: 'Юрист',
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Юрист', approvalStatus: 'pending' },
          { userId: 7, role: 'approver', displayName: 'Администратор', approvalStatus: 'approved' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Юрист', email: 'lawyer@example.com' },
      ],
      waitForTitle: null,
    });
    fireEvent.click(screen.getByTestId('task-quick-filter-all'));
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    await screen.findAllByText('Тестовая задача');

    await openFirstTaskForEdit();

    const completeButtons = screen.getAllByRole('button', { name: 'Завершить' });
    fireEvent.click(completeButtons[completeButtons.length - 1]);

    expect(screen.getByText('Добавьте результат по задаче перед завершением.')).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'Согласованная задача выполнена, результат передан клиенту.' },
    });
    fireEvent.click(completeButtons[completeButtons.length - 1]);

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'done',
      result: 'Согласованная задача выполнена, результат передан клиенту.',
    }));
  });

  it('requires a result when a task is saved as done manually', async () => {
    await renderJournal([createTask({ status: 'approved', result: '' })], { waitForTitle: null });
    fireEvent.click(screen.getByTestId('task-quick-filter-all'));
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    await screen.findAllByText('Тестовая задача');

    await openFirstTaskForEdit();

    fireEvent.change(screen.getByTestId('task-editor-status-select'), { target: { value: 'done' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(screen.getByText('Добавьте результат по задаче перед завершением.')).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Опишите подробно, что было сделано и какой результат был достигнут.'), {
      target: { value: 'Задача закрыта после проверки документов.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'done',
      result: 'Задача закрыта после проверки документов.',
    }));
  });

  it('opens executor task in view mode and saves result only after completion starts', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { executorCompletionAllowedUserIds: [7] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    const titleInput = screen.getByDisplayValue('Тестовая задача') as HTMLInputElement;
    expect(titleInput.disabled).toBe(true);

    const resultInput = screen.getByTestId('task-result-field') as HTMLTextAreaElement;
    expect(resultInput.disabled).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Завершить' }).at(-1)!);
    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    fireEvent.change(document.getElementById('task-completion-result')!, { target: { value: 'Результат исполнителя' } });
    fireEvent.click(screen.getByRole('button', { name: 'Завершить задачу' }));

    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(101, 'done', 'Результат исполнителя'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('routes a self-assigned task through approval in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    const result = 'Результат готов к проверке.';
    await renderJournal([createTask({
      status: 'inProgress',
      authorUserId: 7,
      authorName: 'Исполнитель',
      assigneeUserId: 7,
      assigneeName: 'Исполнитель',
      result,
      participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }],
      completionApprovalRequired: true,
    })], { settings: { taskCardWindowMode, completionApprovalMode: 'selected', completionApprovalReviewerUserId: 8,
      executorCompletionAllowedUserIds: [7] } });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(within(card).getByTestId('task-editor-status-select')).queryByText('Готово')).toBeNull();
    const send = within(card).getAllByRole('button', { name: 'Отправить на согласование' })[0];
    fireEvent.click(send);

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'onApproval', result,
    })));
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('requires an explicit reason for the exception in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    authState.user = { id: 1, fullName: 'Администратор', email: 'admin@example.com' };
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce({
      required: true, reviewerName: 'Руководитель', source: 'manager', canCompleteWithoutApproval: true, message: null,
    });
    await renderJournal([createTask({
      status: 'inProgress', authorUserId: 1, assigneeUserId: 7, result: 'Результат готов.',
      completionApprovalRequired: true,
    })], { settings: { taskCardWindowMode, completionApprovalMode: 'selected', canCompleteWithoutApproval: true } });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).getAllByRole('button', { name: 'Отправить на согласование' }).length).toBeGreaterThan(0);
    fireEvent.click(await within(card).findByRole('button', { name: 'Завершить без согласования' }));
    const confirm = await screen.findByRole('button', { name: 'Подтвердить завершение без согласования' });
    fireEvent.click(confirm);
    expect(await screen.findByText('Укажите причину завершения без согласования.')).toBeTruthy();
    expect(apiMock.completeTaskWithoutApproval).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Причина завершения без согласования'), { target: { value: ' Решение принято лично. ' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(apiMock.completeTaskWithoutApproval).toHaveBeenCalledExactlyOnceWith(
      101, 'Решение принято лично.', 'Результат готов.',
    ));
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('keeps an administrator executor in approval in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = true;
    authState.user = { id: 1, fullName: 'Администратор', email: 'admin@example.com' };
    apiMock.getTaskCompletionRoute.mockResolvedValueOnce(unavailable);
    await renderJournal([createTask({
      status: 'inProgress', authorUserId: 1, assigneeUserId: 1, result: 'Результат готов.',
      completionApprovalRequired: true,
    })], { settings: { taskCardWindowMode, completionApprovalMode: 'selected', canCompleteWithoutApproval: true } });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    await within(card).findByText(unavailable.message);
    expect(within(card).queryByRole('button', { name: 'Завершить без согласования' })).toBeNull();
    expect(within(card).getAllByRole('button', { name: 'Отправить на согласование' }).length).toBeGreaterThan(0);
    expect(within(within(card).getByTestId('task-editor-status-select')).queryByText('Готово')).toBeNull();
  });

  it('sends a self-assigned task to approval from the journal despite direct completion permission', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({
      status: 'inProgress', authorUserId: 7, assigneeUserId: 7, result: '',
      participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }],
    })], { settings: { requireCompletionApproval: true, completionApprovalReviewerUserId: 8,
      executorCompletionAllowedUserIds: [7] } });

    fireEvent.click(await screen.findByTitle('Отправить на согласование'));
    expect(await screen.findByText('Отправка на согласование')).toBeTruthy();
    expect(await screen.findByText('Руководитель отдела (руководитель)')).toBeTruthy();
    fireEvent.change(document.getElementById('task-completion-result')!, {
      target: { value: 'Работа готова к проверке.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(
      101, 'onApproval', 'Работа готова к проверке.',
    ));
  });

  it.each(['legacy', 'modern'] as const)('allows executor to send a task without approvers to its author in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        status: 'inProgress',
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], {
      settings: {
        executorCompletionAllowedUserIds: [],
        taskCardWindowMode,
      },
    });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const sendButtons = within(card).getAllByRole('button', { name: 'Отправить на согласование' });
    expect(sendButtons.length).toBeGreaterThan(0);
    fireEvent.click(sendButtons[0]);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    expect(screen.getByText('Отправка на согласование')).toBeTruthy();
    fireEvent.change(document.getElementById('task-completion-result')!, {
      target: { value: 'Заявление подготовлено и приложено к задаче.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(
      101,
      'onApproval',
      'Заявление подготовлено и приложено к задаче.',
    ));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps the corrected calendar result after an error and refreshes the same task after a retry (restricted: %s)', async (restricted) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    const tasks = [createTask({
      status: 'revision', title: 'Исправить дату', authorUserId: 9, assigneeUserId: 7,
      dueAt: todayAt(11), result: 'Предыдущий результат',
      participants: [
        { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'revisionRequested' },
      ],
    })];
    await renderJournal(tasks, { initialView: 'calendar', waitForTitle: null, settings: { restrictExecutorEditing: restricted, taskCardWindowMode: 'modern' } });
    await screen.findByTestId('task-calendar-task-101');
    apiMock.updateTaskJournalStatus.mockRejectedValueOnce(new Error('HTTP 409 - Не удалось сохранить результат.'));
    if (restricted) {
      expect(screen.queryByTitle('Отправить на согласование')).toBeNull();
      fireEvent.click(screen.getByTestId('task-calendar-task-101'));
      const card = within(await screen.findByTestId('task-modern-card-window'));
      fireEvent.click(card.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    } else {
      fireEvent.click(screen.getByTitle('Отправить на согласование'));
    }
    const prompt = document.getElementById('task-completion-result')!;
    expect(prompt).toHaveProperty('value', 'Предыдущий результат');
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    fireEvent.change(prompt, { target: { value: 'После доработки' } });
    const send = () => fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    send();
    await screen.findByText(/Не удалось .*сохран.*результат/);
    expect(prompt).toHaveProperty('value', 'После доработки');
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'После доработки');
    apiMock.updateTaskJournalStatus.mockImplementationOnce(async () => {
      tasks[0] = { ...tasks[0], title: 'Дата исправлена', status: 'onApproval', result: 'Дата проверена' };
      return tasks[0];
    });
    fireEvent.change(prompt, { target: { value: 'Дата проверена' } });
    send();
    await waitFor(() => expect(screen.getByTestId('task-calendar-task-101').textContent).toContain('Дата исправлена'));
    expect(document.getElementById('task-completion-result')).toBeNull();
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(2);
    expect(apiMock.updateTaskJournalStatus).toHaveBeenLastCalledWith(101, 'onApproval', 'Дата проверена');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 9], ['modern', 9],
    ['legacy', 7], ['modern', 7],
  ] as const)('edits a returned result without granting general task access in %s (author %i)', async (taskCardWindowMode, authorUserId) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({
      status: 'revision', authorUserId, assigneeUserId: 7, result: 'Прежний ответ',
      participants: [
        { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'revisionRequested' },
      ],
    })], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    const input = card.getByTestId('task-result-field');
    expect(input).toHaveProperty('value', 'Прежний ответ');
    expect(input).toHaveProperty('disabled', false);
    expect(card.queryByRole('button', { name: 'Сохранить результат' })).toBeNull();
    fireEvent.change(input, { target: { value: ' Новый результат ' } });
    fireEvent.click(card.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(document.getElementById('task-completion-result')).toHaveProperty('value', 'Новый результат');
    fireEvent.change(document.getElementById('task-completion-result')!, { target: { value: 'Проверенный результат' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Проверенный результат'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern', 'list'] as const)('never sends the previous review text without confirmation in %s', async (surface) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({
      status: 'inProgress', authorUserId: 9, assigneeUserId: 7, result: 'На доработке',
      participants: [
        { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'revisionRequested' },
      ],
    })], { settings: { taskCardWindowMode: surface === 'list' ? 'modern' : surface, requireCompletionResult: false } });
    if (surface === 'list') {
      fireEvent.click(screen.getByTitle('Отправить на согласование'));
    } else {
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = within(await screen.findByTestId(`task-${surface}-card-window`));
      fireEvent.click(card.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    }
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(document.getElementById('task-completion-result')).toHaveProperty('value', 'На доработке');
    const prompt = document.getElementById('task-completion-result')!;
    fireEvent.change(prompt, { target: { value: '  ' } });
    const send = screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!;
    expect(send).toHaveProperty('disabled', true);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть прежний текст' }));
    expect(prompt).toHaveProperty('value', 'На доработке');
    fireEvent.change(prompt, { target: { value: ' Новый ответ ' } });
    expect(send).toHaveProperty('disabled', false);
    fireEvent.click(send);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, 'onApproval', 'Новый ответ'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['onApproval', 'overdueApproval'] as const)('preserves the selected %s status while confirming a returned result in the journal', async status => {
    await renderJournal([createTask({
      status: 'revision', result: 'Прежний ответ', authorUserId: 7, assigneeUserId: 8,
      participants: [{ userId: 9, role: 'approver', displayName: 'Согласующий', approvalStatus: 'revisionRequested' }],
    })], { settings: { completionApprovalMode: 'off', requireCompletionResult: false } });
    const selector = document.querySelector<HTMLSelectElement>('[data-task-column="status"] select')!;
    expect(selector.querySelector(`option[value="${status}"]`)).toBeTruthy();
    fireEvent.change(selector, { target: { value: status } });
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    const prompt = document.getElementById('task-completion-result')!;
    expect(prompt).toHaveProperty('value', 'Прежний ответ');
    fireEvent.change(prompt, { target: { value: '  Новый ответ  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(101, status, 'Новый ответ'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('keeps returned result read-only for an observer in %s', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Наблюдатель', email: 'observer@example.com' };
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskCanCompleteOthers = false;
    await renderJournal([createTask({
      status: 'revision', authorUserId: 9, assigneeUserId: 8, result: 'Исходный результат',
      participants: [
        { userId: 8, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        { userId: 7, role: 'observer', displayName: 'Наблюдатель', approvalStatus: 'pending' },
      ],
    })], { settings: { taskCardWindowMode } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByTestId('task-result-field')).toHaveProperty('disabled', true);
    expect(card.queryByRole('button', { name: 'Сохранить результат' })).toBeNull();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('allows executor to resubmit a returned task in the %s card without general completion access', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        status: 'inProgress',
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 9,
        authorName: 'Постановщик',
        result: '',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
          {
            userId: 8,
            role: 'approver',
            displayName: 'Согласующий',
            approvalStatus: 'revisionRequested',
            resolution: 'Исправьте результат задачи.',
          },
        ],
      }),
    ], {
      settings: {
        taskCardWindowMode,
        executorCompletionAllowedUserIds: [],
      },
    });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    if (taskCardWindowMode === 'modern') {
      expect(within(card).queryByRole('button', { name: 'Запустить' })).toBeNull();
    }

    const submitButtons = within(card).getAllByRole('button', { name: 'Отправить на согласование' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    fireEvent.change(document.getElementById('task-completion-result')!, {
      target: { value: 'Замечания устранены, исправленный результат приложен.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(
      101,
      'onApproval',
      'Замечания устранены, исправленный результат приложен.',
    ));
    expect(toastMock.success).toHaveBeenCalledWith('Задача отправлена на согласование.', 'Журнал задач');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('does not offer resubmission of an already approved task in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        status: 'approved',
        result: 'Результат согласован.',
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 9,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Согласующий', approvalStatus: 'approved' },
        ],
      }),
    ], {
      settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] },
    });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: 'Отправить на согласование' })).toBeNull();
    expect(within(card).queryByTestId('task-current-approval-step')).toBeNull();
    expect(apiMock.getTaskCompletionRoute).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it('opens observed own-scope task in view mode even when role can edit tasks', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Observer', email: 'observer@example.com' };
    permissionsState.taskCanEdit = true;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskViewScope = 'own';
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ quickFilter: 'all', periodMode: 'all' }));
    await renderJournal([
      createTask({
        assigneeUserId: 9,
        assigneeName: 'Assignee',
        authorUserId: 8,
        authorName: 'Author',
        participants: [
          { userId: 7, role: 'observer', displayName: 'Observer', approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getByTitle('Просмотр'));
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();
    expect((screen.getByDisplayValue('Тестовая задача') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByPlaceholderText('Введите комментарий')).toBeNull();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('allows executor to comment on a read-only task', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ]);

    fireEvent.click(screen.getByTitle('Просмотр'));
    expect(await screen.findByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Введите комментарий'), { target: { value: 'Комментарий исполнителя' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Показать комментарий во внешнем календаре' }));
    fireEvent.click(screen.getByRole('button', { name: /Добавить комментарий/i }));

    await waitFor(() => expect(apiMock.createTaskJournalComment).toHaveBeenCalledWith(101, 'Комментарий исполнителя', true, expect.any(String)));
  });

  describe.each(['legacy', 'modern'] as const)('comment replies in the %s card', (taskCardWindowMode) => {
    const comment = (id: number, text: string) => ({
      id, text, taskJournalItemId: 101, kind: 'comment', authorUserId: 7, authorName: 'Исполнитель',
      createdAt: todayAt(12), isExternalCalendarVisible: false,
    });
    const pendingComment = () => {
      let resolve!: (value: ReturnType<typeof comment>) => void;
      const response = new Promise<ReturnType<typeof comment>>(finish => { resolve = finish; });
      apiMock.createTaskJournalComment.mockReturnValueOnce(response);
      return async (value: ReturnType<typeof comment>) => act(async () => { resolve(value); await response; });
    };
    const open = async () => {
      authState.isAdmin = false;
      permissionsState.taskCanEdit = false;
      permissionsState.taskCanEditOthers = false;
      const view = await renderJournal([createTask({
        status: 'inProgress', assigneeUserId: 7, authorUserId: 8, assigneeName: 'Исполнитель',
        participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }],
      })], { settings: { taskCardWindowMode } });
      fireEvent.click(screen.getByTitle('Просмотр'));
      const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
      const ui = within(card);
      expect(ui.queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
      const input = ui.getByPlaceholderText(/^(Введите|Напишите) комментарий/);
      const toggle = ui.getByRole('checkbox', { name: 'Показать комментарий во внешнем календаре' });
      const send = ui.getByRole('button', { name: /^(Добавить|Отправить) комментарий$/ });
      const type = (value: string) => fireEvent.change(input, { target: { value } });
      return { view, card, ui, input, toggle, send, type };
    };

    it('UX-01 protects an executor’s draft even when the task title is read-only', async () => {
      const confirm = pendingComment();
      const { input, send, type } = await open();
      expect(hasOpenRouteEditor('tasks')).toBe(false);
      type('Ответ исполнителя');
      expect(hasOpenRouteEditor('tasks')).toBe(true);
      fireEvent.click(send);
      expect(hasOpenRouteEditor('tasks')).toBe(true);
      await confirm(comment(501, 'Ответ исполнителя'));
      await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
      expect(hasOpenRouteEditor('tasks')).toBe(false);
    });

    it.each(['text', 'checkbox', 'edited back'])('preserves the newer draft after changing %s while posting', async change => {
      const confirm = pendingComment();
      const { ui, input, toggle, send, type } = await open();
      type('Первое сообщение');
      fireEvent.click(send);
      fireEvent.click(send);
      expect(apiMock.createTaskJournalComment).toHaveBeenCalledExactlyOnceWith(101, 'Первое сообщение', false, expect.any(String));
      if (change !== 'checkbox') type('Следующее сообщение');
      if (change === 'edited back') type('Первое сообщение');
      if (change === 'checkbox') fireEvent.click(toggle);
      await confirm(comment(502, 'Первое сообщение'));
      expect(input).toHaveProperty('value', change === 'text' ? 'Следующее сообщение' : 'Первое сообщение');
      expect(toggle).toHaveProperty('checked', change === 'checkbox');
      expect(send).toHaveProperty('disabled', false);
      expect(ui.getAllByText('Первое сообщение', { selector: 'article *' })).toHaveLength(1);
    });

    it.each([true, false])('keeps both comments once when the initial history resolves before the post: %s', async before => {
      let finish!: (items: unknown[]) => void;
      apiMock.getTaskJournalComments.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const confirm = pendingComment();
      const { ui, send, type } = await open();
      const old = comment(501, 'Ещё один комментарий');
      const saved = comment(502, 'Зарегистрированное сообщение');
      type(saved.text);
      fireEvent.click(send);
      if (before) await act(async () => { finish([saved, old]); });
      await confirm(saved);
      if (!before) await act(async () => { finish([old]); });
      expect(ui.getAllByText(saved.text)).toHaveLength(1);
      expect(ui.getAllByText(old.text)).toHaveLength(1);
      expect(apiMock.createTaskJournalComment).toHaveBeenCalledTimes(1);
    });

    it('keeps the complete attachment history when the older initial read finishes last without a comment post', async () => {
      const earlier = comment(501, 'До загрузки');
      const latest = comment(502, 'Подтверждение загрузки');
      let finishInitial!: (items: unknown[]) => void;
      apiMock.getTaskJournalComments
        .mockImplementationOnce(() => new Promise(resolve => { finishInitial = resolve; }))
        .mockResolvedValueOnce([latest, earlier]);
      const { card, ui } = await open();
      await waitFor(() => expect(apiMock.getTaskJournalComments).toHaveBeenCalledTimes(1));
      const file = new File(['attachment'], 'history.pdf', { type: 'application/pdf' });
      fireEvent.change(card.querySelector('input[type="file"]')!, { target: { files: [file] } });
      await ui.findByText(latest.text);
      await act(async () => { finishInitial([earlier]); });
      expect(ui.getAllByText(latest.text)).toHaveLength(1);
      expect(ui.getAllByText(earlier.text)).toHaveLength(1);
      expect(apiMock.getTaskJournalComments).toHaveBeenCalledTimes(2);
      expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
      expect(apiMock.createTaskJournalComment).not.toHaveBeenCalled();
    });

    it('keeps a confirmed comment when an attachment history refresh returns a previous snapshot', async () => {
      const { card, ui, send, type, input } = await open();
      await waitFor(() => expect(apiMock.getTaskJournalComments).toHaveBeenCalledTimes(1));
      let finish!: (items: unknown[]) => void;
      apiMock.getTaskJournalComments.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const file = new File(['attachment'], 'comment.pdf', { type: 'application/pdf' });
      fireEvent.change(card.querySelector('input[type="file"]')!, { target: { files: [file] } });
      await waitFor(() => expect(apiMock.getTaskJournalComments).toHaveBeenCalledTimes(2));
      const saved = comment(503, 'После загрузки файла');
      apiMock.createTaskJournalComment.mockResolvedValueOnce(saved);
      type(saved.text);
      fireEvent.click(send);
      await waitFor(() => expect(input).toHaveProperty('value', ''));
      await act(async () => { finish([comment(501, 'До загрузки файла')]); });
      expect(ui.getAllByText('До загрузки файла')).toHaveLength(1);
      expect(ui.getAllByText(saved.text)).toHaveLength(1);
      expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
    });

    it('reuses the request ID only on manual retry after a lost reply and renews it after success', async () => {
      apiMock.createTaskJournalComment.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const { input, toggle, send, type } = await open();
      type('Важная деталь');
      fireEvent.click(toggle);
      fireEvent.click(send);
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledOnce());
      const key = apiMock.createTaskJournalComment.mock.calls[0][3];
      expect(key).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
      expect(apiMock.createTaskJournalComment).toHaveBeenCalledExactlyOnceWith(101, 'Важная деталь', true, key);
      expect(input).toHaveProperty('value', 'Важная деталь');
      expect(toggle).toHaveProperty('checked', true);
      fireEvent.click(send);
      await waitFor(() => expect(input).toHaveProperty('value', ''));
      expect(toggle).toHaveProperty('checked', false);
      expect(apiMock.createTaskJournalComment).toHaveBeenCalledTimes(2);
      expect(apiMock.createTaskJournalComment).toHaveBeenLastCalledWith(101, 'Важная деталь', true, key);
      type('Важная деталь');
      fireEvent.click(toggle);
      fireEvent.click(send);
      await waitFor(() => expect(input).toHaveProperty('value', ''));
      expect(apiMock.createTaskJournalComment).toHaveBeenLastCalledWith(101, 'Важная деталь', true, expect.any(String));
      expect(apiMock.createTaskJournalComment.mock.calls[2][3]).not.toBe(key);
      expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    });

    it.each(['text', 'calendar', 'edited back'])('renews a failed request ID after changing %s', async change => {
      apiMock.createTaskJournalComment.mockRejectedValueOnce(new Error('HTTP 503'));
      const { input, toggle, send, type } = await open();
      type('Начальный текст');
      fireEvent.click(send);
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledOnce());
      if (change === 'calendar') fireEvent.click(toggle);
      else type('Изменённый текст');
      if (change === 'edited back') type('Начальный текст');
      expect(apiMock.createTaskJournalComment).toHaveBeenCalledExactlyOnceWith(101, 'Начальный текст', false, expect.any(String));
      fireEvent.click(send);
      await waitFor(() => expect(input).toHaveProperty('value', ''));
      expect(apiMock.createTaskJournalComment).toHaveBeenLastCalledWith(101,
        change === 'text' ? 'Изменённый текст' : 'Начальный текст', change === 'calendar', expect.any(String));
      expect(apiMock.createTaskJournalComment.mock.calls[1][3]).not.toBe(apiMock.createTaskJournalComment.mock.calls[0][3]);
    });

    it('ignores a late confirmation after closing and reopening the same task', async () => {
      const confirm = pendingComment();
      const { view, send, type } = await open();
      type('Старая карточка');
      fireEvent.click(send);
      view.unmount();
      const next = await open();
      next.type('Новый черновик');
      await confirm(comment(502, 'Старая карточка'));
      expect(next.input).toHaveProperty('value', 'Новый черновик');
      expect(next.ui.queryByText('Старая карточка')).toBeNull();
      expect(toastMock.success).not.toHaveBeenCalledWith('Комментарий добавлен.', 'Журнал задач');
    });
  });

  it.each([
    { taskCardWindowMode: 'legacy' as const, lostAcknowledgement: false },
    { taskCardWindowMode: 'modern' as const, lostAcknowledgement: false },
    { taskCardWindowMode: 'legacy' as const, lostAcknowledgement: true },
    { taskCardWindowMode: 'modern' as const, lostAcknowledgement: true },
  ])('keeps a confirmed attachment after a late initial file list in the $taskCardWindowMode card (lost acknowledgement: $lostAcknowledgement)', async ({ taskCardWindowMode, lostAcknowledgement }) => {
    let finishInitialRead!: (files: unknown[]) => void;
    apiMock.getTaskJournalFiles.mockImplementationOnce(() => new Promise<unknown[]>((resolve) => { finishInitialRead = resolve; }));
    const saved = { id: 601, taskJournalItemId: 101, documentKey: 'doc-1', version: 1,
      originalFileName: 'document.pdf', contentType: 'application/pdf', sizeBytes: 20,
      uploadedByUserId: 7, uploadedByName: 'Исполнитель', uploadedAt: todayAt(12), isLatestVersion: true };
    const earlier = { ...saved, id: 600, documentKey: 'earlier-document', originalFileName: 'earlier.pdf' };
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({
      status: 'inProgress', assigneeUserId: 7, authorUserId: 8,
      participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }],
    })], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    await waitFor(() => expect(apiMock.getTaskJournalFiles).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apiMock.getTaskFileUploadPage).toHaveBeenCalledTimes(1));
    apiMock.getTaskJournalFiles.mockResolvedValue([earlier, saved]);
    if (lostAcknowledgement) {
      apiMock.uploadTaskJournalFile.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'));
      apiMock.getTaskFileUploadKey.mockReturnValue('lost-response-key');
      apiMock.getTaskFileUploadStates.mockResolvedValue([{ uploadKey: 'lost-response-key', fileName: 'document.pdf',
        status: 'uploaded', fileId: 601, message: 'Файл добавлен.' }]);
    } else apiMock.uploadTaskJournalFile.mockResolvedValueOnce(saved);
    const attach = within(card).getAllByRole('button', { name: /^(Прикрепить файл|Добавить файл)$/ })
      .find((button) => !(button as HTMLButtonElement).disabled);
    expect(attach).toBeTruthy();
    fireEvent.click(attach!);
    const file = new File(['Confirmed attachment'], 'document.pdf', { type: 'application/pdf' });
    fireEvent.change(card.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Файл добавлен к задаче.', 'Журнал задач'));
    await act(async () => { finishInitialRead([earlier]); });
    if (taskCardWindowMode === 'modern') fireEvent.click(within(card).getByRole('tab', { name: /^Файлы/ }));
    await waitFor(() => expect(within(card).getAllByRole('button', { name: 'Скачать файл' })).toHaveLength(2));
    const articles = within(card).getAllByRole('button', { name: 'Скачать файл' }).map((button) => button.closest('article')?.textContent);
    expect(articles.some((text) => text?.includes('document.pdf'))).toBe(true);
    expect(articles.some((text) => text?.includes('earlier.pdf'))).toBe(true);
    expect(apiMock.getTaskJournalFiles).toHaveBeenCalledTimes(lostAcknowledgement ? 3 : 2);
    if (lostAcknowledgement) expect(apiMock.getTaskFileUploadStates).toHaveBeenCalledWith(101, undefined, { uploadKeys: ['lost-response-key'] });
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each([
    { taskCardWindowMode: 'legacy' as const, change: 'task' },
    { taskCardWindowMode: 'modern' as const, change: 'task' },
    { taskCardWindowMode: 'legacy' as const, change: 'user' },
    { taskCardWindowMode: 'modern' as const, change: 'user' },
  ])('isolates pending file upload after a $change change in the $taskCardWindowMode card', async ({ taskCardWindowMode, change }) => {
    const first = createTask({ id: 101, title: 'Первая задача' });
    const second = createTask({ id: 102, title: 'Вторая задача' });
    const file = { id: 600, taskJournalItemId: 101, documentKey: 'old-scope', version: 1,
      originalFileName: 'old-scope.pdf', contentType: 'application/pdf', sizeBytes: 9,
      uploadedByUserId: 7, uploadedByName: 'Исполнитель', uploadedAt: todayAt(12), isLatestVersion: true };
    apiMock.getTaskJournalFiles.mockImplementation(async (id: number) => [id === 101 && authState.user.id === 7 ? file
      : { ...file, id: 602, taskJournalItemId: id, documentKey: 'new-scope', originalFileName: 'new-scope.pdf' }]);
    let finishUpload!: (value: typeof file) => void;
    apiMock.uploadTaskJournalFile.mockImplementationOnce(() => new Promise<typeof file>((resolve) => { finishUpload = resolve; }));
    const view = await renderJournal([first, second], { settings: { taskCardWindowMode } });
    view.rerender(<TaskJournal routeTaskId={101} />);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') fireEvent.click(within(card).getByRole('tab', { name: /^Файлы/ }));
    await within(card).findByRole('button', { name: 'Скачать файл' });
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить файл' }));
    fireEvent.change(card.querySelector('input[type="file"]') as HTMLInputElement,
      { target: { files: [new File(['old upload'], 'old-upload.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1));
    if (change === 'user') authState.user = { id: 8, fullName: 'Другой сотрудник', email: 'other@example.com' };
    view.rerender(<TaskJournal routeTaskId={change === 'task' ? 102 : 101} />);
    const next = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') fireEvent.click(within(next).getByRole('tab', { name: /^Файлы/ }));
    await waitFor(() => expect(within(next).getByRole('button', { name: 'Скачать файл' }).closest('article')?.textContent).toContain('new-scope.pdf'));
    const attach = within(next).getByRole('button', { name: /^(Добавить файл|Загружаем\.\.\.)$/ }) as HTMLButtonElement;
    const enabledBeforeOldReply = !attach.disabled;
    await act(async () => { finishUpload({ ...file, id: 601, originalFileName: 'old-upload.pdf' }); });
    expect(enabledBeforeOldReply).toBe(true);
    expect((within(next).getByRole('button', { name: 'Добавить файл' }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(next).queryByText('old-upload.pdf')).toBeNull();
    expect(within(next).getByRole('button', { name: 'Скачать файл' }).closest('article')?.textContent).toContain('new-scope.pdf');
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
  });

  it.each(['legacy', 'modern'] as const)('allows executor to upload a file in the %s read-only task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        status: 'inProgress',
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const fileInput = card.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['Рабочий документ'], 'документ.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledWith(101, file, undefined));
    expect(within(card).queryByRole('button', { name: 'Удалить файл' })).toBeNull();
  });

  it.each(['legacy', 'modern'] as const)('allows executor to upload a new file version without general edit permission in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([{
      id: 600,
      taskJournalItemId: 101,
      documentKey: 'doc-1',
      version: 1,
      originalFileName: 'document.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      uploadedByUserId: 8,
      uploadedByName: 'Постановщик',
      uploadedAt: todayAt(10),
      isLatestVersion: true,
      clientCaseDocumentId: null,
    }]);
    await renderJournal([
      createTask({
        status: 'inProgress',
        assigneeUserId: 7,
        authorUserId: 8,
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: 'Редактировать задачу' })).toBeNull();
    if (taskCardWindowMode === 'modern') fireEvent.click(within(card).getByRole('tab', { name: 'Файлы 1' }));
    const versionButton = await within(card).findByRole('button', { name: taskCardWindowMode === 'modern' ? 'Загрузить новую версию document.pdf' : 'Новая версия' });
    const versionInput = versionButton.previousElementSibling as HTMLInputElement;
    const file = new File(['Исправленная версия'], 'document-v2.pdf', { type: 'application/pdf' });
    fireEvent.change(versionInput, { target: { files: [file] } });

    await waitFor(() => expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledWith(101, file, 'doc-1'));
  });

  it.each(['legacy', 'modern'] as const)('explains external calendar comment visibility in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([createTask()], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    const checkbox = within(card).getByRole('checkbox', { name: 'Показать комментарий во внешнем календаре' });
    expect(checkbox).toHaveProperty('checked', false);
    const help = within(card).getByText(
      'Без отметки комментарий останется только в CRM. С отметкой его смогут прочитать все, у кого есть доступ к описанию события в Google или Яндекс Календаре. Если места не хватит, комментарий не попадёт в событие. После отзыва разрешения описание обновится при следующей успешной синхронизации.',
    );
    expect(checkbox.getAttribute('aria-describedby')).toBe(help.id);
  });

  it.each(['legacy', 'modern'] as const)('opens the current task chat in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([createTask({ id: 101 })], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') {
      fireEvent.click(within(card).getByRole('tab', { name: 'Чат' }));
    } else {
      fireEvent.click(within(card).getByRole('button', { name: /Чат задачи/ }));
    }

    expect(within(card).getByTestId('task-chat-panel').textContent).toBe('Чат задачи 101');
  });

  it.each(['legacy', 'modern'] as const)('explains hearing document readiness in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([createTask({
      type: 'courtHearing',
      title: 'Подготовиться к заседанию',
      tags: ['case-deadline', 'case-deadline:court-event-12'],
    })], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).getByTestId('court-preparation-hint').textContent).toContain('Проверьте документы к заседанию');
  });

  it.each(['legacy', 'modern'] as const)('keeps attendance distinct from document readiness in the %s card', async (taskCardWindowMode) => {
    await renderJournal([createTask({
      type: 'courtHearing',
      title: 'Участвовать в судебном заседании',
      tags: ['case-deadline', 'case-deadline:attendance-court-event-12'],
    })], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).getByTestId('court-attendance-hint').textContent).toContain('на само заседание');
    expect(within(card).queryByTestId('court-preparation-hint')).toBeNull();
  });

  it.each([
    ['legacy', 'onApproval'], ['modern', 'onApproval'], ['legacy', 'done'], ['modern', 'done'],
  ] as const)('retains the executor result and does not retransmit pending files in the %s card for %s', async (taskCardWindowMode, targetStatus) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({ assigneeUserId: 7, assigneeName: 'Исполнитель', authorUserId: 8, authorName: 'Постановщик', result: '',
      participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }] })],
      { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: targetStatus === 'done' ? [7] : [] } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const actionName = targetStatus === 'done' ? 'Завершить задачу' : 'Отправить на согласование';
    fireEvent.click(within(card).getAllByRole('button', { name: targetStatus === 'done' ? 'Завершить' : actionName }).at(-1)!);
    await screen.findByRole('heading', { name: 'Добавить результат по задаче' });
    apiMock.uploadTaskJournalFile.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'));
    apiMock.getTaskFileUploadKey.mockReturnValue('pending-key');
    apiMock.getTaskFileUploadStates.mockResolvedValue([{ uploadKey: 'pending-key', fileName: 'результат.pdf',
      status: 'waiting', fileId: null, message: 'Ожидание прикрепления файла.' }]);
    const file = new File(['Итоговый документ'], 'результат.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(document.getElementById('task-completion-result')!, { target: { value: 'Работа выполнена.' } });
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    expect(await screen.findByText(/Задача пока не завершена и не отправлена/)).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(await within(card).findByRole('region', { name: 'Состояние ваших загрузок' })).toBeTruthy();
    apiMock.getTaskFileUploadStates.mockRejectedValue(new Error('Не удалось проверить состояние файла.'));
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    expect(await screen.findByText('Не удалось проверить состояние файла.')).toBeTruthy();
    expect((document.getElementById('task-completion-result') as HTMLTextAreaElement).value).toBe('Работа выполнена.');
    expect(screen.getByTitle('результат.pdf')).toBeTruthy();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
    apiMock.getTaskFileUploadStates.mockResolvedValue([{ uploadKey: 'pending-key', status: 'uploaded', fileId: 601 }]);
    apiMock.getTaskJournalFiles.mockResolvedValue([{ id: 601, taskJournalItemId: 101, documentKey: 'doc-1', version: 1,
      originalFileName: 'результат.pdf', contentType: 'application/pdf', sizeBytes: 9, uploadedByName: 'Исполнитель', uploadedAt: todayAt(10), isLatestVersion: true }]);
    let committedSubmissions = 0;
    apiMock.updateTaskJournalStatus.mockImplementationOnce(async () => {
      committedSubmissions += 1;
      throw new Error('Потерян ответ после сохранения.');
    }).mockImplementationOnce(async (_id, status, result) => {
      expect(committedSubmissions).toBe(1);
      expect(status).toBe(targetStatus);
      expect(result).toBe('Работа выполнена.');
      return createTask({ status: targetStatus, result });
    });
    await waitFor(() => expect((screen.getAllByRole('button', { name: actionName }).at(-1)! as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Не удалось подтвердить сохранение результата задачи/)).toBeTruthy();
    expect((document.getElementById('task-completion-result') as HTMLTextAreaElement).value).toBe('Работа выполнена.');
    expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(1);
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((screen.getAllByRole('button', { name: actionName }).at(-1)! as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledTimes(2));
    expect(apiMock.updateTaskJournalStatus).toHaveBeenLastCalledWith(101, targetStatus, 'Работа выполнена.');
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
    expect(apiMock.getTaskCompletionRoute).not.toHaveBeenCalled();
    expect(committedSubmissions).toBe(1);
    cleanup();
  });

  it.each(['legacy', 'modern'] as const)('sends an executor result to approval from the %s read-only task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        result: '',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const submitButtons = within(card).getAllByRole('button', { name: 'Отправить на согласование' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    const resultFile = new File(['Итоговый документ'], 'результат.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByTestId('task-completion-file-input'), {
      target: { files: [resultFile] },
    });
    expect(screen.getByText('результат.pdf')).toBeTruthy();
    fireEvent.change(document.getElementById('task-completion-result')!, {
      target: { value: 'Работа выполнена, результат передан постановщику.' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отправить на согласование' }).at(-1)!);

    await waitFor(() => expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledWith(101, resultFile, undefined));
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledWith(
      101,
      'onApproval',
      'Работа выполнена, результат передан постановщику.',
    ));
    expect(apiMock.uploadTaskJournalFile.mock.invocationCallOrder[0])
      .toBeLessThan(apiMock.updateTaskJournalStatus.mock.invocationCallOrder[0]);
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.createTaskJournalDeadlineChangeRequest).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('offers approval submission instead of direct completion without personal access in the %s task card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([
      createTask({
        assigneeUserId: 7,
        assigneeName: 'Исполнитель',
        authorUserId: 8,
        authorName: 'Постановщик',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: [] } });

    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(card).queryByRole('button', { name: 'Завершить' })).toBeNull();
    expect(within(card).getAllByRole('button', { name: 'Отправить на согласование' }).length).toBeGreaterThan(0);
    expect(within(card).getByText('Что делать с задачей')).toBeTruthy();
    expect(within(card).getByTestId('task-executor-attach-file')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Работа выполнена — отправить на согласование' })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Написать комментарий' }));
    await waitFor(() => expect(document.activeElement?.tagName).toBe('TEXTAREA'));
    expect(within(card).getAllByPlaceholderText(/комментарий/i).length).toBeGreaterThan(0);
  });
});
