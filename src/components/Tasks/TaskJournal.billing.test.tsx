import { setupTaskJournalTests, apiMock, toastMock, dialogMock, authState, permissionsState, todayAt, createTask, renderJournal, openFirstTaskForEdit, openNewTaskFormAsGlobalInternal } from './TaskJournal.test-support';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskJournal } from './TaskJournal';
import { ApiHttpFailure } from '../../services/api';
import type { TaskJournalItem } from '../../utils/taskJournalStore';

function reconciliationInvoicePage<T>(items: T[], page = 1, total = items.length) {
  return { items, total, page, pageSize: 25 };
}

describe('TaskJournal', () => {
  setupTaskJournalTests();
  beforeEach(() => {
    apiMock.bulkLinkTaskBillingInvoice.mockReset();
    apiMock.bulkUpdateTaskJournalItems.mockReset();
    dialogMock.confirm.mockReset().mockResolvedValue(true);
  });

  it.each(['legacy', 'modern'] as const)('changes the billing decision from the %s task card', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: 'unbilled' });
    await renderJournal([task], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая / внутренняя' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' }));

    await waitFor(() => expect(apiMock.updateTaskBillingClassification).toHaveBeenCalledWith(task.id, 'internal', null, { expectedUpdatedAt: task.updatedAt ?? null }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Учёт задачи и счёт' })).toBeNull());
  });

  it.each((['legacy', 'modern'] as const).flatMap((cardMode) => (['Fixed', 'Actual'] as const).map((billingMode) => [cardMode, billingMode] as const)))('preserves the %s card contract snapshot for explicit future-only %s classification and retains an unsaved title', async (taskCardWindowMode, billingMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: billingMode === 'Fixed' ? 'fixed' : 'unbilled',
      billingContractId: 301, billingContractNumber: 'SYNTHETIC-301', billingMode, updatedAt: '2026-10-24T01:02:03.1234567Z' });
    apiMock.updateTaskBillingClassification.mockResolvedValueOnce({ ...task, clientBillingClassification: 'internal', billingStatus: 'internal' });
    await renderJournal([task], { settings: { taskCardWindowMode, contractTaskBillingMode: 'allowFutureClassification' } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.change(within(card).getByTestId('task-title-input'), { target: { value: 'Несохранённое название договорной задачи' } });
    apiMock.getTaskBillingContext.mockClear();
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    expect(apiMock.getTaskBillingContext).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('combobox', { name: 'Договор для оплаты задачи' })).toBeNull();
    expect(within(dialog).getByText(/Договор №SYNTHETIC-301/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая / внутренняя' }));
    const save = within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ }));
    fireEvent.click(save);
    await waitFor(() => expect(apiMock.updateTaskBillingClassification).toHaveBeenCalledExactlyOnceWith(task.id, 'internal', 301,
      { expectedUpdatedAt: '2026-10-24T01:02:03.1234567Z', allowContractClassification: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Учёт задачи и счёт' })).toBeNull());
    expect((within(card).getByTestId('task-title-input') as HTMLInputElement).value).toBe('Несохранённое название договорной задачи');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.linkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('keeps a grandfathered contract intact when future-only editing is disabled in the %s card', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'internal', billingStatus: 'internal', billingContractId: 301, billingContractNumber: 'SYNTHETIC-301', billingMode: 'Fixed' });
    await renderJournal([task], { settings: { taskCardWindowMode, contractTaskBillingMode: 'retainContractTasks' } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    expect(within(dialog).getByText(/Изменение договорных задач запрещено настройкой/)).toBeTruthy();
    expect(within(dialog).queryByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Платная' }));
    expect((within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' }) as HTMLButtonElement).disabled).toBe(true);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Договор №SYNTHETIC-301/)).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('rechecks admin policy before the %s card submits a contract decision', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: 'fixed', billingContractId: 301, billingMode: 'Fixed' });
    await renderJournal([task], { settings: { taskCardWindowMode, contractTaskBillingMode: 'allowFutureClassification' } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая / внутренняя' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ }));
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ contractTaskBillingMode: 'retainContractTasks' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' }));
    await within(dialog).findByText(/Изменение договорных задач отключено в настройках/);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ })).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('does not apply a pending contract decision to another actor in the %s card', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: 'fixed', billingContractId: 301, billingMode: 'Fixed' });
    const view = await renderJournal([task], { settings: { taskCardWindowMode, contractTaskBillingMode: 'allowFutureClassification' } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая / внутренняя' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ }));
    let finish!: (value: TaskJournalItem) => void;
    apiMock.updateTaskBillingClassification.mockImplementationOnce(() => new Promise<TaskJournalItem>((resolve) => { finish = resolve; }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' }));
    await waitFor(() => expect(apiMock.updateTaskBillingClassification).toHaveBeenCalledTimes(1));
    toastMock.success.mockClear();
    authState.user = { ...authState.user, id: 8 };
    view.rerender(<TaskJournal />);
    await act(async () => { finish({ ...task, clientBillingClassification: 'internal', billingStatus: 'internal' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Учёт задачи обновлён.', 'Журнал задач');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('links an earlier invoice from the %s task card only after confirmation', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: 'unbilled' });
    apiMock.getTaskBillingInvoices.mockResolvedValue([{ id: 901, number: 'INV-901', date: todayAt(9), amount: 4200, workflowStatus: 'Draft' }]);
    await renderJournal([task], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    await waitFor(() => expect(apiMock.getTaskBillingInvoices).toHaveBeenCalledWith(task.id));
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Ранее выставленный счёт/ }));
    fireEvent.click(screen.getByRole('option', { name: /INV-901/ }));
    const linkButton = within(dialog).getByRole('button', { name: 'Привязать счёт' });
    expect((linkButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Подтверждаю, что работа по задаче/ }));
    fireEvent.click(linkButton);

    await waitFor(() => expect(apiMock.linkTaskBillingInvoice).toHaveBeenCalledWith(task.id, 901, true));
  });

  it('shows court hearing and meeting types in filters and the task form', async () => {
    await renderJournal([
      createTask({ title: 'Заседание по делу', type: 'courtHearing' }),
      createTask({ id: 102, title: 'Встреча с клиентом', type: 'meeting' }),
    ], { waitForTitle: 'Заседание по делу' });

    expect(screen.getAllByText('Суд. заседание').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Встреча').length).toBeGreaterThan(0);

    const typeFilterSelect = screen.getByLabelText('Тип задачи') as HTMLSelectElement;
    expect(Array.from(typeFilterSelect.options).map((option) => option.textContent)).toEqual(expect.arrayContaining([
      'Суд. заседание',
      'Встреча',
    ]));

    await openNewTaskFormAsGlobalInternal();

    const formTypeSelect = Array.from(document.querySelectorAll('select'))
      .find((select) => (
        Array.from(select.options).some((option) => option.value === 'courtHearing') &&
        !Array.from(select.options).some((option) => option.value === 'all')
      ));

    expect(formTypeSelect).toBeTruthy();
    expect(Array.from(formTypeSelect!.options).map((option) => option.textContent)).toEqual(expect.arrayContaining([
      'Суд. заседание',
      'Встреча',
    ]));

    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Подготовиться к заседанию' } });
    fireEvent.change(formTypeSelect!, { target: { value: 'courtHearing' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Подготовиться к заседанию',
      type: 'courtHearing',
    }));
  });

  it('warns about a fixed-price contract before creating a client task', async () => {
    apiMock.getTaskBillingContext.mockResolvedValueOnce({
      clientId: 10,
      legalEntityId: null,
      clientCaseId: 100,
      contracts: [{ id: 601, number: 'FIX-26', title: 'Абонентское обслуживание', billingMode: 'Fixed', status: 'Concluded' }],
    });
    await renderJournal([], { waitForTitle: null });

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Клиент' }));
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));
    fireEvent.change(screen.getByTestId('task-billing-wizard-case'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить договор' }));

    expect(await screen.findByText('Договор с фиксированной оплатой')).toBeTruthy();
    expect(screen.getByText(/следите за объёмом услуг/i)).toBeTruthy();
    expect(screen.getByTestId('task-billing-create-wizard').classList.contains('pp-task-billing-wizard')).toBe(true);
    expect(screen.getByTestId('task-billing-context').textContent).toContain('Иванов Иван Иванович');
    expect(screen.getByTestId('task-billing-context').textContent).toContain('БАНКРОТСТВО');
    expect(screen.getByTestId('task-billing-notice').classList.contains('pp-task-billing-notice-special')).toBe(true);
    expect(screen.getByRole('button', { name: /Клиентская задача/ }).classList.contains('pp-task-billing-choice-special')).toBe(true);
    expect(screen.getByRole('button', { name: /^Внутренняя задача/ }).classList.contains('pp-task-billing-choice-neutral')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Клиентская задача/ }));

    expect(await screen.findByText('Клиентская задача в рамках договора с фиксированной оплатой.')).toBeTruthy();
  });

  it('treats a new client task without a contract as billable', async () => {
    apiMock.getTaskBillingContext.mockResolvedValueOnce({
      clientId: 10,
      legalEntityId: null,
      clientCaseId: 100,
      contracts: [],
    });
    await renderJournal([], { waitForTitle: null });

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Клиент' }));
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));
    fireEvent.change(screen.getByTestId('task-billing-wizard-case'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить договор' }));

    expect(await screen.findByText('По делу нет договора — задача платная')).toBeTruthy();
    expect(screen.getByText(/попадёт в контроль выставления счёта/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Платная задача без договора/ }));

    await screen.findByRole('heading', { name: 'Новая задача' });
    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Платная работа без договора' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10,
      clientCaseId: 100,
      clientBillingClassification: 'billable',
      title: 'Платная работа без договора',
    }));
    expect(apiMock.createTaskJournalItem.mock.calls[0][0]).not.toHaveProperty('billingContractId');
  });

  it.each([
    ['legacy', 'done', false], ['modern', 'done', false],
    ['legacy', 'onApproval', false], ['modern', 'onApproval', false],
    ['legacy', 'onApproval', true], ['modern', 'onApproval', true],
  ] as const)('retains the result after status-save failure in the %s card for %s (editable: %s) without uploading twice', async (taskCardWindowMode, targetStatus, editable) => {
    authState.isAdmin = editable;
    authState.user = { id: 7, fullName: 'Исполнитель', email: 'assignee@example.com' };
    await renderJournal([createTask({ assigneeUserId: 7, authorUserId: 8, result: '',
      participants: [{ userId: 7, role: 'assignee', displayName: 'Исполнитель', approvalStatus: 'pending' }] })],
      { settings: { taskCardWindowMode, executorCompletionAllowedUserIds: targetStatus === 'done' ? [7] : [] } });
    if (editable) await openFirstTaskForEdit();
    else fireEvent.click(screen.getByTitle('Просмотр'));
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const actionName = targetStatus === 'done' ? 'Завершить задачу' : 'Отправить на согласование';
    fireEvent.click(within(card).getAllByRole('button', { name: targetStatus === 'done' ? 'Завершить' : actionName }).at(-1)!);
    await screen.findByRole('heading', { name: 'Добавить результат по задаче' });
    const file = new File(['Результат'], 'итог.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('task-completion-file-input'), { target: { files: [file] } });
    fireEvent.change(document.getElementById('task-completion-result')!, { target: { value: 'Результат не должен исчезнуть.' } });
    const saveRequest = editable ? apiMock.updateTaskJournalItem : apiMock.updateTaskJournalStatus;
    saveRequest.mockRejectedValueOnce(new Error('Сохранение статуса недоступно.'));
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    expect(await screen.findByText(/Не удалось подтвердить сохранение результата задачи/)).toBeTruthy();
    expect(saveRequest).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Добавить результат по задаче' })).toBeTruthy();
    expect((document.getElementById('task-completion-result') as HTMLTextAreaElement).value).toBe('Результат не должен исчезнуть.');
    expect(screen.getByTitle('итог.txt')).toBeTruthy();
    const savedFile = await apiMock.uploadTaskJournalFile.mock.results.at(-1)!.value;
    apiMock.getTaskJournalFiles.mockResolvedValue([savedFile]);
    fireEvent.click(screen.getAllByRole('button', { name: actionName }).at(-1)!);
    await waitFor(() => expect(saveRequest).toHaveBeenCalledTimes(2));
    expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledTimes(1);
  });

  it.each([
    { taskCardWindowMode: 'legacy' as const, legalEntity: false, caseId: null },
    { taskCardWindowMode: 'modern' as const, legalEntity: false, caseId: '100' },
    { taskCardWindowMode: 'legacy' as const, legalEntity: true, caseId: null },
    { taskCardWindowMode: 'modern' as const, legalEntity: true, caseId: '200' },
  ])('creates an unpaid counterparty task without a contract check in the $taskCardWindowMode card', async ({ taskCardWindowMode, legalEntity, caseId }) => {
    await renderJournal([], {
      waitForTitle: null,
      settings: { taskCardWindowMode },
    });

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });

    const unpaidButton = screen.getByRole('button', { name: 'Неоплачиваемая задача' }) as HTMLButtonElement;
    expect(unpaidButton.disabled).toBe(true);

    fireEvent.focus(screen.getByRole('combobox', { name: 'Клиент' }));
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', {
      name: legalEntity ? /ООО Ромашка/ : /Иванов Иван Иванович/,
    }));
    if (caseId) {
      fireEvent.change(screen.getByTestId('task-billing-wizard-case'), { target: { value: caseId } });
    }

    expect(unpaidButton.disabled).toBe(false);
    fireEvent.click(unpaidButton);

    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).getByText('Общая задача без контрагента')).toBeTruthy();
    expect(screen.getByText(taskCardWindowMode === 'modern'
      ? 'НЕОПЛАЧИВАЕМАЯ · НЕ ДЛЯ СЧЁТА'
      : 'Неоплачиваемая задача: привязана к контрагенту, но не будет учитываться при выставлении счёта.')).toBeTruthy();
    fireEvent.change(within(card).getByTestId('task-title-input'), { target: { value: 'Бесплатная работа по клиенту' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Создать задачу' }));

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.getTaskBillingContext).not.toHaveBeenCalled();
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      isInternal: false,
      clientId: legalEntity ? null : 10,
      legalEntityId: legalEntity ? 20 : null,
      clientCaseId: caseId ? Number(caseId) : null,
      clientBillingClassification: 'internal',
      title: 'Бесплатная работа по клиенту',
    }));
    expect(apiMock.createTaskJournalItem.mock.calls[0][0]).not.toHaveProperty('billingContractId');
  });

  it('keeps payment analysis out of the ordinary task journal', async () => {
    await renderJournal([createTask({ id: 301, billingStatus: 'unbilled' })]);
    expect(screen.queryByTestId('task-unbilled-reminder')).toBeNull();
    expect(screen.getByTestId('task-view-controls')).toBeTruthy();
  });

  it('explains an empty accounting queue without inventing counts', async () => {
    await renderJournal([], { billingAnalysisMode: true, waitForTitle: null });
    expect(await screen.findByText('Нет задач для анализа оплаты по текущим фильтрам.')).toBeTruthy();
    expect(screen.queryByTestId('task-unbilled-reminder')).toBeNull();
  });

  it('keeps accounting queue filters separate from journal preferences', async () => {
    const key = 'pp.task_journal.filters.v1.user:7';
    const original = JSON.stringify({ quickFilter: 'all', viewMode: 'list', periodMode: 'all', search: 'личный поиск' });
    window.localStorage.setItem(key, original);
    await renderJournal([createTask({ id: 301, billingStatus: 'unbilled' })], { billingAnalysisMode: true });
    fireEvent.click(within(screen.getByTestId('task-unbilled-reminder')).getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({ billingStatus: 'unbilled' }), expect.anything()));
    expect(window.localStorage.getItem(key)).toBe(original);
    expect(window.localStorage.getItem('pp.task_journal.filters.v1.billing.user:7')).toBeTruthy();
  });

  it.each(['unbilled', 'unbilledWithoutClient'] as const)('opens the counted tasks for the selected dates (%s)', async filter => {
    await renderJournal([
      createTask({ id: 301, title: 'Работа клиента в периоде', status: 'done', billingStatus: 'unbilled', dueAt: '2026-11-10T10:00:00Z' }),
      createTask({ id: 302, title: 'Работа без клиента в периоде', clientId: null, legalEntityId: null,
        status: 'done', billingStatus: 'unbilled', dueAt: '2026-11-10T10:00:00Z' }),
      createTask({ id: 303, title: 'Работа вне периода', clientId: null, legalEntityId: null,
        billingStatus: 'unbilled', dueAt: '2026-11-02T10:00:00Z' }),
    ], { billingAnalysisMode: true, waitForTitle: null });
    const dateFrom = await screen.findByTestId('task-date-from-filter');
    const dateTo = screen.getByTestId('task-date-to-filter');
    fireEvent.change(dateFrom, { target: { value: '2026-11-10' } });
    fireEvent.change(dateTo, { target: { value: '2026-11-12' } });
    const counter = await screen.findByRole('button', { name: '2 задачи без счёта: 1 задача у 1 клиента, 1 задача без клиента' });
    const request = apiMock.getTaskJournalSummary.mock.lastCall?.[0];
    expect(request?.from).toBeTruthy();
    expect(request?.to).toBeTruthy();
    fireEvent.click(filter === 'unbilled' ? counter : screen.getByRole('button', { name: 'Показать задачи без клиента' }));
    await screen.findByText('Работа без клиента в периоде');
    expect(screen.queryByText('Работа вне периода')).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({
      billingStatus: filter, status: 'all', from: request?.from, to: request?.to,
    }), expect.anything());
    expect(dateFrom).toHaveProperty('value', '2026-11-10');
    expect(dateTo).toHaveProperty('value', '2026-11-12');
  });

  it.each(['none', 'today'] as const)('preserves the effective weekly scope of the billing count with metric %s', async metricFilter => {
    window.localStorage.setItem('pp.task_journal.filters.v1.billing.user:7',
      JSON.stringify({ viewMode: 'list', periodMode: 'week', metricFilter }));
    await renderJournal([createTask({ billingStatus: 'unbilled', dueAt: todayAt(11) })],
      { billingAnalysisMode: true, waitForTitle: null });
    const counter = await screen.findByRole('button', { name: '1 задача без счёта у 1 клиента' });
    const request = apiMock.getTaskJournalSummary.mock.lastCall?.[0];
    expect(request?.from).toEqual(metricFilter === 'none' ? expect.any(String) : undefined);
    expect(request?.to).toEqual(metricFilter === 'none' ? expect.any(String) : undefined);
    fireEvent.click(counter);
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({
      billingStatus: 'unbilled', status: 'all', metric: undefined, from: request?.from, to: request?.to,
    }), expect.anything()));
  });

  it('shows unbilled work, distinct clients and unassigned tasks in one filter', async () => {
    await renderJournal([
      createTask({ id: 301, clientId: 10, billingStatus: 'unbilled' }),
      createTask({ id: 302, clientId: 10, billingStatus: 'unbilled' }),
      createTask({ id: 303, title: 'Работа юридического лица', clientId: null, legalEntityId: 20, billingStatus: 'unbilled' }),
      createTask({ id: 304, billingStatus: 'fixed' }),
      createTask({ id: 305, billingStatus: 'internal' }),
      createTask({ id: 306, billingStatus: 'invoiced' }),
      createTask({ id: 307, billingStatus: 'legacy' }),
      createTask({ id: 308, title: 'Завершённая работа без клиента', clientId: null, legalEntityId: null, billingStatus: 'unbilled', status: 'done' }),
    ], { billingAnalysisMode: true });

    const analysis = await screen.findByTestId('task-unbilled-reminder');
    expect(within(analysis).getByText('По фиксированному договору: 1')).toBeTruthy();
    expect(within(analysis).getByText('Неоплачиваемые: 1')).toBeTruthy();
    expect(within(analysis).getByText('Уже включены в счёт: 1')).toBeTruthy();
    expect(within(analysis).getByText('Нужно распределить: 1')).toBeTruthy();
    fireEvent.click(within(analysis).getByRole('button', { name: '4 задачи без счёта: 3 задачи у 2 клиентов, 1 задача без клиента' }));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'unbilled', sortBy: 'counterparty', sortDir: 'asc' }),
      expect.anything(),
    ));
    expect(within(analysis).getByText(/Категория открыта в таблице ниже/i)).toBeTruthy();
    await screen.findByText('Работа юридического лица');
    fireEvent.click(within(analysis).getByRole('button', { name: 'Показать задачи без клиента' }));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'unbilledWithoutClient', status: 'all' }), expect.anything(),
    ));
    await waitFor(() => expect(screen.queryByText('Работа юридического лица')).toBeNull());
    expect(screen.getByText('Завершённая работа без клиента')).toBeTruthy();
    fireEvent.click(within(analysis).getByRole('button', { name: 'Снять отбор по клиенту' }));
    await screen.findByText('Работа юридического лица');
  });

  it('keeps completed reconciled tasks visible in their billing categories', async () => {
    const linked = createTask({ id: 340, title: 'Завершённая задача со счётом', status: 'done', billingStatus: 'invoiced' });
    const internal = createTask({ id: 341, title: 'Завершённая внутренняя задача', status: 'done', billingStatus: 'internal' });
    await renderJournal([linked, internal], { billingAnalysisMode: true, waitForTitle: null });
    const analysis = within(await screen.findByTestId('task-unbilled-reminder'));
    fireEvent.click(analysis.getByRole('button', { name: 'Уже включены в счёт: 1' }));
    expect(await screen.findByText(linked.title)).toBeTruthy();
    expect(screen.queryByText(internal.title)).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'invoiced', status: 'all' }), expect.anything());
    fireEvent.click(analysis.getByRole('button', { name: 'Неоплачиваемые: 1' }));
    expect(await screen.findByText(internal.title)).toBeTruthy();
    expect(screen.queryByText(linked.title)).toBeNull();
  });

  it('opens reconciliation for a counterparty selected in the search without selecting a task', async () => {
    const task = createTask({ id: 340, title: 'Работа по делу Иванова', billingStatus: 'unbilled', status: 'done' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([task], { billingAnalysisMode: true, waitForTitle: null });
    const search = screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' });
    fireEvent.change(search, { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Сверка по клиенту' });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(task.title)).toBeTruthy();
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledWith(expect.objectContaining({ clientId: task.clientId, clientRole: 'counterparty' }), expect.anything());
  });

  it('reviews changes to a selected task outside the first reconciliation page before preparing an invoice', async () => {
    const selected = createTask({ id: 340, title: 'Работа с другой страницы', billingStatus: 'unbilled' });
    const firstPageTask = createTask({ ...selected, id: 341, title: 'Работа на первой странице сверки' });
    const onCreateInvoiceDraft = vi.fn();
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([selected, firstPageTask], { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(screen.getByRole('button', { name: '2 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа с другой страницы' }));
    const firstPage = [firstPageTask, ...Array.from({ length: 99 }, (_, index) =>
      createTask({ ...firstPageTask, id: 342 + index, title: `Работа ${index + 2}` }))];
    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    let selectedSnapshot = selected;
    apiMock.getTaskJournalItems.mockImplementation(async (...args) => args[0]?.taskIds
      ? { items: [selectedSnapshot], total: 1, page: 1, pageSize: 1 }
      : args[0]?.clientId === selected.clientId && args[0]?.billingStatus === 'unbilled'
        ? { items: firstPage, total: 101, page: 1, pageSize: 100 }
        : readTasks(...args));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Выбрано задач: 1')).toBeTruthy();
    expect(await dialog.findByRole('checkbox', { name: /Работа на первой странице сверки/ })).toHaveProperty('checked', false);
    fireEvent.click(dialog.getByText('Выбрано на других страницах (1)'));
    expect(dialog.getByRole('button', { name: 'Снять отметку с задачи №340' })).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      taskIds: [340], clientId: selected.clientId, billingStatus: 'unbilled',
    }), expect.anything());

    selectedSnapshot = { ...selected, title: 'Уточнённая работа с другой страницы', updatedAt: '2026-11-16T08:15:00Z' };
    const prepare = dialog.getByRole('button', { name: 'Подготовить новый счёт' });
    fireEvent.click(prepare);
    const details = (await dialog.findByText('Какие задачи изменились (1)')).closest('details')!;
    details.open = true;
    expect(within(details).getByRole('link', { name: /№340/ }).getAttribute('href')).toBe('/tasks/340');
    expect(within(details).getByText(/Уточнённая работа с другой страницы.*Ручная отметка сохранена\./)).toBeTruthy();
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();

    await waitFor(() => expect(prepare).toHaveProperty('disabled', false));
    fireEvent.click(prepare);
    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      billingTaskIds: [340], expectedBillingTaskUpdatedAtById: { 340: selectedSnapshot.updatedAt },
    })));
  });

  it('revalidates the original invoice selection on returning to client reconciliation', async () => {
    const billed = createTask({ id: 340, title: 'Работа уже в счёте', billingStatus: 'invoiced', billingInvoiceId: 988 });
    const remaining = createTask({ id: 341, title: 'Оставшаяся работа', billingStatus: 'unbilled' });
    const handled = vi.fn();
    const onCreateInvoiceDraft = vi.fn();
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([billed, remaining], {
      billingAnalysisMode: true,
      invoiceTaskReviewRequest: { key: 9, review: { taskIds: [340, 341], clientId: remaining.clientId ?? null, legalEntityId: null } },
      onInvoiceTaskReviewHandled: handled,
      onCreateInvoiceDraft,
    });

    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialog.getByRole('checkbox', { name: /Оставшаяся работа/ })).toHaveProperty('checked', true);
    expect(dialog.getByText(/Не удалось перенести задачи, которых больше нет в сверке: 1/)).toBeTruthy();
    expect(handled).toHaveBeenCalledWith(9);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      taskIds: [340, 341], clientId: remaining.clientId, billingStatus: 'unbilled',
    }), expect.anything());
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
  });

  it.each(['invoiced', 'unavailable', 'unchecked', 'internal', 'fixed', 'cancelled', 'no case', 'other contract'] as const)('rechecks selected tasks before opening an invoice draft (%s)', async state => {
    const onCreateInvoiceDraft = vi.fn();
    const contract = state === 'other contract' ? { billingContractId: 501, billingContractNumber: 'А-501' } : {};
    const billed = createTask({ id: 340, title: 'Работа из исходного выбора', billingStatus: 'unbilled', ...contract });
    const remaining = createTask({ id: 341, title: 'Работа без счёта', billingStatus: 'unbilled', ...contract });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([billed, remaining], { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(await screen.findByRole('button', { name: '2 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${billed.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await dialog.findByText('Выбрано задач: 1');
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Работа без счёта/ }));
    if (state === 'other contract') {
      fireEvent.click(dialog.getByRole('button', { name: 'Только договор №А-501' }));
      await waitFor(() => expect(dialog.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', false));
    }
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();

    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Сверка временно недоступна.'));
    fireEvent.click(dialog.getByRole('button', { name: 'Подготовить новый счёт' }));
    expect(await dialog.findByText('Сверка временно недоступна.')).toBeTruthy();
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();

    const fresh = { ...remaining, title: 'Уточнённая работа без счёта' };
    const updated = {
      invoiced: [{ ...billed, billingStatus: 'invoiced', billingInvoiceId: 988 }],
      unavailable: [],
      unchecked: [],
      internal: [{ ...billed, billingStatus: 'internal', clientBillingClassification: 'internal', billingMode: 'Fixed' }],
      fixed: [{ ...billed, billingStatus: 'fixed', billingMode: 'Fixed' }],
      cancelled: [{ ...billed, status: 'cancelled' }],
      'no case': [{ ...billed, clientCaseId: null }],
      'other contract': [{ ...billed, billingContractId: 502 }],
    }[state];
    apiMock.getTaskJournalItems.mockImplementation(async params => {
      const checkingRemoved = params?.taskIds?.length === 1 && params.taskIds[0] === billed.id;
      if (checkingRemoved && state === 'unchecked') throw new Error('Причина временно недоступна.');
      const items = checkingRemoved ? updated : [fresh];
      return { items, total: items.length, page: 1, pageSize: params?.pageSize ?? 100 };
    });
    apiMock.getInvoice.mockResolvedValue({ id: 988, number: 'СВ-988', type: 'Income', clientId: billed.clientId });
    fireEvent.click(dialog.getByRole('button', { name: 'Подготовить новый счёт' }));
    expect(await dialog.findByText(/Для нового счёта больше не подходят задачи: 1/)).toBeTruthy();
    const details = dialog.getByText('Какие задачи изменились (2)').closest('details')!;
    details.open = true;
    expect(dialog.getByText('Обновлены задачи с ручными отметками: 1.')).toBeTruthy();
    const retained = within(details).getByRole('link', { name: /№341/ }).closest('li')!;
    expect(retained.textContent).toContain(`${fresh.title}. Данные обновлены. Ручная отметка сохранена.`);
    expect(retained.textContent).not.toContain('Отметка снята');
    expect(apiMock.getInvoice).not.toHaveBeenCalled();
    if (state === 'invoiced') {
      expect(within(details).getByText(/Работа уже привязана к счёту\. Отметка снята\./)).toBeTruthy();
      fireEvent.click(within(details).getByRole('button', { name: 'Проверить доступ к счёту' }));
      expect((await within(details).findByRole('link', { name: 'Открыть счёт №СВ-988' })).getAttribute('href')).toBe('/invoices/988');
    } else if (state === 'unavailable' || state === 'unchecked') {
      expect(within(details).getByText(state === 'unchecked'
        ? /№340.*Задача выбыла из сверки. Причину уточнить не удалось/
        : /№340.*Задача больше недоступна для сверки/)).toBeTruthy();
      expect(within(details).queryByRole('link', { name: /№340/ })).toBeNull();
    } else {
      const reason = {
        internal: 'Внутренняя задача.',
        fixed: 'Учтена в фиксированной стоимости договора.',
        cancelled: 'Задача отменена.',
        'no case': 'У задачи не указано дело.',
        'other contract': 'Задача больше не относится к выбранному договору.',
      }[state];
      expect(within(details).getByText(text => text.includes(reason))).toBeTruthy();
      expect(within(details).getByRole('link', { name: /№340/ }).getAttribute('href')).toBe('/tasks/340');
      expect(within(details).queryByRole('button', { name: 'Проверить доступ к счёту' })).toBeNull();
    }
    expect(await dialog.findByRole('checkbox', { name: /Уточнённая работа без счёта/ })).toHaveProperty('checked', true);
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Подготовить новый счёт' }));
    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      billingTaskIds: [341], expectedBillingTaskUpdatedAtById: { 341: fresh.updatedAt ?? null },
      lineItems: [expect.objectContaining({ name: expect.stringContaining(fresh.title) })],
    })));
  });

  it.each([
    ['contractual', 'invoice'], ['versionConflict', 'invoice'], ['contractual', 'payment'],
  ] as const)('opens contract reconciliation after %s and checks the fresh %s on return', async (reason, laterState) => {
    const task = createTask({ id: 341, title: 'Работа для сверки договора', billingStatus: 'unbilled',
      billingContractId: 501, billingContractNumber: 'А-501', billingMode: 'Actual', updatedAt: '2026-10-24T02:03:04.7654321Z' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([task], { billingAnalysisMode: true, settings: { contractTaskBillingMode: 'retainContractTasks' } });
    const skipped = reason === 'contractual';
    apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({ requested: 1, updated: 0, unchanged: 0,
      skipped: skipped ? 1 : 0, conflicted: skipped ? 0 : 1,
      items: [{ id: task.id, outcome: skipped ? 'skipped' : 'conflict', reason, updatedAt: task.updatedAt }] });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    const bulk = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    const submit = bulk.getByRole('button', { name: 'Изменить учёт' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    apiMock.getTaskJournalItem.mockResolvedValueOnce({ ...task, updatedAt: '2026-10-24T02:04:00.0000001Z' });
    const initialRefresh = await bulk.findByRole('button', { name: 'Обновить оставшиеся задачи' });
    if (!skipped) expect(bulk.queryByRole('button', { name: 'Сверить задачи и счета по договору' })).toBeNull();
    await waitFor(() => expect(initialRefresh).toHaveProperty('disabled', false));
    fireEvent.click(initialRefresh);
    expect(await bulk.findByText(/^После обновления\./)).toBeTruthy();
    expect(bulk.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    fireEvent.click(await bulk.findByRole('button', { name: 'Сверить задачи и счета по договору' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(screen.queryByRole('dialog', { name: 'Массовая смена учёта задач' })).toBeNull();
    await reconciliation.findByText('Выбрано задач: 1');
    expect(reconciliation.getByRole('heading', { name: 'Счета договора №А-501' })).toBeTruthy();
    await waitFor(() => expect(apiMock.getInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ contractId: 501, clientId: task.clientId }), expect.anything(),
    ));
    fireEvent.click(reconciliation.getByRole('button', { name: 'Закрыть' }));
    fireEvent.click(screen.getByRole('button', { name: 'Открыть зафиксированный учёт задач' }));
    const returned = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    expect(returned.getByText(skipped ? /Пропущено: 1/ : /Конфликтов: 1/)).toBeTruthy();
    expect(returned.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    apiMock.getTaskJournalItem.mockResolvedValueOnce({ ...task, ...(laterState === 'invoice'
      ? { billingStatus: 'invoiced' as const, billingInvoiceId: 87 } : { contractorPaymentId: 81 }),
    updatedAt: '2026-10-24T03:04:05.1111111Z' });
    const refresh = returned.getByRole('button', { name: 'Обновить оставшиеся задачи' });
    await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
    fireEvent.click(refresh);
    const link = await returned.findByRole('link', { name: laterState === 'invoice'
      ? 'Открыть связанный счёт в новой вкладке' : 'Открыть задачу в новой вкладке' });
    expect(link.getAttribute('href')).toBe(laterState === 'invoice' ? '/invoices/87' : '/tasks/341');
    expect(returned.queryByRole('button', { name: 'Сверить задачи и счета по договору' })).toBeNull();
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledOnce();
  });

  it('opens tasks and invoices for one selected contract and keeps marks when widening the invoice search', async () => {
    const first = createTask({ id: 341, title: 'Первая работа', billingStatus: 'unbilled', billingContractId: 101, billingContractNumber: 'А-101' });
    const second = createTask({ ...first, id: 342, title: 'Вторая работа', clientCaseId: 104 });
    const other = createTask({ ...first, id: 343, title: 'Работа по другому договору', billingContractId: 102 });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, second, other], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '3 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Первая работа' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Работа по другому договору' }));
    expect(screen.queryByRole('button', { name: 'Сверить договор' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Работа по другому договору' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Вторая работа' }));
    expect(screen.queryByRole('button', { name: 'Сверить дело' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сверить договор' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await dialog.findByText('Выбрано задач: 2');
    expect(dialog.getByRole('heading', { name: 'Счета договора №А-101' })).toBeTruthy();
    expect(dialog.queryByRole('checkbox', { name: /Работа по другому договору/ })).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      billingContractId: 101, clientId: first.clientId, clientCaseId: undefined, taskIds: [341, 342],
    }), expect.anything());
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: 101, caseId: undefined, clientId: first.clientId, activeOnly: true,
    }), expect.anything());

    fireEvent.click(dialog.getByRole('checkbox', { name: 'Искать среди всех счетов контрагента' }));
    await waitFor(() => expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: undefined, clientId: first.clientId,
    }), expect.anything()));
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Все договоры' })).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('opens the unbilled queue by counterparty without selecting tasks in the journal', async () => {
    const first = createTask({ id: 340, title: 'Задача Иванова', billingStatus: 'unbilled' });
    const organization = createTask({ ...first, id: 341, title: 'Задача организации', clientId: null,
      legalEntityId: 20, legalEntityName: 'ООО Ромашка', status: 'done' });
    const second = createTask({ ...organization, id: 342, title: 'Вторая задача организации' });
    const withoutOwner = createTask({ ...first, id: 343, title: 'Задача без клиента', clientId: null, legalEntityId: null });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, organization, second, withoutOwner], { billingAnalysisMode: true });
    const firstInQueue = await screen.findByRole('button', { name: 'Начать с первого в очереди: ООО Ромашка · 2' });
    expect(screen.getByRole('combobox', { name: 'Контрагенты с задачами без счёта' })).toBeTruthy();
    fireEvent.click(firstInQueue);
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(organization.title)).toBeTruthy();
    expect(dialog.getByText(second.title)).toBeTruthy();
    expect(dialog.queryByText(first.title)).toBeNull();
    expect(dialog.queryByText(withoutOwner.title)).toBeNull();
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(apiMock.getTaskJournalSummary).toHaveBeenCalledWith(
      expect.objectContaining({ includeUnbilledOwners: true }), expect.anything(),
    );
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: undefined, legalEntityId: 20, billingStatus: 'unbilled', page: 1 }), expect.anything(),
    );
  });

  it('resumes the last counterparty after reopening the queue while tasks are still unbilled', async () => {
    const first = createTask({ id: 340, title: 'Работа Иванова', billingStatus: 'unbilled' });
    const other = createTask({ ...first, id: 341, title: 'Работа организации', clientId: null,
      legalEntityId: 20, legalEntityName: 'ООО Ромашка', billingStatus: 'unbilled' });
    const tasks = [first, other, { ...other, id: 342, title: 'Вторая работа организации' }];
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    const journal = await renderJournal(tasks, { billingAnalysisMode: true });
    const picker = await screen.findByRole('combobox', { name: 'Контрагенты с задачами без счёта' });
    fireEvent.change(picker, { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович · 1' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(first.title)).toBeTruthy();
    fireEvent.click(dialog.getByRole('checkbox', { name: /Работа Иванова/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть' }));
    expect(await screen.findByRole('button', { name: /Продолжить сверку: Иванов/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Начать с первого в очереди: ООО Ромашка/ })).toBeTruthy();
    journal.unmount();

    const reopened = await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(await screen.findByRole('button', { name: /Продолжить сверку: Иванов/ }));
    const resumed = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await resumed.findByText(first.title)).toBeTruthy();
    expect(resumed.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    reopened.unmount();

    await renderJournal(tasks.slice(1), { billingAnalysisMode: true });
    expect(await screen.findByRole('button', { name: /Начать с первого в очереди: ООО Ромашка/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Продолжить сверку: Иванов/ })).toBeNull();
  });

  it('starts queue reconciliation with the journal filters and can widen the task list in place', async () => {
    const included = createTask({ id: 340, title: 'Проверка договора', billingStatus: 'unbilled', status: 'done' });
    const otherAssignee = createTask({ ...included, id: 341, title: 'Дополнение договора', assigneeUserId: 8 });
    const otherTitle = createTask({ ...included, id: 342, title: 'Подготовка заявления' });
    window.localStorage.setItem(`pp.task_journal.filters.v1.billing.user:${authState.user.id}`, JSON.stringify({
      viewMode: 'list', periodMode: 'all', statusFilter: 'active', assigneeFilter: '7', search: 'договора',
    }));
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([included, otherAssignee, otherTitle], { billingAnalysisMode: true, waitForTitle: null });
    const picker = await screen.findByRole('combobox', { name: 'Контрагенты с задачами без счёта' });
    fireEvent.change(picker, { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович · 1' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByRole('heading', { name: 'Платные задачи без счёта (1)' })).toBeTruthy();
    expect(dialog.getByText(included.title)).toBeTruthy();
    expect(dialog.queryByText(otherAssignee.title)).toBeNull();
    expect(dialog.queryByText(otherTitle.title)).toBeNull();
    const search = dialog.getByRole('searchbox', { name: 'Поиск задач клиента' });
    expect(search).toHaveProperty('value', 'договора');
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: included.clientId, search: 'договора', assigneeUserId: 7, billingStatus: 'unbilled',
    }), expect.anything());

    const invoiceReads = apiMock.getInvoices.mock.calls.length;
    fireEvent.click(dialog.getByRole('button', { name: 'Снять отбор журнала' }));
    expect(await dialog.findByText(otherAssignee.title)).toBeTruthy();
    expect(dialog.queryByText(otherTitle.title)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Сбросить поиск задач' }));
    expect(await dialog.findByText(otherTitle.title)).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
  });

  it.each([false, true])('moves to the next counterparty after the last task is linked and refreshes the queue (filtered: %s)', async filtered => {
    const first = createTask({ id: 340, title: 'Последняя работа Иванова', billingStatus: 'unbilled' });
    const next = createTask({ ...first, id: 341, title: 'Следующая работа организации',
      clientId: null, legalEntityId: 20, legalEntityName: 'ООО Ромашка' });
    const outsideFilter = createTask({ ...first, id: 342, title: 'Работа другого исполнителя', assigneeUserId: 8 });
    const tasks = filtered ? [first, next, outsideFilter] : [first, next];
    if (filtered) {
      window.localStorage.setItem(`pp.task_journal.filters.v1.billing.user:${authState.user.id}`, JSON.stringify({
        viewMode: 'list', periodMode: 'all', statusFilter: 'active', assigneeFilter: '7',
      }));
    }
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, clientCaseId: first.clientCaseId, description: 'Проверенный состав' };
    apiMock.getInvoices.mockImplementation(async params =>
      reconciliationInvoicePage(params?.clientId === first.clientId ? [invoice] : []));
    apiMock.getInvoice.mockResolvedValue(invoice);
    apiMock.bulkLinkTaskBillingInvoice.mockImplementation(async () => {
      tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
      return [tasks[0]];
    });
    await renderJournal(tasks, { billingAnalysisMode: true });
    const readSummary = apiMock.getTaskJournalSummary.getMockImplementation()!;
    let releaseSummary = () => {};
    const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
    apiMock.getTaskJournalSummary.mockImplementation(async (...args) => {
      if (tasks[0].billingStatus === 'invoiced') await summaryGate;
      return readSummary(...args);
    });
    const picker = await screen.findByRole('combobox', { name: 'Контрагенты с задачами без счёта' });
    fireEvent.change(picker, { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович · 1' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    const task = await dialog.findByRole('checkbox', { name: /Последняя работа Иванова/ });
    expect(dialog.queryByRole('button', { name: /Следующий контрагент/ })).toBeNull();
    fireEvent.click(task);
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText('Проверенный состав');
    fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));

    expect(await dialog.findByRole('region', { name: 'Итог последней привязки' })).toBeTruthy();
    const emptyMessage = filtered ? 'По текущему отбору задач без счёта нет.'
      : 'У этого контрагента нет доступных платных задач без счёта.';
    expect(await dialog.findByText(emptyMessage)).toBeTruthy();
    expect(screen.getByText('Обновляем очередь контрагентов…')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /Следующий контрагент/ })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Контрагенты с задачами без счёта' })).toBeNull();
    await act(async () => releaseSummary());
    const nextButton = await dialog.findByRole('button', { name: 'Следующий контрагент: ООО Ромашка · 1' });
    expect(Boolean(dialog.queryByRole('button', { name: 'Показать все задачи без счёта' }))).toBe(filtered);
    await screen.findByRole('button', { name: '1 задача без счёта у 1 клиента' });
    await waitFor(() => expect(nextButton).toHaveProperty('disabled', false));
    fireEvent.click(nextButton);
    const nextDialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await nextDialog.findByText(next.title)).toBeTruthy();
    expect(nextDialog.queryByText(first.title)).toBeNull();
    const nextRequest = apiMock.getTaskJournalItems.mock.calls.find(([params]) =>
      params?.legalEntityId === next.legalEntityId && params?.billingStatus === 'unbilled');
    expect(nextRequest).toBeDefined();
    expect(nextRequest?.[0].assigneeUserId).toBe(filtered ? 7 : undefined);
    expect(nextDialog.getByText('Выбрано задач: 0')).toBeTruthy();
    const receipt = nextDialog.getByText('Предыдущая привязка: Иванов Иван Иванович').closest('details')!;
    expect(receipt.open).toBe(false);
    receipt.open = true;
    expect(within(receipt).getByText('Счёт №СВ-987, задач: 1.')).toBeTruthy();
    const previousInvoice = within(receipt).getByRole('link', { name: 'Открыть предыдущий счёт в новой вкладке' });
    expect(previousInvoice).toHaveProperty('target', '_blank');
    expect(previousInvoice.getAttribute('href')).toBe('/invoices/987');
    expect(within(receipt).getByRole('link', { name: 'Открыть задачу №340 в новой вкладке' }).getAttribute('href')).toBe('/tasks/340');
    expect(nextDialog.queryByRole('region', { name: 'Итог последней привязки' })).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);

    fireEvent.click(nextDialog.getByRole('button', { name: 'Закрыть' }));
    const refreshedPicker = screen.getByRole('combobox', { name: 'Контрагенты с задачами без счёта' });
    fireEvent.change(refreshedPicker, { target: { value: 'Иванов' } });
    expect(screen.queryByRole('option', { name: /Иванов Иван Иванович/ })).toBeNull();
    fireEvent.change(refreshedPicker, { target: { value: 'Ромашка' } });
    fireEvent.click(await screen.findByRole('option', { name: 'ООО Ромашка · 1' }));
    const reopened = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(reopened.queryByText(/Предыдущая привязка/)).toBeNull();
  });

  it('keeps the previous reconciliation selection on cancel and clears it after confirming the counterparty change', async () => {
    const clientTask = createTask({ id: 340, title: 'Работа для Иванова', billingStatus: 'unbilled' });
    const legalTask = createTask({ id: 341, title: 'Работа для организации', clientId: null,
      legalEntityId: 20, legalEntityName: 'ООО Ромашка', billingStatus: 'unbilled' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([clientTask, legalTask], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '2 задачи без счёта у 2 клиентов' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для Иванова' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    let dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Выбрано задач: 1')).toBeTruthy();
    const picker = dialog.getByRole('combobox', { name: 'Перейти к другому контрагенту' });
    const pickOrganization = () => {
      fireEvent.change(picker, { target: { value: 'Ромашка' } });
      fireEvent.click(dialog.getByRole('option', { name: 'ООО Ромашка' }));
    };
    dialogMock.confirm.mockResolvedValueOnce(false);
    pickOrganization();
    expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Перейти к другому контрагенту?' }));
    await waitFor(() => expect((picker as HTMLInputElement).value).toBe(''));
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialog.getByText(clientTask.title)).toBeTruthy();
    expect(apiMock.getInvoices).not.toHaveBeenCalledWith(expect.objectContaining({ legalEntityId: 20 }), expect.anything());

    pickOrganization();
    await waitFor(() => {
      dialog = within(screen.getByRole('dialog', { name: 'Сверка по клиенту' }));
      expect(dialog.getByText(legalTask.title)).toBeTruthy();
    });
    expect(dialog.queryByText(clientTask.title)).toBeNull();
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      clientId: undefined, legalEntityId: 20, page: 1,
    }), expect.anything());
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each([
    [true, false, null], [true, true, null], [false, false, 'client'],
    [false, false, 'case'], [false, false, 'contract'], [false, false, 'case and contract'],
  ] as const)('keeps the open invoice and reports unresolved work after billing change (updated: %s, recovered: %s, moved: %s)', async (hasUpdates, recovered, moved) => {
    const task = createTask({ id: 340, title: 'Завершённая работа без счёта', billingStatus: 'unbilled', status: 'done' });
    const remaining = createTask({ ...task, id: 341, title: 'Работа для проверки', status: 'new' });
    const invoice = {
      id: 987, number: 'СЧ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending', clientId: task.clientId,
      lineItems: [{ id: 1, name: 'Работа из открытого счёта', quantity: 1, unit: 'шт', price: 1000 }],
    };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([task, remaining], { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await reconciliation.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СЧ-987/ }));
    await reconciliation.findByText('Работа из открытого счёта', { selector: 'li span' });
    const invoiceReads = apiMock.getInvoices.mock.calls.length;
    const invoiceDetailReads = apiMock.getInvoice.mock.calls.length;
    fireEvent.click(await reconciliation.findByRole('checkbox', { name: /Завершённая работа без счёта/ }));
    fireEvent.click(reconciliation.getByRole('checkbox', { name: /Работа для проверки/ }));
    fireEvent.click(reconciliation.getByRole('button', { name: 'Отметить как внутренние' }));
    const bulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
    expect(bulk.queryByRole('combobox')).toBeNull();
    expect(bulk.queryByRole('checkbox', { name: /договорные задачи/ })).toBeNull();
    const include = bulk.getByRole<HTMLInputElement>('checkbox', { name: /включить выбранные завершённые задачи/ });
    expect(include.checked).toBe(false);
    fireEvent.click(include);
    const updatedAt = '2026-10-24T02:03:04.7654321Z';
    apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({ requested: 2, updated: hasUpdates ? 1 : 0,
      unchanged: 0, skipped: hasUpdates ? 0 : 1, conflicted: 1,
      items: [
        hasUpdates ? { id: task.id, outcome: 'updated', reason: null, updatedAt }
          : { id: task.id, outcome: 'skipped', reason: 'notAvailable', updatedAt: null },
        { id: remaining.id, outcome: 'conflict', reason: 'versionConflict', updatedAt },
      ] });
    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    apiMock.getTaskJournalItems.mockImplementation(async (...args) => args[0]?.billingStatus === 'unbilled'
      ? { items: [{ ...remaining, updatedAt }], total: 1, page: 1, pageSize: args[0].pageSize ?? 50 } : readTasks(...args));
    const submit = bulk.getByRole<HTMLButtonElement>('button', { name: 'Отметить как внутренние' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await bulk.findByText(hasUpdates ? /Изменено: 1/ : /Изменено: 0/);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith({
      ids: [task.id, remaining.id], billingClassification: 'internal', includeCompleted: true,
      expectedUpdatedAtById: { [task.id]: task.updatedAt, [remaining.id]: remaining.updatedAt },
    });
    fireEvent.click(bulk.getByRole('button', { name: 'Закрыть' }));
    const expectedRemaining = hasUpdates ? 1 : 2;
    expect(await reconciliation.findByRole('heading', { name: 'Платные задачи без счёта (1)' })).toBeTruthy();
    expect(reconciliation.getByText(hasUpdates ? 'Отмечено как внутренние: 1. Требуют проверки: 1.'
      : 'Учёт выбранных задач не изменился. Требуют проверки: 2.')).toBeTruthy();
    const reasons = reconciliation.getByText(`Причины пропуска и конфликтов (${expectedRemaining})`).closest('details')!;
    expect(reasons.open).toBe(false);
    reasons.open = true;
    const reasonList = within(reasons).getByRole('list');
    expect(within(reasonList).getByText(/^Задача №341\. Задача изменилась/)).toBeTruthy();
    const taskLink = within(reasonList).getByRole('link', { name: 'Открыть задачу №341 в новой вкладке' });
    expect(taskLink.getAttribute('href')).toBe('/tasks/341');
    expect(taskLink.getAttribute('target')).toBe('_blank');
    if (hasUpdates) expect(within(reasonList).queryByText(/Задача №340/)).toBeNull();
    else {
      expect(within(reasonList).getByText('Задача №340. Задача недоступна.')).toBeTruthy();
      const reasonFilter = within(reasons).getByRole('combobox', { name: 'Показать причину' });
      expect(within(reasonFilter).getByRole('option', { name: /^Задача изменилась.*\(1\)$/ })).toBeTruthy();
      fireEvent.change(reasonFilter, { target: { value: 'versionConflict' } });
      expect(within(reasonList).queryByText(/Задача №340/)).toBeNull();
      expect(within(reasonList).getByText(/^Задача №341\. Задача изменилась/)).toBeTruthy();
      fireEvent.change(reasonFilter, { target: { value: '' } });
      expect(within(reasonList).getByText('Задача №340. Задача недоступна.')).toBeTruthy();
    }
    expect(within(reasonList).queryByRole('link', { name: 'Открыть задачу №340 в новой вкладке' })).toBeNull();
    await waitFor(() => expect(reconciliation.getByText('Выбрано задач: 1')).toBeTruthy());
    expect(reconciliation.queryByRole('checkbox', { name: /Завершённая работа без счёта/ })).toBeNull();
    expect(reconciliation.getByRole('checkbox', { name: /Работа для проверки/ })).toHaveProperty('checked', true);
    if (!hasUpdates) {
      expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
        taskIds: [task.id, remaining.id], billingStatus: 'unbilled',
      }), expect.anything());
    }
    expect(reconciliation.getByText('Работа из открытого счёта', { selector: 'li span' })).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(invoiceDetailReads);
    const resume = reconciliation.getByRole('button', { name: 'Продолжить смену учёта' });
    await waitFor(() => expect(resume).toHaveProperty('disabled', false));
    dialogMock.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      if (hasUpdates) {
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Сверка по клиенту' }), { key: 'Escape' });
      } else {
        fireEvent.click(reconciliation.getByRole('button', { name: 'Закрыть' }));
      }
    });
    expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Закрыть сверку до завершения смены учёта?', cancelLabel: 'Остаться в сверке',
    }));
    expect(reconciliation.getByRole('button', { name: 'Продолжить смену учёта' })).toBe(resume);
    fireEvent.click(reconciliation.getByRole('button', { name: 'Снять все отметки' }));
    fireEvent.click(resume);
    const reopened = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
    expect(reopened.getByText(hasUpdates ? /Изменено: 1/ : /Изменено: 0/)).toBeTruthy();
    expect(reopened.getByRole('button', { name: 'Обновить оставшиеся задачи' })).toBeTruthy();
    expect(reopened.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1);
    if (!hasUpdates) {
      const retryVersion = '2026-10-24T03:04:05.7654321Z';
      const newGroup = {
        ...(moved === 'case' || moved === 'case and contract' ? { clientCaseId: 991 } : {}),
        ...(moved === 'contract' || moved === 'case and contract' ? { billingContractId: 992 } : {}),
        ...(moved === 'client' ? { clientId: 11 } : {}),
      };
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => args[0]?.taskIds?.includes(remaining.id) && args[0]?.status === 'all'
        ? { items: [{ ...task, updatedAt: retryVersion },
          { ...remaining, ...newGroup, title: 'Работа после переноса', updatedAt: retryVersion }],
        total: 2, page: 1, pageSize: 2 }
        : readTasks(...args));
      apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({
        requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
        items: [{ id: task.id, outcome: 'updated', reason: null, updatedAt: retryVersion }],
      });
      fireEvent.click(reopened.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
      await reopened.findByText(moved === 'case' ? /У задачи изменилось дело/
        : moved === 'contract' ? /У задачи изменился договор/
          : moved === 'case and contract' ? /У задачи изменились дело и договор/ : /Задача больше не относится к этому клиенту/);
      expect(reopened.queryByText('Работа после переноса', { exact: false })).toBeNull();
      const retry = reopened.getByRole('button', { name: 'Подтвердить повтор оставшихся' });
      await waitFor(() => expect(retry).toHaveProperty('disabled', false));
      const nextGroupTask = createTask({ ...task, id: 342, title: 'Работа по следующему договору', status: 'new' });
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => args[0]?.billingStatus === 'unbilled'
        ? { items: [nextGroupTask], total: 1, page: args[0].page ?? 1, pageSize: args[0].pageSize ?? 50 } : readTasks(...args));
      fireEvent.click(retry);
      await reopened.findByText(/Изменено: 1/);
      expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenLastCalledWith({
        ids: [task.id], billingClassification: 'internal', includeCompleted: true,
        expectedUpdatedAtById: { [task.id]: retryVersion },
      });
      fireEvent.click(reopened.getByRole('button', { name: 'Закрыть' }));
      const nextTask = await reconciliation.findByRole('checkbox', { name: /Работа по следующему договору/ });
      fireEvent.click(nextTask);
      const startNew = reconciliation.getByRole('button', { name: 'Начать смену учёта для отмеченных' });
      await waitFor(() => expect(startNew).toHaveProperty('disabled', false));
      dialogMock.confirm.mockResolvedValueOnce(false);
      fireEvent.click(startNew);
      expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Заменить зафиксированный выбор?' }));
      await waitFor(() => expect(startNew).toHaveProperty('disabled', false));
      expect(screen.queryByRole('dialog', { name: 'Отметить задачи как внутренние' })).toBeNull();
      expect(reconciliation.getByRole('button', { name: 'Продолжить смену учёта' })).toBeTruthy();
      expect(reconciliation.getByText('Отмечено как внутренние: 1. Требуют проверки: 1.')).toBeTruthy();

      fireEvent.click(startNew);
      const nextBulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
      expect(nextBulk.getByText(/Зафиксировано: 1\./)).toBeTruthy();
      expect(nextBulk.getByText(/Работа по следующему договору/)).toBeTruthy();
      expect(nextBulk.queryByText(/Изменено: 1/)).toBeNull();
      expect(nextBulk.queryByText(/Завершённая работа без счёта/)).toBeNull();
      expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(2);
    }
    if (hasUpdates) {
      apiMock.getTaskJournalItem.mockResolvedValueOnce({ ...remaining, updatedAt });
      fireEvent.click(reopened.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
      await waitFor(() => expect(reopened.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', false));
      fireEvent.click(reopened.getByRole('button', { name: 'Закрыть' }));
      fireEvent.click(reconciliation.getByRole('button', { name: 'Продолжить смену учёта' }));
      const resumedAgain = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
      const retry = resumedAgain.getByRole('button', { name: 'Подтвердить повтор оставшихся' });
      expect(retry).toHaveProperty('disabled', true);

      const freshVersion = '2026-10-24T03:04:05.7654321Z';
      if (recovered) {
        apiMock.getTaskJournalItem.mockResolvedValueOnce({
          ...remaining, clientBillingClassification: 'internal', billingStatus: 'internal', updatedAt: freshVersion,
        });
        apiMock.getTaskJournalItems.mockImplementation(async (...args) => args[0]?.billingStatus === 'unbilled'
          ? { items: [], total: 0, page: 1, pageSize: args[0].pageSize ?? 50 } : readTasks(...args));
        fireEvent.click(resumedAgain.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
        await resumedAgain.findByText(/Изменено: 1.*Уже установлен нужный учёт: 1/);
        expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1);
        fireEvent.click(resumedAgain.getByRole('button', { name: 'Закрыть' }));
        expect(reconciliation.getByText('Отмечено как внутренние: 1. Внутренний учёт подтверждён: 1.')).toBeTruthy();
        expect(reconciliation.queryByRole('button', { name: 'Продолжить смену учёта' })).toBeNull();
        expect(reconciliation.getByText('Работа из открытого счёта', { selector: 'li span' })).toBeTruthy();
        return;
      }
      apiMock.getTaskJournalItem.mockResolvedValueOnce({ ...remaining, updatedAt: freshVersion });
      apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({ requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
        items: [{ id: remaining.id, outcome: 'updated', reason: null, updatedAt: freshVersion }] });
      fireEvent.click(resumedAgain.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
      await waitFor(() => expect(retry).toHaveProperty('disabled', false));
      fireEvent.click(retry);
      await resumedAgain.findByText(/Изменено: 2/);
      expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenLastCalledWith({
        ids: [remaining.id], billingClassification: 'internal', includeCompleted: true,
        expectedUpdatedAtById: { [remaining.id]: freshVersion },
      });
      fireEvent.click(resumedAgain.getByRole('button', { name: 'Закрыть' }));
      expect(reconciliation.queryByRole('button', { name: 'Продолжить смену учёта' })).toBeNull();
      expect(reconciliation.getByText('Отмечено как внутренние: 2.')).toBeTruthy();
    }
  });

  it('keeps unconfirmed rows in the client summary when only part of a lost write can be verified', async () => {
    const first = createTask({ id: 340, title: 'Работа с подтверждённым учётом', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 341, title: 'Работа без свежих данных' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, second], { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await reconciliation.findByRole('checkbox', { name: /Работа с подтверждённым учётом/ }));
    fireEvent.click(reconciliation.getByRole('checkbox', { name: /Работа без свежих данных/ }));
    fireEvent.click(reconciliation.getByRole('button', { name: 'Отметить как внутренние' }));
    const bulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));

    apiMock.bulkUpdateTaskJournalItems.mockRejectedValueOnce(new Error('Ответ сервера не получен.'));
    const submit = bulk.getByRole('button', { name: 'Отметить как внутренние' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    await bulk.findByText('Результат пока не подтверждён (2).');
    fireEvent.click(bulk.getByRole('button', { name: 'Закрыть' }));
    expect(reconciliation.getByText('Результат операции пока не подтверждён. Требуют проверки: 2.')).toBeTruthy();

    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    const fresh: TaskJournalItem = { ...first, clientBillingClassification: 'internal', billingStatus: 'internal', updatedAt: '2026-10-24T03:04:05.7654321Z' };
    apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
      const query = args[0];
      if (query?.status === 'all' && query.taskIds?.includes(second.id)) {
        return { items: [fresh], total: 1, page: 1, pageSize: 2 };
      }
      if (query?.billingStatus === 'unbilled') {
        return { items: [], total: 0, page: 1, pageSize: query.pageSize ?? 50 };
      }
      return readTasks(...args);
    });
    fireEvent.click(reconciliation.getByRole('button', { name: 'Продолжить смену учёта' }));
    const reopened = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
    fireEvent.click(reopened.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    await reopened.findByText('Результат пока не подтверждён (1).');
    fireEvent.click(reopened.getByRole('button', { name: 'Закрыть' }));

    expect(reconciliation.getByText('Внутренний учёт подтверждён: 1. Требуют проверки: 1.')).toBeTruthy();
    const details = reconciliation.getByText('Задачи, которые требуют проверки (1)').closest('details')!;
    details.open = true;
    expect(within(details).getByText(/Задача №341\. Результат не подтверждён/)).toBeTruthy();
    expect(within(details).queryByText(/Задача №340/)).toBeNull();
    expect(within(details).queryByRole('link')).toBeNull();
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledOnce();
  });

  it('checks skipped works together and opens only a verified invoice for the current client', async () => {
    const first = createTask({ id: 351, title: 'Первая работа по счёту', status: 'new', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 352, title: 'Вторая работа по счёту' });
    const unresolved = createTask({ ...first, id: 353, title: 'Работа без подтверждённого счёта' });
    const tasks = [first, second, unresolved];
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    for (const task of tasks) {
      fireEvent.click(await reconciliation.findByRole('checkbox', { name: new RegExp(task.title) }));
    }
    fireEvent.click(reconciliation.getByRole('button', { name: 'Отметить как внутренние' }));
    const bulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
    apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({
      requested: 3, updated: 0, unchanged: 0, skipped: 3, conflicted: 0,
      items: tasks.map(task => ({ id: task.id, outcome: 'skipped', reason: 'invoiced', updatedAt: task.updatedAt ?? null } as const)),
    });
    const submit = bulk.getByRole('button', { name: 'Отметить как внутренние' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    await bulk.findByText(/Пропущено: 3/);
    fireEvent.click(bulk.getByRole('button', { name: 'Закрыть' }));

    const invoiceId = 989;
    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    let reviewReads = 0;
    apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
      const query = args[0];
      if (query?.status !== 'all' || query.taskIds?.length !== 3) return readTasks(...args);
      const firstMatch = { ...first, billingInvoiceId: invoiceId };
      const secondMatch = { ...second, billingInvoiceId: invoiceId };
      const items = ++reviewReads === 1 ? [firstMatch, { ...secondMatch, clientId: (first.clientId ?? 0) + 1 }]
        : [firstMatch, secondMatch, unresolved];
      return { items, total: items.length, page: 1, pageSize: 3 };
    });
    const verify = reconciliation.getByRole('button', { name: 'Проверить связанные счета' });
    fireEvent.click(verify);
    expect(await reconciliation.findByText('Не удалось проверить связи задач со счетами. Повторите проверку.')).toBeTruthy();
    expect(reconciliation.queryByRole('button', { name: 'Проверить доступ к счёту' })).toBeNull();
    fireEvent.click(verify);
    expect(await reconciliation.findByText('Не удалось подтвердить связь со счётом для задач №353.')).toBeTruthy();
    const group = reconciliation.getByText(/связаны с одним счётом/).closest('p')!;
    expect(within(group).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/tasks/351', '/tasks/352']);
    const invoice = { id: invoiceId, number: 'СВ-989', type: 'Income', clientId: first.clientId };
    apiMock.getInvoice.mockResolvedValueOnce({ ...invoice, clientId: (first.clientId ?? 0) + 1 }).mockResolvedValueOnce(invoice);
    fireEvent.click(within(group).getByRole('button', { name: 'Проверить доступ к счёту' }));
    const retryInvoice = await within(group).findByRole('button', { name: 'Повторить проверку счёта' });
    expect(within(group).queryByRole('link', { name: /Открыть счёт/ })).toBeNull();
    fireEvent.click(retryInvoice);
    expect((await within(group).findByRole('link', { name: 'Открыть счёт №СВ-989' })).getAttribute('href')).toBe('/invoices/989');
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(2);

    fireEvent.click(reconciliation.getByRole('button', { name: /^Обновить$/ }));
    const receipt = within(reconciliation.getByRole('region', { name: 'Последняя смена учёта' }));
    expect(receipt.getByText('Учёт выбранных задач не изменился. Требуют проверки: 3.')).toBeTruthy();
    expect(receipt.queryByRole('link', { name: 'Открыть счёт №СВ-989' })).toBeNull();
    fireEvent.click(receipt.getByRole('button', { name: 'Проверить связанные счета' }));
    expect(await receipt.findByText('Не удалось подтвердить связь со счётом для задач №353.')).toBeTruthy();
    expect(receipt.queryByRole('link', { name: 'Открыть счёт №СВ-989' })).toBeNull();
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledOnce();
  });

  it('leaves repeated invoice and task names for manual selection during reconciliation', async () => {
    const first = createTask({ id: 331, title: 'Изучение материалов', billingStatus: 'unbilled' });
    const tasks = [
      first,
      createTask({ ...first, id: 332, title: '  ИЗУЧЕНИЕ   материалов  ' }),
      createTask({ ...first, id: 333, title: 'Подготовка отчёта' }),
      createTask({ ...first, id: 334, title: 'Согласование документов' }),
    ];
    const invoice = {
      id: 987, number: 'SYNTHETIC-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Processing',
      clientId: first.clientId, clientCaseId: first.clientCaseId,
      lineItems: [first.title, 'Подготовка отчёта', ' ПОДГОТОВКА   отчёта ', 'Согласование документов']
        .map((name, index) => ({ id: index + 1, name, quantity: 1, unit: 'шт', price: 250 })),
    };
    const anotherInvoice = { ...invoice, id: 988, number: 'SYNTHETIC-988', lineItems: [
      { id: 11, name: 'Подготовка отчёта', quantity: 2, unit: 'шт', price: 450 },
    ] };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice, anotherInvoice]));
    apiMock.getInvoice.mockImplementation(async id => id === anotherInvoice.id ? anotherInvoice : invoice);
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: /4 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Изучение материалов' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /SYNTHETIC-987/ }));

    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' }));
    expect(dialog.getAllByText('Название повторяется в счёте или среди задач для сверки')).toHaveLength(3);
    expect(dialog.getByText(/Быстрая отметка их пропускает/)).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /^Выбрать все задачи:/ })).toBeNull();
    const reportTask = dialog.getByRole('checkbox', { name: /№333/ }).closest('li')!;
    const positionDetails = within(reportTask).getByText('Позиции счёта для проверки (2)').closest('details')!;
    expect(positionDetails.open).toBe(false);
    expect(within(positionDetails).getByText('№2 Подготовка отчёта')).toBeTruthy();
    expect(within(positionDetails).getByText('№3 ПОДГОТОВКА отчёта')).toBeTruthy();
    expect(within(positionDetails).getAllByText(/Цена за единицу 250,00/)).toHaveLength(2);
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await waitFor(() => expect(dialog.getByRole('checkbox', { name: /Согласование документов/ })).toHaveProperty('checked', true));
    expect(dialog.getByRole('checkbox', { name: /Подготовка отчёта/ })).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№332/ })).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№331/ })).toHaveProperty('checked', true);
    fireEvent.click(dialog.getByRole('checkbox', { name: /№332/ }));
    expect(dialog.getByText('Выбрано задач: 3')).toBeTruthy();

    positionDetails.open = true;
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /SYNTHETIC-988/ }));
    const newDetails = (await dialog.findByText('№1 Подготовка отчёта')).closest('details')!;
    expect(newDetails.open).toBe(false);
    expect(within(newDetails).getByText(/2 шт.*450,00/)).toBeTruthy();
    expect(dialog.queryByText('№3 ПОДГОТОВКА отчёта')).toBeNull();
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(dialog.getByRole('checkbox', { name: /Согласование документов/ })).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№331/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /№332/ })).toHaveProperty('checked', true);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('reviews existing invoice lines and links a confirmed group from the selected client', async () => {
    const first = createTask({ id: 341, title: 'Подготовка заявления', clientCaseTitle: 'Сверяемое дело', billingStatus: 'unbilled',
      updatedAt: '2026-10-24T01:02:03.1234567Z' });
    const second = createTask({ ...first, id: 342, title: 'Подача заявления', status: 'done', updatedAt: undefined });
    const other = createTask({ id: 343, title: 'Работа другого клиента', clientId: 11, billingStatus: 'unbilled' });
    const wrongCase = createTask({ ...first, id: 344, title: 'Работа по другому делу', clientCaseId: 104, clientCaseTitle: 'Другое дело' });
    const noCase = createTask({ ...first, id: 345, title: 'Работа без дела', clientCaseId: null, clientCaseTitle: undefined });
    const linkedTask = createTask({ ...first, id: 346, title: 'Ранее привязанная работа', billingStatus: 'invoiced', billingInvoiceId: 987 });
    const tasks = [first, second, other, wrongCase, noCase, linkedTask];
    const invoice = { id: 987, number: 'SYNTHETIC-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Processing',
      paidAmount: 250, outstandingAmount: 750, description: 'Работы за октябрь по соглашению',
      clientId: first.clientId, clientCaseId: first.clientCaseId, clientCaseTitle: first.clientCaseTitle, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [
        { id: 1, name: 'Подготовка и подача заявления', quantity: 1, unit: 'шт', price: 500 },
        { id: 2, name: 'Участие в заседании', quantity: 1, unit: 'шт', price: 500 },
        { id: 3, name: '  ПОДАЧА   заявления  ', quantity: 1, unit: 'шт', price: 0 },
        { id: 4, name: wrongCase.title, quantity: 1, unit: 'шт', price: 0 },
      ] };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    apiMock.bulkLinkTaskBillingInvoice.mockImplementation(async () => {
      tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
      tasks[1] = { ...second, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
      return tasks.slice(0, 2);
    });
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '5 задач без счёта у 2 клиентов' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Подача заявления')).toBeTruthy();
    expect(dialog.queryByText(other.title)).toBeNull();
    expect(apiMock.getInvoices).toHaveBeenCalledWith(expect.objectContaining({
      type: 'Income', activeOnly: true, clientRole: 'counterparty', clientId: first.clientId,
    }), expect.anything());
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    const invoiceOption = await screen.findByRole('option', {
      name: /SYNTHETIC-987.*Частично оплачен.*Остаток 750,00\s*₽.*Подготовка и подача заявления \(\+3\)/,
    });
    expect(apiMock.getInvoice).not.toHaveBeenCalled();
    fireEvent.click(invoiceOption);
    expect(await dialog.findByText('Подготовка и подача заявления', { selector: 'li span' })).toBeTruthy();
    const match = dialog.getByText('Название совпадает с позицией счёта').closest('li')!;
    expect(within(match).getByRole('checkbox')).toHaveProperty('checked', false);
    expect(match.textContent).toContain(second.title);
    expect(match.textContent).not.toContain(wrongCase.title);
    expect(within(match).getByText('Позиции счёта для проверки (1)')).toBeTruthy();
    expect(within(match).getByText('№3 ПОДАЧА заявления')).toBeTruthy();
    expect(within(dialog.getByRole('checkbox', { name: /№344/ }).closest('li')!)
      .queryByText(/Позиции счёта для проверки/)).toBeNull();
    expect(dialog.getByText('Состав счёта №SYNTHETIC-987 от 30.10.2026')).toBeTruthy();
    const invoiceLink = dialog.getByRole('link', { name: 'Открыть счёт в новой вкладке' });
    expect(invoiceLink.getAttribute('href')).toBe('/invoices/987');
    expect(invoiceLink.getAttribute('target')).toBe('_blank');
    expect(apiMock.getTaskJournalItems.mock.calls.some(([params]) => params?.billingInvoiceId === 987)).toBe(false);
    const invoiceReads = apiMock.getInvoice.mock.calls.length;
    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Связанные задачи временно недоступны'));
    const linkedDetails = dialog.getByText('Задачи, уже привязанные к счёту').closest('details')!;
    linkedDetails.open = true;
    fireEvent(linkedDetails, new Event('toggle'));
    const retryLinkedTasks = await dialog.findByRole('button', { name: 'Повторить загрузку связанных задач' });
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [linkedTask, linkedTask], total: 2, page: 1, pageSize: 25 });
    fireEvent.click(retryLinkedTasks);
    expect(await dialog.findByText('Список задач изменился при загрузке. Повторите запрос.')).toBeTruthy();
    expect(dialog.queryByText('Доступно связанных задач: 2')).toBeNull();
    expect(dialog.queryByRole('link', { name: /Ранее привязанная работа/ })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Повторить загрузку связанных задач' }));
    const linkedTaskLink = await dialog.findByRole('link', { name: /Ранее привязанная работа/ });
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getTaskJournalItems.mock.calls.filter(([params]) => params?.billingInvoiceId === 987)).toHaveLength(3);
    expect(linkedTaskLink.getAttribute('href')).toBe('/tasks/346');
    expect(dialog.getByText('Доступно связанных задач: 1')).toBeTruthy();
    const linkedSearch = dialog.getByRole('searchbox', { name: 'Поиск задач в счёте' });
    fireEvent.change(linkedSearch, { target: { value: 'Подача заявления' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Найти в счёте' }));
    expect(await dialog.findByText('По этому запросу в счёте ничего не найдено.')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({
      billingInvoiceId: 987, status: 'all', search: 'Подача заявления', page: 1,
    }), expect.anything());
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    fireEvent.change(linkedSearch, { target: { value: '  Ранее привязанная  ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Найти в счёте' }));
    expect(await dialog.findByText('Найдено связанных задач: 1')).toBeTruthy();
    expect(dialog.getByRole('link', { name: /Ранее привязанная работа/ })).toBeTruthy();
    const changed = { ...linkedTask, title: 'Ранее привязанная работа после обновления' };
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [changed], total: 1, page: 1, pageSize: 25 });
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить связанные задачи' }));
    expect(await dialog.findByRole('link', { name: /Ранее привязанная работа после обновления/ })).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({
      billingInvoiceId: 987, search: 'Ранее привязанная', page: 1,
    }), expect.anything());
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Сбросить поиск задач в счёте' }));
    expect(await dialog.findByText('Доступно связанных задач: 1')).toBeTruthy();
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(invoiceReads);
    const onlyMatches = dialog.getByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
    fireEvent.click(onlyMatches);
    expect(dialog.queryByRole('checkbox', { name: /Работа по другому делу/ })).toBeNull();
    expect(dialog.getByText('В выбор также входят задачи, скрытые этим видом.')).toBeTruthy();
    fireEvent.click(dialog.getByText('Выбрано вне текущего списка (1)'));
    fireEvent.click(dialog.getByRole('button', { name: 'Снять отметку с задачи №341' }));
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    fireEvent.click(onlyMatches);
    fireEvent.click(dialog.getByRole('checkbox', { name: /Подготовка заявления/ }));
    fireEvent.click(onlyMatches);
    expect(dialog.queryByRole('button', { name: /^Отметить по делу и правам/ })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    expect(await dialog.findByText('Выбрано задач: 2')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /Отметить по делу и правам/ })).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    fireEvent.click(onlyMatches);
    expect(dialog.getByRole('checkbox', { name: /Подготовка заявления/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /Подача заявления/ })).toHaveProperty('checked', true);
    expect(dialog.getByText('Частично оплачен', { selector: 'dd' })).toBeTruthy();
    expect(dialog.getByText('Оплачено').nextElementSibling?.textContent).toMatch(/250,00\s*₽/);
    expect(dialog.getByText('Остаток к оплате').nextElementSibling?.textContent).toMatch(/750,00\s*₽/);
    expect(dialog.getByText('Работы за октябрь по соглашению')).toBeTruthy();
    expect(dialog.getAllByText(/Цена за единицу 500,00/)).toHaveLength(2);

    const linkButton = dialog.getByRole('button', { name: 'Привязать к счёту' });
    fireEvent.click(dialog.getByRole('checkbox', { name: /Работа по другому делу/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /Работа без дела/ }));
    expect((linkButton as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getByText('Дело задачи не входит в выбранный счёт.').closest('li')?.textContent).toContain(wrongCase.title);
    expect(dialog.getByText('У задачи не указано дело.').closest('li')?.textContent).toContain(noCase.title);
    const blockedSummary = dialog.getByText('Почему выбранные задачи не подходят (2)').closest('details')!;
    blockedSummary.open = true;
    expect(within(blockedSummary).getByText('1 — Дело задачи не входит в выбранный счёт.')).toBeTruthy();
    expect(within(blockedSummary).getByText('1 — У задачи не указано дело.')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Снять отметки с неподходящих задач (2)' }));
    expect(dialog.queryByText(/Почему выбранные задачи не подходят/)).toBeNull();
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(linkButton);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
    const review = render(dialogMock.confirm.mock.lastCall?.[0].content);
    const reviewList = within(review.getByRole('region', { name: 'Задачи к привязке' }));
    expect(reviewList.getAllByRole('listitem')).toHaveLength(2);
    expect(reviewList.getByText(`№${first.id} ${first.title}`)).toBeTruthy();
    expect(reviewList.getByText(`№${second.id} ${second.title}`)).toBeTruthy();
    const matchingWork = within(reviewList.getByText(`№${second.id} ${second.title}`).closest('li')!);
    expect(matchingWork.getByText('Совпадение по названию с позицией №3')).toBeTruthy();
    expect(matchingWork.getByText('№3 ПОДАЧА заявления')).toBeTruthy();
    expect(matchingWork.getByText(/1 шт.*Цена за единицу 0,00/)).toBeTruthy();
    const manuallyCheckedWork = within(reviewList.getByText(`№${first.id} ${first.title}`).closest('li')!);
    expect(manuallyCheckedWork.getByText('Позиция с таким названием не найдена. Проверьте, входит ли работа в счёт.')).toBeTruthy();
    review.unmount();
    await waitFor(() => expect((linkButton as HTMLButtonElement).disabled).toBe(false));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    fireEvent.change(linkedSearch, { target: { value: 'Подача заявления' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Найти в счёте' }));
    expect(await dialog.findByText('По этому запросу в счёте ничего не найдено.')).toBeTruthy();
    fireEvent.click(linkButton);
    const linkResult = within(await dialog.findByRole('region', { name: 'Итог последней привязки' }));
    expect(linkResult.getByText('К счёту №SYNTHETIC-987 привязано задач: 2.')).toBeTruthy();
    expect(linkResult.getByRole('link', { name: 'Открыть счёт из итога в новой вкладке' }).getAttribute('href')).toBe('/invoices/987');
    const newlyLinkedTask = linkResult.getByRole('link', { name: 'Открыть задачу №341 в новой вкладке' });
    expect(newlyLinkedTask.getAttribute('href')).toBe('/tasks/341');
    expect(newlyLinkedTask.getAttribute('target')).toBe('_blank');
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(987, invoice.billingReconciliationUpdatedAt, {
      341: first.updatedAt, 342: null,
    });
    expect(await dialog.findByText('Найдено связанных задач: 1')).toBeTruthy();
    expect(dialog.getByRole('searchbox', { name: 'Поиск задач в счёте' })).toHaveProperty('value', 'Подача заявления');
    expect(dialog.getByRole('link', { name: `№${second.id} ${second.title}` }).getAttribute('href')).toBe('/tasks/342');
    expect(dialog.queryByRole('link', { name: /Ранее привязанная работа/ })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Сбросить поиск задач в счёте' }));
    expect(await dialog.findByText('Доступно связанных задач: 3')).toBeTruthy();
    expect(dialog.getByRole('link', { name: `№${first.id} ${first.title}` }).getAttribute('href')).toBe('/tasks/341');
    expect(dialog.getByRole('link', { name: `№${second.id} ${second.title}` }).getAttribute('href')).toBe('/tasks/342');
    expect(dialog.getByText('Задачи, уже привязанные к счёту').closest('details')?.open).toBe(true);
    await waitFor(() => expect(dialog.queryByRole('checkbox', { name: new RegExp(first.title) })).toBeNull());
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить задачи' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Обновить задачи' })).toHaveProperty('disabled', false));
    expect(linkResult.getByRole('link', { name: 'Открыть задачу №341 в новой вкладке' })).toBe(newlyLinkedTask);
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
    fireEvent.click(linkResult.getByRole('button', { name: 'Скрыть итог' }));
    expect(dialog.queryByRole('region', { name: 'Итог последней привязки' })).toBeNull();
  });

  it('combines invoice date, payment status and case filters without losing selected tasks', async () => {
    const task = createTask({ id: 341, title: 'Работа по старому счёту', clientCaseTitle: 'Дело для сверки', billingStatus: 'unbilled' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Completed',
      clientId: task.clientId, clientCaseId: task.clientCaseId, description: 'Состав старого счёта' };
    const pendingInvoice = { ...invoice, id: 988, number: 'СВ-988', status: 'Pending' };
    apiMock.getInvoices.mockImplementation(async query => {
      if (query?.search === task.title) return reconciliationInvoicePage([invoice]);
      const items = query?.from === '2026-10-01'
        ? [invoice, pendingInvoice].filter(item => !query.status || item.status === query.status) : [];
      return reconciliationInvoicePage(items);
    });
    apiMock.getInvoice.mockResolvedValueOnce({ ...invoice, status: 'Processing' }).mockResolvedValue(invoice);
    await renderJournal([task], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа по старому счёту' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await dialog.findByText('Выбрано задач: 1');
    const find = dialog.getByRole('button', { name: /^Найти$/ });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Поиск счетов по номеру, описанию или позиции' }),
      { target: { value: '  подготовка жалобы  ' } });
    fireEvent.change(dialog.getByLabelText('Дата счёта с'), { target: { value: '2026-11-01' } });
    fireEvent.change(dialog.getByLabelText('Дата счёта по'), { target: { value: '2026-10-31' } });
    expect(find).toHaveProperty('disabled', true);
    expect(dialog.getByText('Дата начала позже даты окончания.')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(1);
    fireEvent.change(dialog.getByLabelText('Дата счёта с'), { target: { value: '2026-10-01' } });
    fireEvent.click(dialog.getByRole('combobox', { name: /^Статус оплаты счёта/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Оплачен' }));
    fireEvent.click(find);
    const picker = dialog.getByRole('combobox', { name: /^Счёт для сверки/ });
    await waitFor(() => expect(picker).toHaveProperty('disabled', false));
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      search: 'подготовка жалобы', from: '2026-10-01', to: '2026-10-31', status: 'Completed',
      sortBy: 'date', sortDir: 'desc', page: 1, activeOnly: true,
    }), expect.anything());
    const taskReads = apiMock.getTaskJournalItems.mock.calls.length;
    fireEvent.click(dialog.getByRole('button', { name: 'Показать счета по делу: Дело для сверки' }));
    expect(dialog.getByText('Счета по делу «Дело для сверки»')).toBeTruthy();
    await waitFor(() => expect(picker).toHaveProperty('disabled', false));
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      from: '2026-10-01', to: '2026-10-31', status: 'Completed', caseId: task.clientCaseId, page: 1,
    }), expect.anything());
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(taskReads);
    fireEvent.click(picker);
    expect(screen.queryByRole('option', { name: /СВ-988/ })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987.*Состав старого счёта/ }));
    expect(await dialog.findByText('Счёт изменился или недоступен. Выберите счёт заново.')).toBeTruthy();
    expect(dialog.queryByText('Состав старого счёта')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Повторить загрузку состава счёта' }));
    await dialog.findByText('Состав старого счёта');

    fireEvent.click(dialog.getByRole('button', { name: `Найти счета по названию задачи «${task.title}»` }));
    expect(await dialog.findByText(`Найдено счетов: 1 по запросу «${task.title}». Перед привязкой проверьте состав счёта.`)).toBeTruthy();
    const invoiceSearch = dialog.getByRole('textbox', { name: 'Поиск счетов по номеру, описанию или позиции' });
    expect(invoiceSearch).toHaveProperty('value', task.title);
    expect(document.activeElement).toBe(invoiceSearch);
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      search: task.title, from: '2026-10-01', to: '2026-10-31', status: 'Completed',
      caseId: task.clientCaseId, clientId: task.clientId, page: 1,
    }), expect.anything());
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(2);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(taskReads);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialog.queryByText('Состав старого счёта')).toBeNull();

    fireEvent.click(dialog.getByRole('button', { name: 'Снять отбор по делу' }));
    await waitFor(() => expect(apiMock.getInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-10-01', to: '2026-10-31', status: 'Completed', caseId: undefined, page: 1 }), expect.anything()));
    expect(dialog.queryByText('Состав старого счёта')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Сбросить поиск счетов' }));
    await waitFor(() => expect(apiMock.getInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: undefined, to: undefined, status: undefined, page: 1 }), expect.anything()));
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
  });

  it('narrows both sides of reconciliation to one case and rechecks the marked tasks', async () => {
    const first = createTask({ id: 341, title: 'Работа по первому делу', clientCaseId: 101, clientCaseTitle: 'Первое дело', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 342, title: 'Работа по второму делу', clientCaseId: 102, clientCaseTitle: 'Второе дело' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, second], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '2 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа по первому делу' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await waitFor(() => expect(dialog.getByRole('checkbox', { name: /Работа по второму делу/ })).toHaveProperty('disabled', false));
    fireEvent.click(dialog.getByRole('checkbox', { name: /Работа по второму делу/ }));
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Сверить задачи и счета по делу: Первое дело' }));
    expect(dialog.getByText('Счета по делу «Первое дело»')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ caseId: 101, page: 1 }), expect.anything());
    expect(await dialog.findByText(/Сняты отметки с задач, которых больше нет в сверке: 1/)).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientCaseId: 101, taskIds: [341, 342], billingStatus: 'unbilled',
    }), expect.anything());
    expect(dialog.queryByRole('checkbox', { name: /Работа по второму делу/ })).toBeNull();
    expect(dialog.getByRole('checkbox', { name: /Работа по первому делу/ })).toHaveProperty('checked', true);

    const invoiceReads = apiMock.getInvoices.mock.calls.length;
    fireEvent.click(dialog.getByRole('button', { name: 'Показать задачи всех дел' }));
    expect(await dialog.findByRole('checkbox', { name: /Работа по второму делу/ })).toHaveProperty('checked', false);
    expect(dialog.getByText('Счета по делу «Первое дело»')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
  });

  it('returns from an empty filtered queue to all unbilled tasks of the same counterparty', async () => {
    const first = createTask({ id: 341, title: 'Работа по первому делу', clientCaseId: 101,
      clientCaseTitle: 'Первое дело', billingStatus: 'unbilled', billingContractId: 501, billingContractNumber: 'А-501' });
    const second = createTask({ ...first, id: 342, title: 'Следующая работа', clientCaseId: 102, billingContractId: 502 });
    const other = createTask({ ...first, id: 343, title: 'Другой клиент', clientId: 11 });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, second, other], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '3 задачи без счёта у 2 клиентов' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа по первому делу' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверить договор' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    const caseButton = await dialog.findByRole('button', { name: /Сверить задачи и счета по делу: Первое дело/ });
    await waitFor(() => expect(caseButton).toHaveProperty('disabled', false));
    fireEvent.click(caseButton);
    const find = dialog.getByRole('button', { name: 'Найти задачи клиента' });
    await waitFor(() => expect(find).toHaveProperty('disabled', false));
    const search = dialog.getByRole('searchbox', { name: 'Поиск задач клиента' });
    fireEvent.change(search, { target: { value: 'Ничего подходящего' } });
    fireEvent.click(find);
    expect(await dialog.findByText('По этому запросу задач без счёта не найдено.')).toBeTruthy();
    const showAll = dialog.getByRole('button', { name: 'Показать все задачи без счёта' });
    await waitFor(() => expect(showAll).toHaveProperty('disabled', false));
    fireEvent.click(showAll);

    expect(await dialog.findByRole('checkbox', { name: /Следующая работа/ })).toHaveProperty('checked', false);
    await waitFor(() => expect(dialog.getByRole('checkbox', { name: /Работа по первому делу/ })).toHaveProperty('checked', true));
    expect(search).toHaveProperty('value', '');
    expect(dialog.queryByText(other.title)).toBeNull();
    expect(dialog.getByText('Счета по делу «Первое дело»')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: first.clientId, billingStatus: 'unbilled', page: 1,
      clientCaseId: undefined, billingContractId: undefined, search: undefined,
    }), expect.anything());
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      clientId: first.clientId, caseId: 101, contractId: undefined, page: 1,
    }), expect.anything());
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('opens a case directly from marked journal tasks only when they share that case', async () => {
    const first = createTask({ id: 341, title: 'Работа по первому делу', clientCaseId: 101, clientCaseTitle: 'Первое дело', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 342, title: 'Работа по второму делу', clientCaseId: 102, clientCaseTitle: 'Второе дело' });
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal([first, second], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '2 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа по первому делу' }));
    const secondRow = screen.getByRole('checkbox', { name: 'Выбрать задачу Работа по второму делу' });
    fireEvent.click(secondRow);
    expect(screen.queryByRole('button', { name: 'Сверить дело' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Сверка по клиенту' })).toHaveProperty('disabled', false);
    fireEvent.click(secondRow);
    fireEvent.click(screen.getByRole('button', { name: 'Сверить дело' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(dialog.getByText('Задачи по делу «Первое дело»')).toBeTruthy();
    expect(dialog.getByText('Счета по делу «Первое дело»')).toBeTruthy();
    await dialog.findByText('Выбрано задач: 1');
    expect(dialog.getByRole('checkbox', { name: /Работа по первому делу/ })).toHaveProperty('checked', true);
    expect(dialog.queryByRole('checkbox', { name: /Работа по второму делу/ })).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientCaseId: 101, taskIds: [341], billingStatus: 'unbilled',
    }), expect.anything());
    expect(apiMock.getInvoices).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ caseId: 101, activeOnly: true, clientId: first.clientId }), expect.anything());
  });

  it.each(['transport error', 'short page', 'wrong page', 'duplicates', 'wrong owner'] as const)(
    'retries the invoice list and detail independently without losing selected work (%s)', async failure => {
    const task = createTask({ id: 341, title: 'Работа для повторной загрузки', billingStatus: 'unbilled' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Completed',
      clientId: task.clientId, clientCaseId: task.clientCaseId, description: 'Состав оплаченного счёта' };
    if (failure === 'transport error') {
      apiMock.getInvoices.mockRejectedValueOnce(new Error('Список счетов временно недоступен'));
    } else {
      const invalidPage = failure === 'short page' ? reconciliationInvoicePage([invoice], 1, 2)
        : failure === 'wrong page' ? reconciliationInvoicePage([invoice], 2)
        : failure === 'duplicates' ? reconciliationInvoicePage([invoice, invoice])
        : reconciliationInvoicePage([{ ...invoice, clientId: 45678 }]);
      apiMock.getInvoices.mockResolvedValueOnce(invalidPage);
    }
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockRejectedValueOnce(new Error('Состав временно недоступен')).mockResolvedValue(invoice);
    await renderJournal([task], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для повторной загрузки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Выбрано задач: 1')).toBeTruthy();
    const taskReads = apiMock.getTaskJournalItems.mock.calls.length;
    const retryList = await dialog.findByRole('button', { name: 'Повторить загрузку счетов' });
    const picker = dialog.getByRole('combobox', { name: /^Счёт для сверки/ });
    expect(picker).toHaveProperty('disabled', true);
    expect(apiMock.getInvoice).not.toHaveBeenCalled();
    fireEvent.click(retryList);
    await waitFor(() => expect(picker).toHaveProperty('disabled', false));
    fireEvent.click(picker);
    const paidOption = await screen.findByRole('option', { name: /СВ-987.*Оплачен/ });
    expect(paidOption.getAttribute('aria-label')).not.toContain('Остаток');
    fireEvent.click(paidOption);
    const retry = await dialog.findByRole('button', { name: 'Повторить загрузку состава счёта' });
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    expect(link).toHaveProperty('disabled', true);
    fireEvent.click(retry);
    expect(await dialog.findByText('Состав оплаченного счёта')).toBeTruthy();
    expect(link).toHaveProperty('disabled', false);
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(taskReads);
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(2);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    const updatedInvoice = { ...invoice, description: 'Состав после правки счёта' };
    apiMock.getInvoice.mockResolvedValueOnce(updatedInvoice);
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета' }));
    expect(link).toHaveProperty('disabled', true);
    expect(dialog.queryByText('Состав оплаченного счёта')).toBeNull();
    expect(await dialog.findByText('Состав после правки счёта')).toBeTruthy();
    expect(link).toHaveProperty('disabled', false);
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(taskReads);

    const invoiceDetailReads = apiMock.getInvoice.mock.calls.length;
    const nextInvoice = { ...invoice, id: 988, number: 'СВ-988', description: 'Другой счёт клиента' };
    apiMock.getInvoices.mockResolvedValueOnce(reconciliationInvoicePage([nextInvoice]));
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета' }));
    expect(await dialog.findByText('Выбранного счёта больше нет на этой странице. Измените отбор или выберите другой счёт.')).toBeTruthy();
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(invoiceDetailReads);
    expect(dialog.queryByText('Загружаем состав счёта…')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Повторить загрузку состава счёта' })).toBeNull();
    expect(dialog.queryByText('Состав после правки счёта')).toBeNull();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(link).toHaveProperty('disabled', true);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    apiMock.getInvoice.mockResolvedValueOnce(nextInvoice);
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: /СВ-988/ }));
    await dialog.findByText(nextInvoice.description);
    expect(dialog.queryByText(/Выбранного счёта больше нет/)).toBeNull();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(link).toHaveProperty('disabled', false);
  });

  it.each(['valid', 'wrong page', 'wrong page size'] as const)('checks the selected work page before removing an invoiced task (%s)', async response => {
    const first = createTask({ id: 700, title: 'Работа уже учтена', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 701, title: 'Работа ещё без счёта' });
    const tasks = [first, second, ...Array.from({ length: 99 }, (_, i) => ({ ...first, id: 702 + i, title: `Работа ${i + 1}` }))];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Completed',
      clientId: first.clientId, clientCaseId: first.clientCaseId, description: 'Состав для сверки' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.click(await screen.findByRole('button', { name: '101 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа уже учтена' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Работа ещё без счёта/ }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText('Состав для сверки');
    const invoiceReads = apiMock.getInvoices.mock.calls.length;
    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Задачи временно недоступны'));
    fireEvent.click(dialog.getByRole('button', { name: 'Следующие задачи' }));
    const retry = await dialog.findByRole('button', { name: 'Повторить загрузку задач' });
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    expect(link).toHaveProperty('disabled', true);
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
    if (response !== 'valid') {
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let rejectedPage = false;
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
        const page = await readTasks(...args);
        const params = args[0];
        if (rejectedPage || params?.billingStatus !== 'unbilled' || !params.taskIds?.includes(first.id)) return page;
        rejectedPage = true;
        return { ...page, page: response === 'wrong page' ? 2 : page.page, pageSize: response === 'wrong page size' ? 1 : page.pageSize };
      });
      fireEvent.click(retry);
      await dialog.findByText('Получен неполный или неожиданный список выбранных задач.');
      expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
      expect(link).toHaveProperty('disabled', true);
      expect(dialog.queryByText(/Сняты отметки с задач/)).toBeNull();
      fireEvent.click(dialog.getByRole('button', { name: 'Повторить проверку выбранных задач' }));
      expect(dialog.getByText('Состав для сверки')).toBeTruthy();
      await dialog.findByText(/Сняты отметки с задач, которых больше нет в сверке: 1/);
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
      await waitFor(() => expect(link).toHaveProperty('disabled', false));
      expect(dialog.queryByText('Получен неполный или неожиданный список выбранных задач.')).toBeNull();
      expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
      expect(apiMock.getInvoice).toHaveBeenCalledTimes(1);
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(retry);
    expect(await dialog.findByText(/Сняты отметки с задач, которых больше нет в сверке: 1/)).toBeTruthy();
    const changes = dialog.getByText('Какие задачи изменились (1)').closest('details')!;
    changes.open = true;
    expect(within(changes).getByText(/Работа уже привязана к счёту\. Отметка снята\./)).toBeTruthy();
    expect(within(changes).getByRole('link', { name: /№700/ }).getAttribute('href')).toBe('/tasks/700');
    expect(within(changes).getByRole('button', { name: 'Проверить доступ к счёту' })).toBeTruthy();
    expect(await dialog.findByRole('checkbox', { name: /Работа ещё без счёта/ })).toHaveProperty('checked', true);
    expect(dialog.queryByRole('button', { name: 'Следующие задачи' })).toBeNull();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialog.getByText('Состав для сверки')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(link).toHaveProperty('disabled', false);

    const freshVersion = '2026-10-24T04:05:06.7654321Z';
    tasks[1] = { ...second, title: 'Работа после редактирования', updatedAt: freshVersion };
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить задачи' }));
    expect(link).toHaveProperty('disabled', true);
    expect(dialog.getByText('Состав для сверки')).toBeTruthy();
    expect(await dialog.findByRole('checkbox', { name: /Работа после редактирования/ })).toHaveProperty('checked', true);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(1);
    apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...tasks[1], billingInvoiceId: invoice.id }]);
    fireEvent.click(link);
    await waitFor(() => expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(
      invoice.id, null, { [second.id]: freshVersion },
    ));
  });

  it.each(['before confirmation', 'after confirmation'] as const)('keeps selected work and requires a fresh invoice after a conflict %s', async timing => {
    const task = createTask({ id: 341, title: 'Работа для сверки', billingStatus: 'unbilled' });
    const tasks = [task];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: task.clientId, description: 'Старый состав счёта', billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z' };
    const current = { ...invoice, description: 'Новый состав счёта', billingReconciliationUpdatedAt: '2026-11-01T09:00:00Z' };
    const updated = { ...task, title: 'Уточнённая работа', updatedAt: '2026-11-01T09:15:00Z' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValueOnce(invoice);
    const attempted = timing === 'after confirmation' ? 1 : 0;
    if (attempted) {
      apiMock.getInvoice.mockResolvedValueOnce(invoice).mockResolvedValueOnce(invoice);
      apiMock.bulkLinkTaskBillingInvoice.mockRejectedValueOnce(new ApiHttpFailure(409,
        'HTTP 409 Conflict - Счёт изменился. Обновите его и ещё раз сверьте работы.'));
    }
    apiMock.getInvoice.mockResolvedValue(current);
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для сверки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText(invoice.description);
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    fireEvent.click(link);

    const refresh = await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
    expect(dialog.getByText(attempted
      ? 'Счёт изменился. Обновите его и ещё раз сверьте работы.'
      : 'Счёт изменился. Обновите задачи и счёт перед подтверждением привязки.')).toBeTruthy();
    expect(dialog.queryByText(/Перед переходом к другому контрагенту проверьте результат привязки/)).toBeNull();
    expect(link).toHaveProperty('disabled', true);
    tasks[0] = updated;
    fireEvent.click(refresh);

    await dialog.findByText(current.description);
    expect(await dialog.findByRole('checkbox', { name: /^Уточнённая работа/ })).toHaveProperty('checked', true);
    expect(dialog.queryByRole('region', { name: 'Итог последней проверки привязки' })).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(attempted);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(attempted);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...updated, billingInvoiceId: invoice.id }]);
    fireEvent.click(link);
    await dialog.findByText('К счёту №СВ-987 привязано задач: 1.');
    expect(dialogMock.confirm).toHaveBeenCalledTimes(attempted + 1);
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenLastCalledWith(invoice.id, current.billingReconciliationUpdatedAt, {
      [updated.id]: updated.updatedAt,
    });
  });

  it.each(['same invoice', 'changed invoice'] as const)('retries the task check before linking and then rechecks the invoice (%s)', async scenario => {
    const task = createTask({ id: 341, title: 'Работа для сверки', billingStatus: 'unbilled' });
    const tasks = [task];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: task.clientId, description: 'Состав для повторной сверки', billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для сверки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText(invoice.description);
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    await waitFor(() => expect(link).toHaveProperty('disabled', false));

    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Задачи временно недоступны.'));
    fireEvent.click(link);
    const retry = await dialog.findByRole('button', { name: 'Повторить проверку выбранных задач' });
    expect(link).toHaveProperty('disabled', true);
    expect(dialog.queryByRole('button', { name: 'Обновить задачи и счёт' })).toBeNull();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    const invoiceReads = apiMock.getInvoice.mock.calls.length;
    const invoiceListReads = apiMock.getInvoices.mock.calls.length;

    const updated = { ...task, title: 'Уточнённая работа', updatedAt: '2026-11-01T09:15:00Z' };
    tasks[0] = updated;
    fireEvent.click(retry);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    expect(await dialog.findByRole('checkbox', { name: /^Уточнённая работа/ })).toHaveProperty('checked', true);
    expect(dialog.getByText(invoice.description)).toBeTruthy();
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceListReads);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    if (scenario === 'changed invoice') {
      apiMock.getInvoice.mockResolvedValueOnce({ ...invoice, billingReconciliationUpdatedAt: '2026-11-01T10:00:00Z' });
      fireEvent.click(link);
      await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    } else {
      apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...updated, billingInvoiceId: invoice.id }]);
      fireEvent.click(link);
      await dialog.findByText('К счёту №СВ-987 привязано задач: 1.');
      expect(dialogMock.confirm).toHaveBeenCalledOnce();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id, invoice.billingReconciliationUpdatedAt, {
        [updated.id]: updated.updatedAt,
      });
    }
  });

  it.each(['allowed', 'denied', 'task missing'] as const)('explains removed selections and checks invoice access (%s)', async access => {
    const first = createTask({ id: 341, title: 'Работа для сверки', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 342, title: 'Работа для проверки счёта' });
    const tasks = [first, second];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, description: 'Состав счёта' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockImplementation(async id => {
      if (id === 987) return invoice;
      if (access === 'denied') return { ...invoice, id: 988, clientId: 999, number: 'Чужой счёт' };
      return { ...invoice, id: 988, number: 'СВ-988' };
    });
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '2 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для сверки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Работа для проверки счёта/ }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText(invoice.description);
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    await waitFor(() => expect(link).toHaveProperty('disabled', false));

    const updated = { ...first, title: 'Уточнённая работа', updatedAt: '2026-11-01T09:15:00Z' };
    tasks[0] = updated;
    tasks[1] = { ...second, clientId: access === 'task missing' ? 999 : second.clientId,
      billingStatus: 'invoiced', billingInvoiceId: 988 };
    fireEvent.click(link);

    expect(await dialog.findByText(/Выбранные задачи изменились. Снято отметок: 1/)).toBeTruthy();
    const changes = dialog.getByText('Какие задачи изменились (2)').closest('details')!;
    changes.open = true;
    expect(within(changes).getByText(/Уточнённая работа.*Ручная отметка сохранена/)).toBeTruthy();
    expect(within(changes).getByRole('link', { name: 'Открыть задачу №341 в новой вкладке' }).getAttribute('href')).toBe('/tasks/341');
    expect(apiMock.getInvoice).not.toHaveBeenCalledWith(988, expect.anything());
    if (access === 'task missing') {
      expect(within(changes).getByText(/№342.*Задача больше недоступна для сверки. Отметка снята/)).toBeTruthy();
      expect(within(changes).queryByText(/Работа для проверки счёта/)).toBeNull();
      expect(within(changes).queryByRole('link', { name: /№342/ })).toBeNull();
    } else {
      expect(within(changes).getByText(/Работа уже привязана к другому счёту. Отметка снята/)).toBeTruthy();
      expect(within(changes).getByRole('link', { name: /№342/ }).getAttribute('href')).toBe('/tasks/342');
      fireEvent.click(within(changes).getByRole('button', { name: 'Проверить доступ к счёту' }));
      if (access === 'allowed') {
        expect((await within(changes).findByRole('link', { name: 'Открыть счёт №СВ-988' })).getAttribute('href')).toBe('/invoices/988');
      } else {
        expect(await within(changes).findByText(/Не удалось подтвердить доступ к счёту/)).toBeTruthy();
        expect(within(changes).queryByText('Чужой счёт')).toBeNull();
      }
    }
    expect(await dialog.findByRole('checkbox', { name: /^Уточнённая работа/ })).toHaveProperty('checked', true);
    expect(dialog.queryByRole('checkbox', { name: /Работа для проверки счёта/ })).toBeNull();
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...updated, billingInvoiceId: invoice.id }]);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    fireEvent.click(link);
    await dialog.findByText('К счёту №СВ-987 привязано задач: 1.');
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id, null, { [updated.id]: updated.updatedAt });
  });

  it.each(['partial', 'all', 'linked during check', 'mixed', 'retry check', 'other invoice check failed', 'prior results changed', 'case changed', 'billing changed', 'cancelled', 'unavailable'] as const)('checks the saved invoice links after a lost response (%s)', async outcome => {
    const linkedDuringCheck = outcome === 'linked during check';
    const allLinked = outcome === 'all' || linkedDuringCheck;
    const partialCheck = outcome === 'other invoice check failed' || outcome === 'prior results changed';
    const mixed = outcome === 'mixed' || partialCheck;
    const first = createTask({ id: 341, title: 'Работа для сверки', clientCaseTitle: 'Сверяемое дело', billingStatus: 'unbilled' });
    const second = createTask({ ...first, id: 342, title: 'Работа уже учтена' });
    const third = createTask({ ...first, id: 343, title: 'Работа в другом счёте' });
    const caseChanged = outcome === 'case changed';
    const billingChanged = outcome === 'billing changed';
    const cancelled = outcome === 'cancelled';
    const unavailable = outcome === 'unavailable';
    const verifyThird = mixed || caseChanged || billingChanged || cancelled || unavailable;
    const tasks = verifyThird ? [first, second, third] : [first, second];
    const original = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, clientCaseId: first.clientCaseId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      description: 'Старый состав' };
    const current = { ...original, description: 'Обновлённый состав', billingReconciliationUpdatedAt: '2026-11-01T09:00:00Z' };
    const taskVersion = '2026-11-01T09:15:00Z';
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([original]));
    apiMock.getInvoice.mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValue(current);
    apiMock.bulkLinkTaskBillingInvoice.mockImplementationOnce(async () => {
      tasks[0] = outcome === 'all'
        ? { ...first, billingStatus: 'invoiced', billingInvoiceId: original.id }
        : { ...first, updatedAt: taskVersion };
      tasks[1] = { ...second, billingStatus: 'invoiced', billingInvoiceId: original.id };
      if (mixed) tasks[2] = { ...third, billingStatus: 'invoiced', billingInvoiceId: 988 };
      if (caseChanged) tasks[2] = { ...third, clientCaseId: 104, clientCaseTitle: 'Другое дело' };
      if (billingChanged) tasks[2] = { ...third, billingStatus: 'internal' };
      if (cancelled) tasks[2] = { ...third, status: 'cancelled' };
      if (unavailable) tasks[2] = { ...third, clientId: 9999 };
      throw new Error('Ответ сервера не получен.');
    });
    if (!allLinked) apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...first, billingInvoiceId: original.id }]);
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal(tasks, { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(screen.getByRole('button', { name: `${tasks.length} задачи без счёта у 1 клиента` }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для сверки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    if (caseChanged) {
      const filter = await dialog.findByRole('button', { name: 'Сверить задачи и счета по делу: Сверяемое дело' });
      await waitFor(() => expect(filter).toHaveProperty('disabled', false));
      fireEvent.click(filter);
    }
    const select = await dialog.findByRole('button', { name: 'Выбрать все задачи: Сверяемое дело на странице' });
    await waitFor(() => expect(select).toHaveProperty('disabled', false));
    fireEvent.click(select);
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    await dialog.findByText('Старый состав');
    const link = dialog.getByRole<HTMLButtonElement>('button', { name: 'Привязать к счёту' });
    fireEvent.click(link);
    const reload = await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
    const ownerPicker = dialog.getByRole<HTMLInputElement>('combobox', { name: 'Перейти к другому контрагенту' });
    expect(ownerPicker.disabled).toBe(true);
    expect(dialog.getByText(/Перед переходом к другому контрагенту проверьте результат привязки/)).toBeTruthy();
    expect(link.disabled).toBe(true);
    expect(dialog.getByRole<HTMLButtonElement>('button', { name: 'Отметить как внутренние' }).disabled).toBe(true);
    if (linkedDuringCheck) {
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let linked = false;
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
        const page = await readTasks(...args);
        if (!linked && args[0]?.billingStatus === 'unbilled' && args[0].taskIds?.includes(first.id)) {
          expect(page.items.some(task => task.id === first.id)).toBe(true);
          linked = true;
          tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: original.id };
        }
        return page;
      });
    }
    if (partialCheck) {
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let failed = false;
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
        const params = args[0];
        if (!failed && params?.status === 'all' && params.taskIds?.length === 1 && params.taskIds[0] === third.id && !params.billingInvoiceId) {
          failed = true;
          throw new Error('Дополнительная проверка временно недоступна.');
        }
        return readTasks(...args);
      });
    }
    if (outcome === 'retry check') {
      dialogMock.confirm.mockResolvedValueOnce(false);
      await act(async () => {
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Сверка по клиенту' }), { key: 'Escape' });
      });
      expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
        title: 'Закрыть сверку до проверки привязки?', cancelLabel: 'Остаться в сверке',
      }));
      expect(dialog.getByRole('button', { name: 'Обновить задачи и счёт' })).toBe(reload);
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let invalidReads = 0;
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
        if (args[0]?.billingInvoiceId === original.id) {
          invalidReads += 1;
          if (invalidReads === 1) throw new Error('Список связей временно недоступен.');
          if (invalidReads === 2) return { ...await readTasks(...args), page: 2 };
        }
        return readTasks(...args);
      });
      fireEvent.click(reload);
      await dialog.findByText('Не удалось проверить связи со счётом №СВ-987. Обновите задачи и счёт ещё раз.');
      expect(link.disabled).toBe(true);
      expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить задачи и счёт' }));
      await dialog.findByText('Не удалось проверить связи со счётом №СВ-987. Обновите задачи и счёт ещё раз.');
      expect(invalidReads).toBe(2);
      expect(link.disabled).toBe(true);
      expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить задачи и счёт' }));
    expect(await dialog.findByText('Обновлённый состав')).toBeTruthy();
    const checkedIds = (verifyThird ? [first, second, third] : [first, second]).map(task => task.id);
    const receipt = within(await dialog.findByRole('region', { name: 'Итог последней проверки привязки' }));
    const confirmedLink = await receipt.findByRole('link', { name: 'Открыть задачу №342 в новой вкладке' });
    expect(confirmedLink.getAttribute('href')).toBe('/tasks/342');
    expect(confirmedLink.getAttribute('target')).toBe('_blank');
    const recoveredNotice = confirmedLink.closest<HTMLElement>('[role="status"]')!;
    expect(within(recoveredNotice).getByRole('link', { name: 'Открыть счёт из итога в новой вкладке' }).getAttribute('href')).toBe('/invoices/987');
    if (allLinked) {
      expect(await dialog.findByText('У этого контрагента нет доступных платных задач без счёта.')).toBeTruthy();
      expect(dialog.queryByRole('button', { name: 'Показать все задачи без счёта' })).toBeNull();
    }
    expect(ownerPicker.disabled).toBe(false);
    expect(recoveredNotice.textContent).toContain(`№${second.id}`);
    const firstTaskLink = within(recoveredNotice as HTMLElement).getByRole('link', { name: `Открыть задачу №${first.id} в новой вкладке` });
    expect(firstTaskLink.getAttribute('href')).toBe(`/tasks/${first.id}`);
    expect(firstTaskLink.getAttribute('target')).toBe('_blank');
    expect(firstTaskLink.closest('p')?.textContent?.includes('Остались без счёта:')).toBe(!allLinked);
    expect(recoveredNotice.textContent?.includes('Задач без счёта среди проверенных: 1.')).toBe(!allLinked);
    expect(recoveredNotice.textContent?.includes('Уже включены в другой счёт задачи: №343.')).toBe(outcome === 'mixed');
    expect(recoveredNotice.textContent?.includes('Нужно проверить отдельно задачи: №343.')).toBe(partialCheck);
    const otherInvoiceLink = within(recoveredNotice as HTMLElement).queryByRole('link', { name: 'Открыть задачу №343 в новой вкладке' });
    expect(otherInvoiceLink?.getAttribute('href') ?? null).toBe(verifyThird && !unavailable && !partialCheck ? '/tasks/343' : null);
    if (unavailable) {
      expect(recoveredNotice.textContent).toContain('Недоступны в сверке этого контрагента: №343. Их связь со счётом не подтверждена.');
      expect(dialog.queryByRole('button', { name: 'Повторить проверку привязки' })).toBeNull();
      expect(link.disabled).toBe(false);
    }
    if (cancelled) {
      expect(otherInvoiceLink?.closest('li')?.textContent).toContain('Задача отменена');
      expect(recoveredNotice.textContent).not.toContain('Задачи без счёта вне проверенного отбора');
      expect(dialog.queryByRole('button', { name: 'Повторить проверку привязки' })).toBeNull();
    }
    if (billingChanged) {
      expect(otherInvoiceLink?.closest('li')?.textContent).toContain('Внутренняя задача');
      expect(dialog.queryByRole('button', { name: 'Повторить проверку привязки' })).toBeNull();
    }
    if (caseChanged) {
      expect(recoveredNotice.textContent).toContain('Задачи без счёта вне проверенного отбора: №343.');
      expect(dialog.queryByRole('button', { name: 'Повторить проверку привязки' })).toBeNull();
    }
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      billingInvoiceId: original.id, clientId: first.clientId, status: 'all', taskIds: checkedIds,
      page: 1, pageSize: checkedIds.length,
    }), expect.anything());
    expect(dialog.getByText(`Выбрано задач: ${allLinked ? 0 : 1}`)).toBeTruthy();
    expect(dialog.queryByText(/Сняты отметки с задач, которых больше нет в сверке/)).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
    if (outcome === 'mixed') {
      const summary = dialog.getByRole('region', { name: 'Итог последней проверки привязки' });
      const readInvoice = apiMock.getInvoice.getMockImplementation()!;
      apiMock.getInvoice.mockImplementation((id, options) => id === 988
        ? Promise.resolve({ ...current, id: 988, number: 'ДРУГОЙ-988', clientId: 9999 })
        : readInvoice(id, options));
      expect(within(summary).queryByRole('link', { name: 'Открыть счёт №ДРУГОЙ-988' })).toBeNull();
      fireEvent.click(within(summary).getByRole('button', { name: 'Проверить доступ к счёту' }));
      expect(await within(summary).findByText('Не удалось подтвердить доступ к счёту.')).toBeTruthy();
      expect(within(summary).queryByRole('link', { name: 'Открыть счёт №ДРУГОЙ-988' })).toBeNull();
      apiMock.getInvoice.mockImplementation((id, options) => id === 988
        ? Promise.resolve({ ...current, id: 988, number: 'ДРУГОЙ-988' })
        : readInvoice(id, options));
      fireEvent.click(within(summary).getByRole('button', { name: 'Повторить проверку счёта' }));
      const otherInvoice = await within(summary).findByRole('link', { name: 'Открыть счёт №ДРУГОЙ-988' });
      expect(otherInvoice.getAttribute('href')).toBe('/invoices/988');
      expect(otherInvoice.getAttribute('target')).toBe('_blank');
      expect(apiMock.getInvoice).toHaveBeenLastCalledWith(988, { signal: expect.any(AbortSignal) });
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить' }));
      expect(await dialog.findByText('Обновлённый состав')).toBeTruthy();
      expect(within(summary).queryByRole('link', { name: 'Открыть счёт №ДРУГОЙ-988' })).toBeNull();
      expect(within(summary).getByRole('link', { name: 'Открыть задачу №343 в новой вкладке' })).toBeTruthy();
      await waitFor(() => expect(link.disabled).toBe(false));
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      fireEvent.click(within(summary).getByRole('button', { name: 'Скрыть итог' }));
      expect(dialog.queryByRole('region', { name: 'Итог последней проверки привязки' })).toBeNull();
    }
    if (partialCheck) {
      const summary = dialog.getByRole('region', { name: 'Итог последней проверки привязки' });
      expect(within(summary).getByText(/Завершите проверку предыдущей привязки/)).toBeTruthy();
      const draft = dialog.getByRole<HTMLButtonElement>('button', { name: 'Подготовить новый счёт' });
      const markInternal = dialog.getByRole<HTMLButtonElement>('button', { name: 'Отметить как внутренние' });
      expect(link.disabled).toBe(true);
      expect(draft.disabled).toBe(true);
      expect(markInternal.disabled).toBe(true);
      fireEvent.click(link);
      fireEvent.click(draft);
      fireEvent.click(markInternal);
      expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
      expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: 'Отметить задачи как внутренние' })).toBeNull();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
      fireEvent.click(within(summary).getByRole('button', { name: 'Свернуть подробности' }));
      expect(within(summary).getByRole('button', { name: 'Показать подробности' }).getAttribute('aria-expanded')).toBe('false');
      expect(within(summary).queryByRole('link', { name: 'Открыть задачу №342 в новой вкладке' })).toBeNull();
      expect(within(summary).getByText(/По счёту №СВ-987 ещё нужно проверить 1/)).toBeTruthy();
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let failedAgain = false;
      apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
        if (!failedAgain && args[0]?.billingInvoiceId === original.id && args[0].taskIds?.includes(third.id)) {
          failedAgain = true;
          throw new Error('Список связей снова недоступен.');
        }
        return readTasks(...args);
      });
      const readsBeforeRefresh = apiMock.getTaskJournalItems.mock.calls.length;
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить' }));
      expect(await dialog.findByText(/Не удалось проверить связи со счётом №СВ-987/)).toBeTruthy();
      const refreshReads = apiMock.getTaskJournalItems.mock.calls.slice(readsBeforeRefresh).map(([params]) => params);
      expect(refreshReads.flatMap(params => params?.taskIds ?? [])).toEqual(expect.arrayContaining([first.id, second.id, third.id]));
      expect(within(summary).getByRole('link', { name: 'Открыть задачу №342 в новой вкладке' })).toBeTruthy();
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
      expect(link.disabled).toBe(true);
      expect(draft.disabled).toBe(true);
      expect(markInternal.disabled).toBe(true);
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      if (outcome === 'prior results changed') {
        tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: original.id };
        tasks[1] = { ...second, updatedAt: taskVersion };
      }
      const readsBeforeRetry = apiMock.getTaskJournalItems.mock.calls.length;
      const retry = dialog.getByRole<HTMLButtonElement>('button', { name: 'Повторить проверку привязки' });
      expect(retry.disabled).toBe(false);
      fireEvent.click(retry);
      expect(dialog.getByRole('link', { name: 'Открыть задачу №342 в новой вкладке' })).toBeTruthy();
      const verified = await dialog.findByRole('link', { name: 'Открыть задачу №343 в новой вкладке' });
      expect(verified.getAttribute('href')).toBe('/tasks/343');
      expect(dialog.queryByRole('button', { name: 'Повторить проверку привязки' })).toBeNull();
      expect(dialog.queryByText(/Не удалось проверить связи со счётом №СВ-987/)).toBeNull();
      const retryReads = apiMock.getTaskJournalItems.mock.calls.slice(readsBeforeRetry).map(([params]) => params);
      expect(retryReads.filter(params => params?.billingInvoiceId === original.id && params.taskIds)).toEqual([
        expect.objectContaining({ taskIds: [first.id, second.id, third.id], page: 1, pageSize: 3 }),
      ]);
      expect(retryReads.flatMap(params => params?.taskIds ?? [])).toEqual(expect.arrayContaining([first.id, second.id, third.id]));
      expect(within(summary).getByText('Задач без счёта среди проверенных: 1.')).toBeTruthy();
      if (outcome === 'prior results changed') {
        const latest = within(summary).getByRole('link', { name: 'Открыть задачу №341 в новой вкладке' });
        const withoutInvoice = within(summary).getByRole('link', { name: 'Открыть задачу №342 в новой вкладке' });
        expect(latest.closest('p')?.textContent).toContain('Связь со счётом №СВ-987 подтверждена');
        expect(withoutInvoice.closest('p')?.textContent).toContain('Остались без счёта:');
        expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
        expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
        return;
      }
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(link.disabled).toBe(false));
      expect(draft.disabled).toBe(false);
      expect(markInternal.disabled).toBe(false);
    }
    if (allLinked) {
      expect(link.disabled).toBe(true);
      return;
    }
    fireEvent.click(link);
    await waitFor(() => expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenLastCalledWith(
      current.id, current.billingReconciliationUpdatedAt, { [first.id]: taskVersion }));
  });

  it('searches by invoice line and keeps the reviewed work across search results', async () => {
    const first = createTask({ id: 341, title: 'Подготовка заявления', clientCaseTitle: 'Сверяемое дело',
      billingStatus: 'unbilled', billingContractId: 101, billingContractNumber: 'А-101' });
    const second = createTask({ ...first, id: 342, title: 'Подача заявления' });
    const other = createTask({ ...first, id: 343, title: 'Подготовка жалобы', billingContractId: 102, billingContractNumber: 'Б-102' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Completed',
      clientId: first.clientId, clientCaseId: first.clientCaseId, lineItems: [
        { id: 1, name: 'Подача заявления', quantity: 1, unit: 'усл', price: 1000 },
        { id: 2, name: 'Работа с другим названием', quantity: 1, unit: 'усл', price: 0 },
      ] };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([first, second, other], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '3 задачи без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Выбрать все задачи: Сверяемое дело · Договор №А-101 на странице' }));
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect((dialog.getByRole('checkbox', { name: /Подготовка жалобы/ }) as HTMLInputElement).checked).toBe(false);

    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    const positionSearch = await dialog.findByRole('button', { name: 'Найти задачи по позиции 1 «Подача заявления»' });
    const search = dialog.getByRole('searchbox', { name: 'Поиск задач клиента' });
    const invoiceReads = apiMock.getInvoices.mock.calls.length;
    fireEvent.click(positionSearch);
    expect(search).toHaveProperty('value', 'Подача заявления');
    expect(document.activeElement).toBe(search);
    expect(await dialog.findByRole('checkbox', { name: /Подача заявления/ })).toHaveProperty('checked', true);
    expect(dialog.queryByRole('checkbox', { name: /Подготовка заявления/ })).toBeNull();
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(dialog.getByText('Выбрано вне текущего списка (1)')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: first.clientId, billingStatus: 'unbilled', page: 1, search: 'Подача заявления',
    }), expect.anything());
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: first.clientId, billingStatus: 'unbilled', page: 1, taskIds: [341, 342],
    }), expect.anything());

    const otherPosition = dialog.getByRole('button', { name: 'Найти задачи по позиции 2 «Работа с другим названием»' });
    await waitFor(() => expect(otherPosition).toHaveProperty('disabled', false));
    fireEvent.click(otherPosition);
    expect(await dialog.findByText('По этому запросу задач без счёта не найдено.')).toBeTruthy();
    expect(dialog.getByText('Выбрано вне текущего списка (2)')).toBeTruthy();

    const reset = dialog.getByRole('button', { name: 'Сбросить поиск задач' });
    await waitFor(() => expect(reset).toHaveProperty('disabled', false));
    fireEvent.change(search, { target: { value: '  жалобы  ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Найти задачи клиента' }));
    expect(await dialog.findByRole('checkbox', { name: /Подготовка жалобы/ })).toHaveProperty('checked', false);
    await waitFor(() => expect(reset).toHaveProperty('disabled', false));
    fireEvent.click(dialog.getByRole('button', { name: 'Сбросить поиск задач' }));
    expect(await dialog.findByRole('checkbox', { name: /Подготовка заявления/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /Подача заявления/ })).toHaveProperty('checked', true);
    expect(apiMock.getInvoices).toHaveBeenCalledTimes(invoiceReads);
    expect(apiMock.getInvoice).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('requires manual review of the same name across pages, including before linking', async () => {
    const first = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
    const repeated = createTask({ ...first, id: 800, title: ' ПОДГОТОВКА  заявления ' });
    const unique = createTask({ ...first, id: 801, title: 'Отправка документов' });
    const tasks = [first, ...Array.from({ length: 99 }, (_, i) => createTask({
      ...first, id: 701 + i, title: `Работа ${i + 1}`,
    })), repeated, unique];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, lineItems: [first.title, unique.title].map((name, index) => ({
        id: index + 1, name, quantity: 1, unit: 'шт', price: 500,
      })) };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /№700/ }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Следующие задачи' }));
    const repeatedCheckbox = await dialog.findByRole('checkbox', { name: /№800/ });
    expect(within(repeatedCheckbox.closest('li')!).getByText('Название повторяется в счёте или среди задач для сверки')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await waitFor(() => expect(dialog.getByRole('checkbox', { name: /№801/ })).toHaveProperty('checked', true));
    expect(repeatedCheckbox).toHaveProperty('checked', false);
    fireEvent.click(dialog.getByText('Выбрано вне текущего списка (1)'));
    fireEvent.click(dialog.getByRole('button', { name: 'Снять отметку с задачи №700' }));
    const quickMatch = dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' });
    fireEvent.click(quickMatch);
    fireEvent.click(await dialog.findByText('Совпадения для ручной проверки (1)'));
    expect(dialog.getByText(/У клиента есть несколько задач с таким названием/)).toBeTruthy();
    expect(repeatedCheckbox).toHaveProperty('checked', false);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: first.clientId, billingStatus: 'unbilled', status: 'all', page: 1, pageSize: 200,
    }), expect.objectContaining({ cache: 'no-store' }));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    tasks.shift();
    fireEvent.click(quickMatch);
    await waitFor(() => expect(repeatedCheckbox).toHaveProperty('checked', true));
    tasks.unshift(first);
    fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));
    await dialog.findByText(/Сняты быстрые отметки, которые больше не удалось подтвердить: 1/);
    expect(repeatedCheckbox).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№801/ })).toHaveProperty('checked', true);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    fireEvent.click(repeatedCheckbox);
    expect(repeatedCheckbox).toHaveProperty('checked', true);
  });

  it.each(['complete', 'changed', 'large', 'wrong page'] as const)('checks already linked names before quick selection (%s)', async scenario => {
    const first = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
    const unique = createTask({ ...first, id: 701, title: 'Отправка документов' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, lineItems: [first.title, unique.title].map((name, index) => ({
        id: index + 1, name, quantity: 1, unit: 'шт', price: 500,
      })) };
    const earlierLinks = Array.from({ length: 200 }, (_, index) => createTask({
      ...first, id: 1000 + index, title: `Связанная работа ${index + 1}`, billingStatus: 'invoiced', billingInvoiceId: invoice.id,
    }));
    const lastLink = { ...earlierLinks[0], id: 1200, title: ' ПОДГОТОВКА  заявления ' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([first, unique], { billingAnalysisMode: true });
    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    apiMock.getTaskJournalItems.mockImplementation(async (...args) => {
      const params = args[0];
      if (params?.billingInvoiceId !== invoice.id) return readTasks(...args);
      return params.page === 1
        ? { items: earlierLinks, total: scenario === 'large' ? 601 : 201, page: 1, pageSize: 200 }
        : { items: [lastLink], total: scenario === 'changed' ? 202 : 201,
          page: scenario === 'wrong page' ? 1 : 2, pageSize: 200 };
    });
    fireEvent.click(screen.getByRole('button', { name: /2 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Снять все отметки' }));
    expect(apiMock.getTaskJournalItems.mock.calls.some(([params]) => params?.billingInvoiceId === invoice.id)).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (2)' }));

    if (scenario === 'complete') {
      expect(await dialog.findByText('Задача с таким названием уже привязана к счёту')).toBeTruthy();
      expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    } else {
      expect(await dialog.findByText(scenario === 'large' ? /слишком много связанных задач/ : /Не удалось проверить задачи/)).toBeTruthy();
      expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', false);
    }
    const repeated = dialog.getByRole('checkbox', { name: /№700/ });
    expect(repeated).toHaveProperty('checked', false);
    expect(apiMock.getTaskJournalItems.mock.calls.filter(([params]) => params?.billingInvoiceId === invoice.id)
      .map(([params]) => [params?.page, params?.search])).toEqual(scenario === 'large' ? [[1, undefined]] : [[1, undefined], [2, undefined]]);
    fireEvent.click(repeated);
    expect(repeated).toHaveProperty('checked', true);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each([
    'switch', 'unavailable', 'changed invoice cases', 'missing from list', 'detail denied', 'list denied',
    'temporary detail failure', 'concurrent refresh', 'shrunk invoice page', 'invoice moved to last page',
  ] as const)(
    'rechecks quick selections when the invoice is replaced or refreshed (%s)', async scenario => {
    const automatic = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
    const manual = createTask({ ...automatic, id: 701, title: 'Отправка документов' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: automatic.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [{ id: 1, name: automatic.title, quantity: 1, unit: 'шт', price: 500 }],
    };
    const other = { ...invoice, id: 988, number: 'СВ-988' };
    const invoiceMoved = scenario === 'invoice moved to last page';
    const pageShrunk = invoiceMoved || scenario === 'shrunk invoice page';
    if (pageShrunk) {
      const firstPage = [other, ...Array.from({ length: 24 }, (_, i) => ({ ...other, id: 2000 + i, number: `ТЕСТ-${i}` }))];
      apiMock.getInvoices.mockImplementation(async params => params?.page === 2
        ? reconciliationInvoicePage([invoice], 2, 26)
        : reconciliationInvoicePage(firstPage, 1, 26));
    } else {
      apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice, other]));
    }
    apiMock.getInvoice.mockResolvedValueOnce(invoice);
    if (scenario === 'unavailable') {
      apiMock.getInvoice.mockRejectedValueOnce(new ApiHttpFailure(404, 'Счёт недоступен.'));
    } else if (scenario === 'changed invoice cases') {
      apiMock.getInvoice.mockResolvedValueOnce({ ...invoice, clientCaseIds: [901] });
    }
    apiMock.getInvoice.mockResolvedValue(other);
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal([automatic, manual], { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(screen.getByRole('button', { name: /2 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Отправка документов' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    const picker = await dialog.findByRole('combobox', { name: /^Счёт для сверки/ });
    if (pageShrunk) {
      fireEvent.click(await dialog.findByRole('button', { name: 'Следующие счета' }));
      await waitFor(() => expect(dialog.getByRole('button', { name: 'Предыдущие счета' })).toHaveProperty('disabled', false));
    }
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    const namedMatches = await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
    fireEvent.click(namedMatches);
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await dialog.findByText('Выбрано задач: 2');
    fireEvent.click(namedMatches);

    if (scenario === 'switch') {
      fireEvent.click(picker);
      fireEvent.click(await screen.findByRole('option', { name: /СВ-988/ }));
    } else if (scenario === 'unavailable' || scenario === 'changed invoice cases') {
      fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));
      await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
      expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
      expect(dialog.getByText('Счёт изменился или недоступен. Выберите счёт заново.')).toBeTruthy();
      if (scenario === 'changed invoice cases') {
        expect(dialog.getByText('Список дел в счёте изменился. Обновите задачи и счёт перед привязкой.')).toBeTruthy();
      }
    } else if (pageShrunk) {
      let finishInvoiceRefresh!: () => void;
      const lastPage = reconciliationInvoicePage([invoiceMoved ? invoice : other]);
      apiMock.getInvoices.mockImplementationOnce(() => new Promise(resolve => {
        finishInvoiceRefresh = () => resolve(lastPage);
      })).mockResolvedValue(lastPage);
      let finishInvoiceDetail!: () => void;
      if (invoiceMoved) {
        apiMock.getInvoice.mockImplementationOnce(() => new Promise(resolve => {
          finishInvoiceDetail = () => resolve(invoice);
        }));
      }
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета' }));
      await waitFor(() => expect(finishInvoiceRefresh).toBeDefined());
      expect(dialog.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', true);
      expect(dialog.getByRole('button', { name: 'Отметить как внутренние' })).toHaveProperty('disabled', true);
      await act(async () => finishInvoiceRefresh());
      if (invoiceMoved) {
        await waitFor(() => expect(finishInvoiceDetail).toBeDefined());
        expect(apiMock.getInvoice).toHaveBeenLastCalledWith(invoice.id, expect.anything());
        expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', true);
        expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
        await act(async () => finishInvoiceDetail());
        await waitFor(() => expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', false));
        expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
      } else {
        await dialog.findByText('Выбрано задач: 1');
        expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
        expect(dialog.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', false);
      }
      expect(dialog.queryByRole('button', { name: 'Предыдущие счета' })).toBeNull();
    } else if (scenario === 'concurrent refresh') {
      const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
      let finishSelectionRefresh: (() => void) | undefined;
      apiMock.getTaskJournalItems.mockImplementation((params, options) => {
        if (!params?.taskIds?.includes(automatic.id) || !params.taskIds.includes(manual.id)) {
          return readTasks(params, options);
        }
        return new Promise(resolve => {
          finishSelectionRefresh = () => resolve(readTasks(params, options));
        });
      });
      apiMock.getInvoices.mockResolvedValueOnce(reconciliationInvoicePage([other]));
      const refresh = dialog.getByRole('button', { name: /^Обновить$/ });
      fireEvent.click(refresh);
      await waitFor(() => expect(finishSelectionRefresh).toBeDefined());
      await dialog.findByText('Сняты быстрые отметки по прежнему счёту: 1. Ручные отметки сохранены.');
      await act(async () => finishSelectionRefresh?.());
      await dialog.findByText('Выбрано задач: 1');
      await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
    } else {
      if (scenario === 'missing from list') {
        apiMock.getInvoices.mockResolvedValueOnce(reconciliationInvoicePage([other]));
      } else if (scenario === 'list denied') {
        apiMock.getInvoices.mockRejectedValueOnce(new ApiHttpFailure(403, 'Список счетов недоступен.'));
      } else {
        apiMock.getInvoice.mockRejectedValueOnce(scenario === 'detail denied'
          ? new ApiHttpFailure(403, 'Счёт недоступен.') : new Error('Счёт временно недоступен.'));
      }
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета' }));
      expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
      if (scenario === 'temporary detail failure') {
        const retry = await dialog.findByRole('button', { name: 'Повторить загрузку состава счёта' });
        expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', true);
        expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
        apiMock.getInvoice.mockResolvedValueOnce(invoice);
        fireEvent.click(retry);
        await waitFor(() => expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', false));
      }
    }
    if (scenario !== 'temporary detail failure' && !invoiceMoved) {
      expect(await dialog.findByText('Сняты быстрые отметки по прежнему счёту: 1. Ручные отметки сохранены.')).toBeTruthy();
      expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', false);
    }
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    if (scenario === 'shrunk invoice page') {
      fireEvent.click(dialog.getByRole('button', { name: 'Подготовить новый счёт' }));
      await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        billingTaskIds: [manual.id],
      })));
    }
  });

  it.each(['refresh tasks', 'prepare draft', 'refresh invoice'] as const)('drops only changed quick marks after a refresh (%s)', async scenario => {
    const automatic = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled', result: 'Исходный результат' });
    const manual = createTask({ ...automatic, id: 701, title: 'Отправка документов' });
    const unchanged = createTask({ ...automatic, id: 702, title: 'Подготовка запроса' });
    const tasks = [automatic, manual, unchanged];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: automatic.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [automatic, unchanged].map((task, index) => ({
        id: index + 1, name: task.title, quantity: 1, unit: 'шт', price: 500,
      })),
    };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal(tasks, { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(screen.getByRole('button', { name: /3 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Отправка документов' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    const matches = await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
    fireEvent.click(matches);
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (2)' }));
    await dialog.findByText('Выбрано задач: 3');
    fireEvent.click(matches);

    const version = '2026-11-15T08:00:00.0000000Z';
    const draft = dialog.getByRole('button', { name: 'Подготовить новый счёт' });
    const invoiceRefresh = scenario === 'refresh invoice';
    if (invoiceRefresh) {
      apiMock.getInvoice.mockResolvedValueOnce({
        ...invoice, billingReconciliationUpdatedAt: version,
        lineItems: [{ ...invoice.lineItems[0], quantity: 2 }, invoice.lineItems[1]],
      });
      fireEvent.click(dialog.getByRole('button', { name: 'Обновить счета' }));
      expect(draft).toHaveProperty('disabled', true);
      await dialog.findByText('Сняты быстрые отметки, которые больше не удалось подтвердить: 1. Изменился состав счёта.');
    } else {
      tasks[0] = { ...automatic, result: 'Новый результат', updatedAt: version };
      tasks[1] = { ...manual, result: 'Ручная отметка сохраняется', updatedAt: version };
      fireEvent.click(scenario === 'refresh tasks' ? dialog.getByRole('button', { name: 'Обновить задачи' }) : draft);
      await dialog.findByText('Сняты быстрые отметки с изменившихся задач: 1.');
    }
    const changed = dialog.getByText(`Какие задачи изменились (${scenario === 'prepare draft' ? 2 : 1})`).closest('details')!;
    changed.open = true;
    const review = within(changed);
    expect(review.getByRole('link', { name: /№700/ }).getAttribute('href')).toBe('/tasks/700');
    expect(review.getByText(invoiceRefresh ? /Изменился счёт или его позиция/ : /Проверьте совпадение с позицией счёта вручную/)).toBeTruthy();
    if (scenario === 'prepare draft') {
      expect(review.getByRole('link', { name: /№701/ }).getAttribute('href')).toBe('/tasks/701');
      expect(review.getByText(/Данные обновлены\. Ручная отметка сохранена\./)).toBeTruthy();
    }
    expect(await dialog.findByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /№702/ })).toHaveProperty('checked', true);
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    const prepare = dialog.getByRole('button', { name: 'Подготовить новый счёт' });
    await waitFor(() => expect(prepare).toHaveProperty('disabled', false));
    fireEvent.click(prepare);
    expect((await dialog.findByText(/^В выборке остались задачи, отмеченные по совпадению со старым счётом/)).getAttribute('role')).toBe('alert');
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    expect(dialog.getByRole('checkbox', { name: /№702/ })).toHaveProperty('checked', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Снять отметки по совпадениям (1)' }));
    expect(dialog.queryByText(/^В выборке остались задачи, отмеченные по совпадению со старым счётом/)).toBeNull();
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /№702/ })).toHaveProperty('checked', false);
    fireEvent.click(prepare);
    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      billingTaskIds: [manual.id],
      expectedBillingTaskUpdatedAtById: { [manual.id]: invoiceRefresh ? manual.updatedAt : version },
    })));
  });

  it.each(['new operation', 'resume'])('keeps invoice matches out of bulk billing (%s)', async mode => {
    const matched = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
    const manual = createTask({ ...matched, id: 701, title: 'Отправка документов' });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 500, type: 'Income', status: 'Pending',
      clientId: matched.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [{ id: 1, name: matched.title, quantity: 1, unit: 'шт', price: 500 }],
    };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([matched, manual], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: /2 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Отправка документов' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    const name = mode === 'resume' ? 'Продолжить смену учёта' : 'Отметить как внутренние';
    if (mode === 'resume') {
      apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({ requested: 1, updated: 0, unchanged: 0, skipped: 0, conflicted: 1,
        items: [{ id: manual.id, outcome: 'conflict', reason: 'versionConflict', updatedAt: manual.updatedAt }],
      });
      const initial = dialog.getByRole('button', { name: 'Отметить как внутренние' });
      await waitFor(() => expect(initial).toHaveProperty('disabled', false));
      fireEvent.click(initial);
      const bulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
      const submit = bulk.getByRole('button', { name: 'Отметить как внутренние' });
      await waitFor(() => expect(submit).toHaveProperty('disabled', false));
      fireEvent.click(submit);
      await bulk.findByText(/Изменено: 0/);
      fireEvent.click(bulk.getByRole('button', { name: 'Закрыть' }));
    }

    const matches = await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
    await waitFor(() => expect(matches).toHaveProperty('disabled', false));
    fireEvent.click(matches);
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await dialog.findByText('Выбрано задач: 2');
    expect(dialog.getByText(/Перед сменой учёта снимите отметки по совпадениям со счётом/)).toBeTruthy();
    expect(dialog.getByRole('button', { name })).toHaveProperty('disabled', true);
    if (mode === 'resume') expect(dialog.getByRole('button', { name: 'Начать смену учёта для отмеченных' })).toHaveProperty('disabled', true);
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', false));
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(mode === 'resume' ? 1 : 0);

    fireEvent.click(dialog.getByRole('button', { name: 'Снять отметки по совпадениям (1)' }));
    fireEvent.click(matches);
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', false);
    const start = dialog.getByRole('button', { name });
    await waitFor(() => expect(start).toHaveProperty('disabled', false));
    fireEvent.click(start);
    const bulk = within(await screen.findByRole('dialog', { name: 'Отметить задачи как внутренние' }));
    expect(bulk.getByText(/#701 · Отправка документов/)).toBeTruthy();
    expect(bulk.queryByText(/#700 · Подготовка заявления/)).toBeNull();
  });

  it.each(['linked duplicate', 'changed price', 'changed before confirmation'])('removes only an obsolete quick selection after an invoice conflict (%s)', async change => {
    const automatic = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
    const manual = createTask({ ...automatic, id: 701, title: 'Отправка документов' });
    const tasks = [automatic, manual];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: automatic.clientId, description: 'Старый состав счёта', billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [automatic.title, manual.title].map((name, index) => ({
        id: index + 1, name, quantity: 1, unit: 'шт', price: 500,
      })),
    };
    const current = { ...invoice, description: 'Новый состав счёта', billingReconciliationUpdatedAt: '2026-11-01T09:00:00Z',
      lineItems: change === 'linked duplicate' ? invoice.lineItems : [{ ...invoice.lineItems[0], price: 400 }, invoice.lineItems[1]],
    };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValueOnce(invoice);
    if (change !== 'changed before confirmation') {
      apiMock.getInvoice.mockResolvedValueOnce(invoice).mockResolvedValueOnce(invoice);
      apiMock.bulkLinkTaskBillingInvoice.mockRejectedValueOnce(new ApiHttpFailure(409, 'Счёт изменился.'));
    }
    apiMock.getInvoice.mockResolvedValue(current);
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: /2 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Отправка документов' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await dialog.findByText('Выбрано задач: 2');
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    fireEvent.click(link);
    const refresh = await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
    const attempted = change === 'changed before confirmation' ? 0 : 1;
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(attempted);
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(attempted);
    if (change === 'linked duplicate') {
      tasks.push(createTask({ ...automatic, id: 800, title: ' ПОДГОТОВКА  заявления ',
        billingStatus: 'invoiced', billingInvoiceId: invoice.id }));
    }
    fireEvent.click(refresh);
    await dialog.findByText(current.description);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    if (change === 'linked duplicate') fireEvent.click(link);

    const notice = await dialog.findByText(/Сняты быстрые отметки, которые больше не удалось подтвердить: 1/);
    const status = notice.closest('[role="status"]')! as HTMLElement;
    const details = status.querySelector('details');
    if (details) details.open = true;
    const reviewTasks = within(status);
    const taskLink = reviewTasks.getByRole('link', { name: 'Открыть задачу №700 в новой вкладке' });
    expect(taskLink.getAttribute('href')).toBe('/tasks/700');
    expect(reviewTasks.getByText(change === 'linked duplicate'
      ? /Подготовка заявления.*К счёту уже привязана задача с таким названием/
      : /Подготовка заявления.*Изменился счёт или его позиция/)).toBeTruthy();
    expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', false);
    expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(attempted);
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(attempted);

    fireEvent.click(dialog.getByRole('checkbox', { name: /№700/ }));
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(link);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(attempted + 1));
    const review = render(dialogMock.confirm.mock.lastCall?.[0].content);
    expect(review.getByText(change === 'linked duplicate'
      ? /Совпадение по названию с позицией №1.*проверьте работу вручную/
      : 'Совпадение по названию с позицией №1')).toBeTruthy();
    review.unmount();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(attempted);
  });

  it.each(['before opening', 'while open', 'new cases', 'new contract', 'new paid amount', 'access revoked'] as const)(
    'requires a fresh invoice when the confirmed invoice changes %s even with the same version',
    async scenario => {
      const task = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
      const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
        clientId: task.clientId, clientCaseIds: [task.clientCaseId!], billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
        contractId: 40, paidAmount: 0,
        lineItems: [{ id: 1, name: task.title, quantity: 1, unit: 'шт', price: 1000 }],
      };
      const current = scenario === 'new contract' ? { ...invoice, contractId: 41 }
        : scenario === 'new paid amount' ? { ...invoice, paidAmount: 50 }
          : { ...invoice, lineItems: [{ ...invoice.lineItems[0], quantity: 2, price: 500 }] };
      apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
      apiMock.getInvoice.mockResolvedValue(invoice);
      await renderJournal([task], { billingAnalysisMode: true });
      fireEvent.click(screen.getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
      fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
      fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
      fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
      const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
      await waitFor(() => expect(link).toHaveProperty('disabled', false));

      let finishConfirmation!: (accepted: boolean) => void;
      if (scenario === 'before opening') {
        apiMock.getInvoice.mockResolvedValueOnce(current);
      } else {
        dialogMock.confirm.mockReturnValueOnce(new Promise(resolve => { finishConfirmation = resolve; }));
      }
      fireEvent.click(link);
      if (scenario !== 'before opening') {
        await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
        if (scenario === 'access revoked') {
          apiMock.getInvoice.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ к счёту отозван.'));
        } else {
          apiMock.getInvoice.mockResolvedValueOnce(scenario === 'new cases'
            ? { ...invoice, clientCaseIds: [...invoice.clientCaseIds, 901] } : current);
        }
        await act(async () => finishConfirmation(true));
      }

      const refresh = await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
      expect(link).toHaveProperty('disabled', true);
      expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', true);
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      expect(dialogMock.confirm).toHaveBeenCalledTimes(scenario === 'before opening' ? 0 : 1);
      apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([current]));
      apiMock.getInvoice.mockResolvedValue(current);
      apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce([{ ...task, billingInvoiceId: invoice.id }]);
      fireEvent.click(refresh);
      await waitFor(() => expect(link).toHaveProperty('disabled', false));
      fireEvent.click(link);
      await dialog.findByText('К счёту №СВ-987 привязано задач: 1.');
      expect(dialogMock.confirm).toHaveBeenCalledTimes(scenario === 'before opening' ? 1 : 2);
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledOnce();
    },
  );

  it.each(['renamed', 'already invoiced', 'read failed'] as const)(
    'checks manual work again after acceptance and keeps the invoice open (%s)',
    async scenario => {
      const before = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled',
        updatedAt: '2026-11-01T08:00:00Z' });
      const companion = createTask({ ...before, id: 701, title: 'Передача документов' });
      const tasks = [before, companion];
      const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 500, type: 'Income',
        status: 'Pending', clientId: before.clientId, description: 'Состав для сверки',
        billingReconciliationUpdatedAt: '2026-11-01T09:00:00Z' };
      apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
      apiMock.getInvoice.mockResolvedValue(invoice);
      await renderJournal(tasks, { billingAnalysisMode: true });
      fireEvent.click(screen.getByRole('button', { name: /2 задачи без счёта/ }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
      fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
      fireEvent.click(await dialog.findByRole('checkbox', { name: /№701/ }));
      fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
      fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
      const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
      await waitFor(() => expect(link).toHaveProperty('disabled', false));
      let completeAcceptance!: (accepted: boolean) => void;
      dialogMock.confirm.mockReturnValueOnce(new Promise(resolve => { completeAcceptance = resolve; }));
      fireEvent.click(link);
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());

      if (scenario === 'renamed') tasks[0] = { ...before, title: 'Уточнение заявления' };
      if (scenario === 'already invoiced') tasks[0] = { ...before, billingStatus: 'invoiced', billingInvoiceId: 988 };
      if (scenario === 'read failed') apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Задачи временно недоступны'));
      await act(async () => completeAcceptance(true));

      if (scenario === 'read failed') {
        const retry = await dialog.findByRole('button', { name: 'Повторить проверку выбранных задач' });
        expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
        expect(link).toHaveProperty('disabled', true);
        fireEvent.click(retry);
      } else {
        await dialog.findByText(/Выбранные задачи изменились/);
        if (scenario === 'renamed') {
          expect(await dialog.findByRole('checkbox', { name: /Уточнение заявления/ })).toHaveProperty('checked', true);
        } else {
          expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
          const details = dialog.getByText('Какие задачи изменились (1)').closest('details')!;
          details.open = true;
          expect(within(details).getByText(/Работа уже привязана к другому счёту/)).toBeTruthy();
        }
      }
      expect(dialog.getByText('Состав для сверки')).toBeTruthy();
      expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      expect(dialogMock.confirm).toHaveBeenCalledOnce();

      const expected = scenario === 'already invoiced' ? [companion] : tasks;
      await waitFor(() => expect(link).toHaveProperty('disabled', false));
      apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce(expected.map(task => ({ ...task, billingInvoiceId: invoice.id })));
      fireEvent.click(link);
      await waitFor(() => expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id,
        invoice.billingReconciliationUpdatedAt, Object.fromEntries(expected.map(task => [task.id, task.updatedAt]))));
      expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
    },
  );

  it('does not quick-select an identically named task from another contract and warns on manual selection', async () => {
    const anchor = createTask({ id: 700, title: 'Ручная сверка', billingStatus: 'unbilled' });
    const same = createTask({ ...anchor, id: 701, title: 'Подготовка заявления', billingContractId: 40 });
    const different = createTask({ ...same, id: 702, billingContractId: 41 });
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 500, type: 'Income', status: 'Pending',
      clientId: anchor.clientId, clientCaseIds: [anchor.clientCaseId!], contractId: 40,
      lineItems: [{ id: 1, name: same.title, quantity: 1, unit: 'шт', price: 500 }],
    };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([anchor, same, different], { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: /3 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Ручная сверка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    expect(await dialog.findByText('В счёте указан другой договор. Сверьте работу вручную.')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Отметить по делу и правам (1)' })).toBeTruthy();

    const named = dialog.getByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
    fireEvent.click(named);
    expect(dialog.queryByRole('checkbox', { name: /№702/ })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (1)' }));
    await waitFor(() => expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true));

    fireEvent.click(named);
    fireEvent.click(dialog.getByRole('checkbox', { name: /№702/ }));
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
    const confirmation = render(dialogMock.confirm.mock.lastCall?.[0].content);
    const entry = confirmation.getByText('№702 Подготовка заявления').closest('li')!;
    expect(within(entry).getByText('В счёте указан другой договор. Сверьте работу вручную.')).toBeTruthy();
    expect(within(entry).getByText('Позиции с тем же названием для ручной сверки №1')).toBeTruthy();
    expect(within(entry).queryByText(/Совпадение по названию/)).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    confirmation.unmount();
  });

  it.each(['new candidate', 'already linked', 'still unique', 'cancelled'] as const)(
    'rechecks quick marks after the linking confirmation (%s)',
    async scenario => {
      const first = createTask({ id: 700, title: 'Подготовка заявления', billingStatus: 'unbilled' });
      const second = createTask({ ...first, id: 701, title: 'Подготовка запроса' });
      const manual = createTask({ ...first, id: 702, title: 'Отправка документов' });
      const tasks = [first, second, manual];
      const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
        clientId: first.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
        lineItems: [first, second].map((task, index) => ({
          id: index + 1, name: task.title, quantity: 1, unit: 'шт', price: 500,
        })),
      };
      apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
      apiMock.getInvoice.mockResolvedValue(invoice);
      await renderJournal(tasks, { billingAnalysisMode: true });
      fireEvent.click(screen.getByRole('button', { name: /3 задачи без счёта/ }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Отправка документов' }));
      fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
      fireEvent.click(await dialog.findByRole('combobox', { name: /^Счёт для сверки/ }));
      fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
      const matches = await dialog.findByRole('checkbox', { name: 'Только совпадения с позициями счёта на этой странице' });
      fireEvent.click(matches);
      fireEvent.click(dialog.getByRole('button', { name: 'Отметить совпадения на странице (2)' }));
      await dialog.findByText('Выбрано задач: 3');
      fireEvent.click(matches);

      let confirm!: (accepted: boolean) => void;
      dialogMock.confirm.mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
      const linkButton = dialog.getByRole('button', { name: 'Привязать к счёту' });
      fireEvent.click(linkButton);
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      const readsBeforeConfirmation = apiMock.getTaskJournalItems.mock.calls.length;

      if (scenario === 'new candidate' || scenario === 'already linked') {
        tasks.push(createTask({ ...first, id: 703, title: ' ПОДГОТОВКА  заявления ',
          ...(scenario === 'already linked' && { billingStatus: 'invoiced', billingInvoiceId: invoice.id }),
        }));
      } else if (scenario === 'still unique') {
        apiMock.bulkLinkTaskBillingInvoice.mockResolvedValueOnce(tasks.map(task => ({ ...task, billingInvoiceId: invoice.id })));
      }
      await act(async () => confirm(scenario !== 'cancelled'));

      if (scenario === 'cancelled') {
        await waitFor(() => expect(linkButton).toHaveProperty('disabled', false));
        expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(readsBeforeConfirmation);
        expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
        expect(dialog.getByText('Выбрано задач: 3')).toBeTruthy();
      } else if (scenario === 'still unique') {
        await dialog.findByText('К счёту №СВ-987 привязано задач: 3.');
        expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id, invoice.billingReconciliationUpdatedAt,
          { [first.id]: first.updatedAt ?? null, [second.id]: second.updatedAt ?? null, [manual.id]: manual.updatedAt ?? null });
      } else {
        await dialog.findByText(/Сняты быстрые отметки, которые больше не удалось подтвердить: 1/);
        expect(dialog.getByText(scenario === 'already linked'
          ? /К счёту уже привязана задача с таким названием/
          : /У клиента есть несколько задач с таким названием/)).toBeTruthy();
        expect(dialog.getByRole('checkbox', { name: /№700/ })).toHaveProperty('checked', false);
        expect(dialog.getByRole('checkbox', { name: /№701/ })).toHaveProperty('checked', true);
        expect(dialog.getByRole('checkbox', { name: /№702/ })).toHaveProperty('checked', true);
        expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['valid', 'repeated', 'already invoiced'] as const)('prepares the selected contract across all pages without writing (%s)', async response => {
    const first = createTask({ id: 700, title: 'Первая работа', billingStatus: 'unbilled',
      billingContractId: 101, billingContractNumber: 'А-101' });
    const tasks = Array.from({ length: 227 }, (_, offset) => createTask({
      ...first, id: first.id + offset, title: offset === 0 ? first.title : `Работа ${offset + 1}`,
    }));
    tasks.push(createTask({ ...first, id: 999, title: 'Чужой договор', billingContractId: 102 }));
    apiMock.getInvoices.mockImplementation(async params => ({
      items: [], total: 0, page: params.page, pageSize: params.pageSize,
    }));
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    const ordinaryRead = apiMock.getTaskJournalItems.getMockImplementation()!;
    if (response !== 'valid') apiMock.getTaskJournalItems.mockImplementation(async (params, options) => {
      const page = await ordinaryRead(params, options);
      if (params?.pageSize === 200 && params?.page === 2 && params?.billingContractId === 101) {
        const row = response === 'repeated' ? first : { ...page.items[0], billingInvoiceId: 987 };
        return { ...page, items: [row, ...page.items.slice(1)] };
      }
      return page;
    });

    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Только договор №А-101' }));
    await dialog.findByText('Платные задачи без счёта (227)');
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Первая работа/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'Отметить задачи на всех страницах (227)' }));

    for (const page of [1, 2]) {
      await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
        clientId: first.clientId, billingContractId: 101, billingStatus: 'unbilled', pageSize: 200, page,
      }), { signal: expect.any(AbortSignal), cache: 'no-store' }));
    }
    if (response !== 'valid') {
      await dialog.findByText(response === 'repeated'
        ? 'Задача повторилась на нескольких страницах.'
        : /Полученный список задач не соответствует выбранному отбору/);
      expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    } else {
      await dialog.findByText('Выбрано задач: 227');
      expect(dialog.getByText('Добавлено задач со всех страниц: 226.')).toBeTruthy();
      expect(dialog.getByRole('button', { name: 'Отметить как внутренние' })).toHaveProperty('disabled', false);
    }
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each(['short', 'wrong owner', 'wrong page', 'cancelled'] as const)('keeps marked tasks while retrying an invalid queue page (%s)', async response => {
    const first = createTask({ id: 700, title: 'Работа для сверки', billingStatus: 'unbilled' });
    const tasks = [first, ...Array.from({ length: 100 }, (_, index) =>
      createTask({ ...first, id: 701 + index, title: `Следующая работа ${index + 1}` }))];
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([]));
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.click(await screen.findByRole('button', { name: '101 задача без счёта у 1 клиента' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для сверки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await dialog.findByText('Платные задачи без счёта (101)');
    const nextPage = dialog.getByRole('button', { name: 'Следующие задачи' });
    await waitFor(() => expect(nextPage).toHaveProperty('disabled', false));
    const readTasks = apiMock.getTaskJournalItems.getMockImplementation()!;
    apiMock.getTaskJournalItems.mockImplementationOnce(async (...args) => {
      const page = await readTasks(...args);
      if (response === 'wrong page') return { ...page, page: 1 };
      if (response === 'short') return { ...page, items: [] };
      const row = response === 'wrong owner' ? { ...page.items[0], clientId: 11 } : { ...page.items[0], status: 'cancelled' as const };
      return { ...page, items: [row] };
    });

    fireEvent.click(nextPage);
    const retry = await dialog.findByRole('button', { name: 'Повторить загрузку задач' });
    expect(dialog.queryByText('Платные задачи без счёта (101)')).toBeNull();
    expect(dialog.queryByRole('checkbox', { name: /Следующая работа/ })).toBeNull();
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', true);
    expect(dialog.getByRole('button', { name: 'Отметить как внутренние' })).toHaveProperty('disabled', true);

    fireEvent.click(retry);
    await dialog.findByText('Платные задачи без счёта (101)');
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(await dialog.findByRole('checkbox', { name: /Следующая работа 100/ })).toHaveProperty('checked', false);
    expect(dialog.queryByRole('button', { name: 'Повторить загрузку задач' })).toBeNull();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('keeps selected work across pages of one contract and links only the reviewed versions', async () => {
    const first = createTask({ id: 700, title: 'Работа на первой странице', billingStatus: 'unbilled',
      billingContractId: 101, billingContractNumber: 'А-101' });
    const last = createTask({ ...first, id: 800, title: 'Работа на второй странице' });
    const unrelated = createTask({ ...first, id: 801, title: 'Другой договор', billingContractId: 102, billingContractNumber: 'Б-102' });
    const tasks = [first, unrelated, ...Array.from({ length: 99 }, (_, i) => createTask({
      ...first, id: 701 + i, title: `Работа по договору ${i + 1}`,
    })), last];
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      description: 'Состав счёта' };
    const otherInvoice = { ...invoice, id: 988, clientCaseId: 901, clientCaseTitle: 'Другое дело', description: 'Состав другого счёта' };
    apiMock.getInvoices.mockImplementation(async params => params?.contractId === 101
      ? reconciliationInvoicePage([invoice])
      : reconciliationInvoicePage([invoice, otherInvoice]));
    apiMock.getInvoice.mockImplementation(async id => id === otherInvoice.id ? otherInvoice : invoice);
    const freshVersion = '2026-11-01T09:15:00Z';
    apiMock.bulkLinkTaskBillingInvoice.mockImplementationOnce(async () => {
      tasks[tasks.length - 1] = { ...last, updatedAt: freshVersion };
      throw new Error('Счёт изменился.');
    }).mockResolvedValueOnce([first, last].map(task => ({ ...task, billingInvoiceId: invoice.id })));
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Работа на первой странице/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /Другой договор/ }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Только договор №А-101' }));
    expect(dialog.getByRole('heading', { name: 'Счета договора №А-101' })).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: 101, clientId: first.clientId, page: 1,
    }), expect.anything());
    const firstRow = await dialog.findByRole('checkbox', { name: /Работа на первой странице/ });
    expect(await dialog.findByText(/Сняты отметки с задач, которых больше нет в сверке: 1/)).toBeTruthy();
    expect(firstRow).toHaveProperty('checked', true);
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      billingContractId: 101, taskIds: [first.id, unrelated.id],
    }), expect.anything());
    expect(dialog.queryByText(unrelated.title)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: /Выбрать все задачи: БАНКРОТСТВО · Договор №А-101 на странице/ }));
    expect(firstRow).toHaveProperty('checked', true);
    fireEvent.click(dialog.getByRole('button', { name: 'Следующие задачи' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /Работа на второй странице/ }));
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      clientId: first.clientId, billingStatus: 'unbilled', billingContractId: 101, page: 2,
    }), expect.anything());
    expect(dialog.getByText('Выбрано задач: 101')).toBeTruthy();
    fireEvent.click(dialog.getByText('Выбрано на других страницах (100)'));
    expect(dialog.getByRole('button', { name: 'Снять отметку с задачи №700' })).toBeTruthy();

    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    expect(await screen.findByRole('option', { name: /СВ-987/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Другое дело|ID 988/ })).toBeNull();
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Искать среди всех счетов контрагента' }));
    expect(dialog.getByText('Выбрано задач: 101')).toBeTruthy();
    expect(apiMock.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({
      contractId: undefined, clientId: first.clientId, page: 1,
    }), expect.anything());
    await waitFor(() => expect(dialog.getByRole('combobox', { name: /^Счёт для сверки/ })).toHaveProperty('disabled', false));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987.*Другое дело.*ID 988/ }));
    expect(await dialog.findByText('Для счёта №СВ-987 по делу и правам подходят 0 из 101 выбранных задач.')).toBeTruthy();
    expect(dialog.getByText('Не подходят к счёту: 100').closest('summary')).toBeTruthy();
    const blockedSummary = dialog.getByText('Почему выбранные задачи не подходят (101)').closest('details')!;
    blockedSummary.open = true;
    expect(within(blockedSummary).getByText('101 — Дело задачи не входит в выбранный счёт.')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Привязать первые 100 задач' })).toHaveProperty('disabled', true);

    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987.*ID 987/ }));
    await dialog.findByText(invoice.description);
    expect(dialog.getByText(/В счёте не указано дело/)).toBeTruthy();
    expect(dialog.queryByText('Не подходят к счёту: 100')).toBeNull();
    expect(dialog.getByText('Для счёта №СВ-987 по делу и правам подходят 101 из 101 выбранных задач.')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Привязать первые 100 задач' })).toHaveProperty('disabled', false);
    expect(dialog.getByText(/можно привязать до 100 задач/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Предыдущие задачи' }));
    fireEvent.click(await dialog.findByRole('button', { name: /Снять отметки: БАНКРОТСТВО · Договор №А-101 на странице/ }));
    fireEvent.click(dialog.getByRole('checkbox', { name: /Работа на первой странице/ }));
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    const link = dialog.getByRole('button', { name: 'Привязать к счёту' });
    expect(link).toHaveProperty('disabled', false);
    fireEvent.click(link);
    const refresh = await dialog.findByRole('button', { name: 'Обновить задачи и счёт' });
    expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Привязать выбранные задачи к счёту №СВ-987 от 30.10.2026?',
      description: expect.stringMatching(/1\s000,00\s*₽.*ID 987.*работы \(2\)/),
    }));
    const review = render(dialogMock.confirm.mock.lastCall?.[0].content);
    const reviewList = within(review.getByRole('region', { name: 'Задачи к привязке' }));
    expect(reviewList.getAllByRole('listitem')).toHaveLength(2);
    expect(reviewList.getByText(`№${first.id} ${first.title}`).closest('li')?.textContent).toContain('Договор №А-101');
    expect(reviewList.getByText('· Вне текущего списка').closest('li')?.textContent).toContain(`№${last.id} ${last.title}`);
    review.unmount();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(987, invoice.billingReconciliationUpdatedAt, {
      [first.id]: first.updatedAt, [last.id]: last.updatedAt,
    });
    fireEvent.click(refresh);
    await dialog.findByText('Задач без счёта среди проверенных: 2.');
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
      taskIds: [last.id, first.id], billingContractId: 101, billingStatus: 'unbilled', page: 1, pageSize: 2,
    }), expect.anything());
    expect(dialog.getByText('Выбрано задач: 2')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    fireEvent.click(link);
    await dialog.findByText('К счёту №СВ-987 привязано задач: 2.');
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenLastCalledWith(987, invoice.billingReconciliationUpdatedAt, {
      [first.id]: first.updatedAt, [last.id]: freshVersion,
    });
  });

  it('links 227 selected tasks through separately confirmed batches without losing the remaining marks', async () => {
    const first = createTask({ id: 700, billingStatus: 'unbilled', billingContractId: 101, billingContractNumber: 'А-101' });
    const tasks = Array.from({ length: 227 }, (_, index) => createTask({
      ...first, id: first.id + index, title: 'Работа по сверке ' + (index + 1),
    }));
    let invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z', description: 'Состав счёта' };
    apiMock.getInvoices.mockImplementation(async () => reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockImplementation(async () => invoice);
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Только договор №А-101' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Отметить задачи на всех страницах (227)' }));
    await dialog.findByText('Выбрано задач: 227');
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));

    const getLink = (name: string) => dialog.getByRole<HTMLButtonElement>('button', { name });
    const linkFirstHundred = 'Привязать первые 100 задач';
    dialogMock.confirm.mockResolvedValueOnce(false);
    await waitFor(() => expect(getLink(linkFirstHundred).disabled).toBe(false));
    fireEvent.click(getLink(linkFirstHundred));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getLink(linkFirstHundred).disabled).toBe(false));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(dialog.getByText('Выбрано задач: 227')).toBeTruthy();

    for (const [step, size] of [100, 100, 27].entries()) {
      const batch = tasks.slice(step * 100, step * 100 + size);
      const remaining = tasks.length - step * 100 - size;
      const expectedVersion = invoice.billingReconciliationUpdatedAt;
      apiMock.bulkLinkTaskBillingInvoice.mockImplementationOnce(async () => {
        const linked = batch.map(task => ({ ...task, billingStatus: 'invoiced' as const, billingInvoiceId: invoice.id }));
        tasks.splice(step * 100, size, ...linked);
        invoice = { ...invoice, billingReconciliationUpdatedAt: '2026-11-01T08:0' + (step + 1) + ':00Z' };
        return linked;
      });
      const buttonName = size === 100 ? linkFirstHundred : 'Привязать к счёту';
      await waitFor(() => expect(getLink(buttonName).disabled).toBe(false));
      fireEvent.click(getLink(buttonName));
      await dialog.findByText('Выбрано задач: ' + remaining);
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(step + 1);
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenLastCalledWith(invoice.id, expectedVersion,
        Object.fromEntries(batch.map(task => [task.id, task.updatedAt ?? null])));
      const confirmation = dialogMock.confirm.mock.lastCall?.[0];
      expect(confirmation?.description).toContain('работы (' + size + ')');
      if (remaining > 0) expect(confirmation?.description).toContain('останутся отмечены задачи: ' + remaining);
      const review = render(confirmation?.content);
      const reviewList = within(review.getByRole('region', { name: 'Задачи к привязке' }));
      expect(reviewList.getAllByRole('listitem')).toHaveLength(size);
      expect(reviewList.getByText('№' + batch[0].id + ' ' + batch[0].title)).toBeTruthy();
      review.unmount();
    }
  });

  it.each([101, 102])('refreshes the current queue page after linking from page two with %s tasks', async count => {
    const first = createTask({ id: 700, billingStatus: 'unbilled' });
    const tasks = Array.from({ length: count }, (_, index) => createTask({
      ...first, id: first.id + index, title: `Работа очереди ${index + 1}`,
    }));
    const invoice = { id: 987, number: 'СВ-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, description: 'Работы по счёту' };
    apiMock.getInvoices.mockResolvedValue(reconciliationInvoicePage([invoice]));
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal(tasks, { billingAnalysisMode: true, waitForTitle: null });
    fireEvent.change(screen.getByRole('textbox', { name: 'Поиск по контрагенту, делу или наименованию задачи' }), { target: { value: 'Иванов' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Иванов Иван Иванович' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Следующие задачи' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: /^Работа очереди 101\b/ }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /СВ-987/ }));
    const link = await dialog.findByRole('button', { name: 'Привязать к счёту' });
    await waitFor(() => expect(link).toHaveProperty('disabled', false));
    apiMock.bulkLinkTaskBillingInvoice.mockImplementationOnce(async () => {
      const linked = { ...tasks[100], billingStatus: 'invoiced' as const, billingInvoiceId: invoice.id };
      tasks[100] = linked;
      return [linked];
    });
    fireEvent.click(link);
    await dialog.findByText('К счёту №СВ-987 привязано задач: 1.');
    const remainingTitle = count === 102 ? /^Работа очереди 102\b/ : /^Работа очереди 100\b/;
    expect(await dialog.findByRole('checkbox', { name: remainingTitle })).toHaveProperty('checked', false);
    expect(dialog.queryByRole('checkbox', { name: /^Работа очереди 101\b/ })).toBeNull();
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledOnce();
  });

  it('prepares one invoice draft from selected unbilled client tasks', async () => {
    const onCreateInvoiceDraft = vi.fn();
    const unbilledTask = createTask({
      id: 321,
      title: 'Подготовить иск',
      status: 'done',
      result: 'Иск подготовлен\nи направлен клиенту',
      createdAt: '2026-09-10T09:00:00Z',
      updatedAt: '2026-09-20T14:30:00Z',
      clientBillingClassification: 'billable',
      billingContractId: 501,
      billingContractNumber: '15/26',
      billingMode: 'Actual',
      billingStatus: 'unbilled',
    });
    await renderJournal([unbilledTask], {
      billingAnalysisMode: true,
      onCreateInvoiceDraft,
      waitForTitle: null,
      settings: {
        financialDocumentsResponsibleUserId: 7,
        financialDocumentsResponsibleUserName: 'Администратор',
      },
    });

    expect(screen.getByTestId('task-unbilled-reminder').textContent).toContain('1 задача без счёта у 1 клиента');
    fireEvent.click(within(screen.getByTestId('task-unbilled-reminder')).getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    expect(await screen.findByText('Подготовить иск')).toBeTruthy();
    const unbilledBadge = screen.getByText('БЕЗ СЧЁТА').closest('[data-testid="task-billing-badge-321"]');
    expect(unbilledBadge).toBeTruthy();
    expect(unbilledBadge?.getAttribute('title')).toBe('ПЛАТНАЯ · НЕ ВЫСТАВЛЕН СЧЁТ');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Подготовить иск' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить счёт (1)' }));

    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({
      billingTaskIds: [321],
      selectedClientCaseIds: [100],
      form: expect.objectContaining({ responsibleIds: ['7'] }),
      lineItems: [expect.objectContaining({ name: expect.stringMatching(/Подготовить иск \(задача №321 от/) })],
    })));

    const draft = onCreateInvoiceDraft.mock.calls[0][0];
    expect(draft.form.description).toContain('Счёт подготовлен на основе фактически выполненных услуг по задачам:');
    expect(draft.form.description).toContain('1. Задача №321 от 10.09.2026 — выполнена 20.09.2026. Подготовить иск.');
    expect(draft.form.description).toContain('Результат: Иск подготовлен и направлен клиенту');
    expect(draft.form.description).toContain(`${window.location.origin}/tasks/321`);
    expect(draft.form.description).toContain('Задачи созданы по поручению клиента и хранятся в электронном виде в CRM-системе исполнителя.');
  });

  it('explains missing billing links before opening a draft and accepts a valid selection', async () => {
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal([
      createTask({ id: 321, title: 'Работа без клиента', clientId: null, legalEntityId: null, clientCaseId: null, billingStatus: 'unbilled' }),
      createTask({ id: 322, title: 'Работа без дела', clientCaseId: null, billingStatus: 'unbilled' }),
      createTask({ id: 323, title: 'Работа с делом', billingStatus: 'unbilled' }),
    ], { billingAnalysisMode: true, onCreateInvoiceDraft });
    const analysis = within(await screen.findByTestId('task-unbilled-reminder'));
    fireEvent.click(analysis.getByRole('button', { name: /3 задачи без счёта/ }));
    const noClient = await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа без клиента' });
    const noCase = screen.getByRole('checkbox', { name: 'Выбрать задачу Работа без дела' });
    const valid = screen.getByRole('checkbox', { name: 'Выбрать задачу Работа с делом' });

    fireEvent.click(noClient);
    expect(analysis.getByRole('button', { name: 'Подготовить счёт (1)' })).toHaveProperty('disabled', true);
    expect(analysis.getByText('Укажите клиента или организацию в карточках выбранных задач.')).toBeTruthy();
    fireEvent.click(noClient);
    fireEvent.click(noCase);
    expect(analysis.getByRole('button', { name: 'Подготовить счёт (1)' })).toHaveProperty('disabled', true);
    expect(analysis.getByText('Укажите дело в карточках выбранных задач.')).toBeTruthy();
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();

    fireEvent.click(noCase);
    fireEvent.click(valid);
    fireEvent.click(analysis.getByRole('button', { name: 'Подготовить счёт (1)' }));
    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ billingTaskIds: [323] })));
  });

  it('requires a new review when one of the selected tasks has already been invoiced', async () => {
    const onCreateInvoiceDraft = vi.fn();
    const tasks = [
      createTask({ id: 321, title: 'Первая работа', clientBillingClassification: 'billable', billingStatus: 'unbilled' }),
      createTask({ id: 322, title: 'Вторая работа', clientBillingClassification: 'billable', billingStatus: 'unbilled' }),
    ];
    await renderJournal(tasks, { billingAnalysisMode: true, onCreateInvoiceDraft });
    fireEvent.click(within(screen.getByTestId('task-unbilled-reminder')).getByRole('button', { name: /2 задачи без счёта/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Первая работа' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Вторая работа' }));

    tasks[0] = { ...tasks[0], billingStatus: 'invoiced', billingInvoiceId: 987 };
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить счёт (2)' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Выбранные задачи изменились'), 'Платные задачи'));
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Выбрать задачу Первая работа' })).toBeNull());
    expect(screen.getByRole('checkbox', { name: 'Выбрать задачу Вторая работа' })).toHaveProperty('checked', true);

    fireEvent.click(await screen.findByRole('button', { name: 'Подготовить счёт (1)' }));
    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      billingTaskIds: [322],
      expectedBillingTaskUpdatedAtById: { 322: tasks[1].updatedAt ?? null },
    })));
  });

  it('refreshes the accounting queue after the selected task is invoiced', async () => {
    const tasks = [createTask({ id: 321, title: 'Работа для счёта', clientBillingClassification: 'billable', billingStatus: 'unbilled' })];
    await renderJournal(tasks, { billingAnalysisMode: true, onCreateInvoiceDraft: vi.fn() });
    fireEvent.click(within(screen.getByTestId('task-unbilled-reminder')).getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    const checkbox = await screen.findByRole('checkbox', { name: 'Выбрать задачу Работа для счёта' });
    fireEvent.click(checkbox);
    expect(screen.getByRole('button', { name: 'Подготовить счёт (1)' })).toBeTruthy();
    tasks[0] = { ...tasks[0], billingStatus: 'invoiced', billingInvoiceId: 987 };
    act(() => window.dispatchEvent(new CustomEvent('pp.task_journal.changed', { detail: { bulkBillingIds: [321] } })));
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Выбрать задачу Работа для счёта' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Подготовить счёт (1)' })).toBeNull();
  });

  it('keeps a completed paid task in the unbilled queue until an invoice is prepared', async () => {
    const activeTask = createTask({
      id: 331,
      title: 'Текущая платная работа',
      clientBillingClassification: 'billable',
      billingMode: 'Actual',
      billingStatus: 'unbilled',
    });
    const completedTask = createTask({
      id: 332,
      title: 'Выполненная платная работа',
      status: 'done',
      result: 'Работа выполнена',
      clientBillingClassification: 'billable',
      billingMode: 'Actual',
      billingStatus: 'unbilled',
    });

    await renderJournal([activeTask, completedTask], { billingAnalysisMode: true, onCreateInvoiceDraft: vi.fn() });

    const analysis = await screen.findByTestId('task-unbilled-reminder');
    expect(within(analysis).getByText('2 задачи без счёта у 1 клиента')).toBeTruthy();
    expect(screen.queryByText('Выполненная платная работа')).toBeNull();

    fireEvent.click(within(analysis).getByRole('button', { name: '2 задачи без счёта у 1 клиента' }));

    expect(await screen.findByText('Выполненная платная работа')).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'unbilled', status: 'all' }),
      expect.anything(),
    );
  });

  it('allows an invoice creator to select a read-only task from the unbilled list', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Бухгалтер', email: 'accountant@example.com' };
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskViewScope = 'all';
    const onCreateInvoiceDraft = vi.fn();
    const task = createTask({
      id: 322,
      title: 'Платная задача Анны',
      assigneeUserId: 9,
      authorUserId: 8,
      clientBillingClassification: 'billable',
      billingMode: 'Actual',
      billingStatus: 'unbilled',
    });
    await renderJournal([task], { billingAnalysisMode: true, onCreateInvoiceDraft });

    const analysis = await screen.findByTestId('task-unbilled-reminder');
    fireEvent.click(within(analysis).getByRole('button', { name: '1 задача без счёта у 1 клиента' }));

    const checkbox = await screen.findByRole('checkbox', { name: 'Выбрать задачу Платная задача Анны' }) as HTMLInputElement;
    await waitFor(() => expect(checkbox.disabled).toBe(false));
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить счёт (1)' }));

    await waitFor(() => expect(onCreateInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({
      billingTaskIds: [322],
    })));
  });
});
