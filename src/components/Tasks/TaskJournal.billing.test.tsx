import { setupTaskJournalTests, apiMock, toastMock, dialogMock, authState, permissionsState, todayAt, createTask, renderJournal, openFirstTaskForEdit, openNewTaskFormAsGlobalInternal } from './TaskJournal.test-support';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TaskJournal } from './TaskJournal';
import type { TaskJournalItem } from '../../utils/taskJournalStore';

async function chooseUnpaidContract(wizard: ReturnType<typeof within>) {
  const select = wizard.getByRole('combobox', { name: /^Новый тип учёта выбранных задач/ });
  fireEvent.click(select);
  const option = await screen.findByRole('option', { name: 'Неоплачиваемая по договору' });
  await waitFor(() => expect(option).toHaveProperty('disabled', false));
  fireEvent.click(option);
}

describe('TaskJournal', () => {
  setupTaskJournalTests();

  it('requires a reason and confirmation for covered work in the billable card', async () => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: 'unbilled',
      billingContractId: 301, billingMode: 'Actual', clientCaseId: undefined });
    await renderJournal([task], { settings: { taskCardWindowMode: 'modern', contractTaskBillingMode: 'allowFutureClassification' } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId('task-modern-card-window');
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Работа уже учтена в договоре' }));
    const save = dialog.getByRole('button', { name: 'Сохранить тип оплаты' });
    expect(save).toHaveProperty('disabled', true);
    fireEvent.change(dialog.getByLabelText(/Причина для истории задачи/), { target: { value: 'Сверено по договору' } });
    expect(save).toHaveProperty('disabled', true);
    fireEvent.click(dialog.getByRole('checkbox', { name: /Подтверждаю смену/ }));
    expect(save).toHaveProperty('disabled', false);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('prevents a redundant choice of covered work in the %s card', async (taskCardWindowMode) => {
    const task = createTask({ clientBillingClassification: 'internal', billingStatus: 'internal',
      billingContractId: 301, billingMode: 'Actual', clientCaseId: undefined });
    await renderJournal([task], { settings: { taskCardWindowMode, contractTaskBillingMode: 'allowFutureClassification' } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    expect(await screen.findByRole('option', { name: 'Работа уже учтена в договоре' })).toHaveProperty('disabled', true);
    expect(dialog.getByText(/Задача уже отмечена как неоплачиваемая по договору/)).toBeTruthy();
    expect(dialog.queryByLabelText(/Причина для истории задачи/)).toBeNull();
    expect(dialog.queryByRole('checkbox', { name: /Подтверждаю смену/ })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Сохранить тип оплаты' })).toHaveProperty('disabled', true);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
  });

  it.each([true, false])('offers an explicit unpaid contract choice and confirms mixed work (unbilled view: %s)', async (unbilledView) => {
    const oneOff = createTask({ id: 521, title: 'Разовая работа без дела', clientCaseId: undefined, billingStatus: 'unbilled',
      clientBillingClassification: 'billable' });
    const contractual = createTask({ ...oneOff, id: 522, title: 'Работа по договору', billingContractId: 51, billingMode: 'Actual' });
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 2, items: [
      { id: 521, outcome: 'eligible' }, { id: 522, outcome: 'eligible' },
    ] });
    apiMock.bulkUpdateTaskJournalItems.mockResolvedValueOnce({ requested: 2, updated: 2, unchanged: 0, skipped: 0, conflicted: 0,
      items: [521, 522].map(id => ({ id, outcome: 'updated', updatedAt: '2026-12-06T06:01:00Z' })),
    });
    await renderJournal([oneOff, contractual], { billingAnalysisMode: unbilledView,
      initialBillingFilter: unbilledView ? 'unbilled' : undefined,
      settings: { contractTaskBillingMode: 'allowFutureClassification' },
    });
    for (const task of [oneOff, contractual]) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    const wizard = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    const check = await wizard.findByRole('button', { name: 'Проверить без изменения' });
    await chooseUnpaidContract(wizard);
    fireEvent.click(check);
    await wizard.findByText('Можно перевести → «Неоплачиваемая по договору».');
    expect(wizard.getByText('Можно перевести → «Внутренняя».')).toBeTruthy();
    expect(apiMock.previewTaskBilling).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ids: [521, 522], billingClassification: 'internal', allowContractClassification: true,
    }), expect.anything());
    const apply = wizard.getByRole('button', { name: 'Изменить учёт' });
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(apply);
    await waitFor(() => expect(apply).toHaveProperty('disabled', false));
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(apply);
    await wizard.findByText('Учёт изменён → «Неоплачиваемая по договору».');
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ids: [521, 522], billingClassification: 'internal', allowContractClassification: true,
    }));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });


  it('shows the unavailable contract choice and keeps protected work outside the write when settings disable it', async () => {
    const task = createTask({ id: 523, title: 'Договорная работа без допуска', billingContractId: 51,
      billingMode: 'Actual', billingStatus: 'unbilled', clientBillingClassification: 'billable' });
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 1, items: [
      { id: task.id, outcome: 'skipped', reason: 'contractual', contractBlock: 'notIncluded' },
    ] });
    await renderJournal([task], { settings: { contractTaskBillingMode: 'retainContractTasks' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    const wizard = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    fireEvent.click(wizard.getByRole('combobox', { name: /^Новый тип учёта выбранных задач/ }));
    const option = await screen.findByRole('option', { name: 'Неоплачиваемая по договору' });
    expect(option).toHaveProperty('disabled', true);
    fireEvent.click(option);
    expect(wizard.getByRole('combobox', { name: /Выбрано: Внутренняя/ })).toBeTruthy();
    fireEvent.click(await wizard.findByRole('button', { name: 'Проверить без изменения' }));
    await wizard.findByText(/Проверено 1\. Можно изменить 0/);
    expect(wizard.getByText(/Обратитесь к администратору журнала задач/)).toBeTruthy();
    expect(wizard.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 100], ['modern', 100], ['legacy', undefined], ['modern', undefined],
  ] as const)('changes the billing decision from the %s task card with case %s', async (taskCardWindowMode, clientCaseId) => {
    const task = createTask({ clientCaseId, clientBillingClassification: 'billable', billingStatus: 'unbilled' });
    await renderJournal([task], { settings: { taskCardWindowMode } });

    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Учёт и счёт' }));
    const dialog = await screen.findByRole('dialog', { name: 'Учёт задачи и счёт' });
    if (!clientCaseId) {
      expect(within(dialog).getByText(/Без дела можно выбрать «Неоплачиваемая/)).toBeTruthy();
      expect(apiMock.getTaskBillingContext).not.toHaveBeenCalled();
    }
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Тип оплаты задачи/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая / внутренняя' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' }));

    await waitFor(() => expect(apiMock.updateTaskBillingClassification).toHaveBeenCalledWith(task.id, 'internal', null, { expectedUpdatedAt: task.updatedAt ?? null }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Учёт задачи и счёт' })).toBeNull());
  });

  it.each((['legacy', 'modern'] as const).flatMap((cardMode) => (['Fixed', 'Actual'] as const).map((billingMode) => [cardMode, billingMode] as const)))('preserves the %s card contract snapshot for explicit future-only %s classification and retains an unsaved title', async (taskCardWindowMode, billingMode) => {
    const task = createTask({ clientBillingClassification: 'billable', billingStatus: billingMode === 'Fixed' ? 'fixed' : 'unbilled',
      billingContractId: 301, billingContractNumber: 'SYNTHETIC-301', billingMode, clientCaseId: undefined, updatedAt: '2026-10-24T01:02:03.1234567Z' });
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
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая по договору' }));
    const save = within(dialog).getByRole('button', { name: 'Сохранить тип оплаты' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(apiMock.updateTaskBillingClassification).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Подтверждаю смену только будущего учёта/ }));
    fireEvent.click(save);
    await waitFor(() => expect(apiMock.updateTaskBillingClassification).toHaveBeenCalledExactlyOnceWith(task.id, 'internal', 301,
      { expectedUpdatedAt: '2026-10-24T01:02:03.1234567Z', allowContractClassification: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Учёт задачи и счёт' })).toBeNull());
    expect((within(card).getByTestId('task-title-input') as HTMLInputElement).value).toBe('Несохранённое название договорной задачи');
    expect(within(card).getByTitle('Неоплачиваемая по договору')).toBeTruthy();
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
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая по договору' }));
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
    fireEvent.click(screen.getByRole('option', { name: 'Неоплачиваемая по договору' }));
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

  it.each([
    ['legacy', true], ['modern', true], ['legacy', false], ['modern', false],
  ] as const)('requires an explicit choice between contracts in the %s card, mandatory=%s', async (taskCardWindowMode, mandatory) => {
    apiMock.getTaskBillingContext.mockResolvedValueOnce({
      clientId: 10, clientCaseId: 100, requireContractOnTaskCreation: mandatory,
      contracts: [
        { id: 1, number: 'А-1', billingMode: 'Actual', status: 'Concluded' },
        { id: 2, number: 'Ф-2', billingMode: 'Fixed', status: 'Concluded' },
        { id: 3, number: 'Ч-3', billingMode: 'Actual', status: 'Draft' },
      ],
    });
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode, requireContractOnTaskCreation: mandatory } });
    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Клиент' }));
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));
    fireEvent.change(screen.getByTestId('task-billing-wizard-case'), { target: { value: '100' } });
    expect(!!screen.queryByRole('button', { name: 'Неоплачиваемая задача' })).toBe(!mandatory);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить договор' }));
    expect(await screen.findByText('Укажите, по какому договору выполняется работа.')).toBeTruthy();
    expect(!!screen.queryByRole('button', { name: /^Внутренняя задача/ })).toBe(!mandatory);
    expect(screen.queryByRole('button', { name: /^Платная задача/ })).toBeNull();
    if (mandatory) expect(screen.queryByText(/Ч-3/)).toBeNull();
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
    { taskCardWindowMode: 'modern' as const, legalEntity: false, caseId: null },
    { taskCardWindowMode: 'modern' as const, legalEntity: false, caseId: '100' },
    { taskCardWindowMode: 'legacy' as const, legalEntity: true, caseId: null },
    { taskCardWindowMode: 'modern' as const, legalEntity: true, caseId: null },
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
    } else {
      const cases = screen.getByTestId<HTMLSelectElement>('task-billing-wizard-case');
      expect(cases.selectedOptions[0].textContent).toBe('Только клиент, без дела');
      expect(screen.getByText(/Чтобы оставить только клиента/)).toBeTruthy();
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

  it('shows unbilled work and distinct clients in one filter', async () => {
    await renderJournal([
      createTask({ id: 301, clientId: 10, billingStatus: 'unbilled' }),
      createTask({ id: 302, clientId: 10, billingStatus: 'unbilled' }),
      createTask({ id: 303, clientId: null, legalEntityId: 20, billingStatus: 'unbilled' }),
      createTask({ id: 304, billingStatus: 'fixed' }),
      createTask({ id: 305, billingStatus: 'internal' }),
      createTask({ id: 306, billingStatus: 'invoiced' }),
      createTask({ id: 307, billingStatus: 'legacy' }),
    ], { billingAnalysisMode: true });

    const analysis = await screen.findByTestId('task-unbilled-reminder');
    expect(within(analysis).getByText('3 задачи без счёта у 2 клиентов')).toBeTruthy();
    expect(within(analysis).getByText('По фиксированному договору: 1')).toBeTruthy();
    expect(within(analysis).getByText('Неоплачиваемые: 1')).toBeTruthy();
    expect(within(analysis).getByText('Уже включены в счёт: 1')).toBeTruthy();
    expect(within(analysis).getByText('Нужно распределить: 1')).toBeTruthy();
    fireEvent.click(within(analysis).getByRole('button', { name: '3 задачи без счёта у 2 клиентов' }));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'unbilled', sortBy: 'counterparty', sortDir: 'asc' }),
      expect.anything(),
    ));
    expect(within(analysis).getByText(/Выполненные работы остаются здесь до включения в счёт/i)).toBeTruthy();
  });

  it('counts fixed-contract work for the selected period independently of the history status', async () => {
    const fixed = createTask({ id: 308, title: 'Открытая работа по договору', billingStatus: 'fixed' });
    const completed = createTask({ id: 309, title: 'Готовая работа по договору', billingStatus: 'fixed', status: 'done' });
    const outsidePeriod = createTask({
      id: 310, title: 'Работа за пределами периода', billingStatus: 'fixed', dueAt: '2099-01-01T09:00:00',
    });
    await renderJournal([fixed, completed, outsidePeriod], { billingAnalysisMode: true });
    fireEvent.change(screen.getByLabelText('Дата исполнения по'), { target: { value: '2098-12-31' } });
    fireEvent.change(screen.getByLabelText('Статус', { selector: 'select' }), { target: { value: 'done' } });
    expect(await screen.findByText(completed.title)).toBeTruthy();
    const historyEnd = apiMock.getTaskJournalItems.mock.lastCall?.[0]?.to;
    expect(historyEnd).toBeTruthy();
    const analysis = within(screen.getByTestId('task-unbilled-reminder'));
    fireEvent.click(await analysis.findByRole('button', { name: 'По фиксированному договору: 1' }));

    expect(await screen.findByText(fixed.title)).toBeTruthy();
    expect(screen.queryByText(completed.title)).toBeNull();
    expect(screen.queryByText(outsidePeriod.title)).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'fixed', status: 'active', to: historyEnd }),
      expect.anything(),
    );
  });

  it('keeps navigation to the task history when the last fixed-contract task is completed', async () => {
    const fixed = createTask({ id: 311, title: 'Последняя работа по договору', billingStatus: 'fixed' });
    const tasks = [fixed];
    await renderJournal(tasks, { billingAnalysisMode: true });
    const analysis = within(screen.getByTestId('task-unbilled-reminder'));
    fireEvent.click(analysis.getByRole('button', { name: 'По фиксированному договору: 1' }));
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'fixed' }), expect.anything(),
    ));
    tasks[0] = { ...fixed, status: 'done' };
    act(() => window.dispatchEvent(new CustomEvent('pp.task_journal.changed')));

    expect(await analysis.findByRole('button', { name: 'По фиксированному договору: 0' })).toBeTruthy();
    expect(screen.queryByText(fixed.title)).toBeNull();
    fireEvent.click(analysis.getByRole('button', { name: 'Все задачи' }));
    expect(await screen.findByText(fixed.title)).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: undefined, status: 'all' }), expect.anything(),
    );
  });

  it.each([
    { contractBlock: 'financialHistory', reason: /без однозначной привязки/, reviewLabel: 'Сверить с существующим счётом' },
    { contractBlock: 'reviewRequired', reason: /нужна отдельная проверка договора/, reviewLabel: 'Открыть сверку по клиенту' },
  ] as const)('returns from an incompatible invoice to the same mixed journal selection for $contractBlock', async ({ contractBlock, reason, reviewLabel }) => {
    const ordinary = createTask({ id: 450, title: 'Разовая работа без дела', clientCaseId: undefined,
      billingStatus: 'unbilled', clientBillingClassification: 'billable', updatedAt: '2026-12-04T08:00:00.1234567Z' });
    const protectedTask = createTask({ ...ordinary, id: 451, title: 'Работа по договору с оплатой',
      clientCaseId: 100, billingContractId: 90, billingMode: 'Actual' });
    const invoice = { id: 989, number: 'ТЕСТ-989', date: '2026-12-04', amount: 1000, type: 'Income',
      status: 'PartiallyPaid', clientId: protectedTask.clientId, clientCaseId: 999 };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    apiMock.getTaskJournalItem.mockResolvedValue(protectedTask);
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 2, items: [
      { id: ordinary.id, outcome: 'eligible', reason: null },
      { id: protectedTask.id, outcome: 'skipped', reason: 'contractual', contractBlock },
    ] });
    apiMock.bulkUpdateTaskJournalItems.mockResolvedValue({ requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
      items: [{ id: ordinary.id, outcome: 'updated', reason: null, updatedAt: '2026-12-04T09:00:00Z' }] });
    await renderJournal([ordinary, protectedTask], { settings: { contractTaskBillingMode: 'allowFutureClassification' } });

    for (const task of [ordinary, protectedTask]) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    let billing = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    expect(billing.getByRole('checkbox', { name: /включить выбранные завершённые/ })).toHaveProperty('checked', false);
    expect(billing.getByText(/Для смены учёта дело не требуется/)).toBeTruthy();
    expect(billing.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    expect(billing.getByRole('combobox', { name: /Выбрано: Внутренняя/ })).toBeTruthy();
    expect(billing.getByText(/Выберите «Неоплачиваемая по договору» в поле/)).toBeTruthy();
    await chooseUnpaidContract(billing);
    fireEvent.click(billing.getByRole('button', { name: 'Проверить без изменения' }));
    expect(await billing.findByText(reason)).toBeTruthy();
    if (contractBlock === 'reviewRequired') {
      expect(billing.getByRole('link', { name: 'Открыть задачу' }).getAttribute('href')).toBe(`/tasks/${protectedTask.id}`);
      expect(billing.getByText(/проверьте, какой договор указан/)).toBeTruthy();
    }
    expect(billing.getByText('Можно перевести → «Внутренняя».')).toBeTruthy();
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();

    fireEvent.click(billing.getByRole('button', { name: 'Изменить учёт' }));
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith({
      ids: [ordinary.id], billingClassification: 'internal', includeCompleted: false,
      allowContractClassification: true, expectedUpdatedAtById: { [ordinary.id]: ordinary.updatedAt },
    }));
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(await billing.findByRole('button', { name: reviewLabel }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await reconciliation.findByText(protectedTask.title)).toBeTruthy();
    expect(reconciliation.queryByText(ordinary.title)).toBeNull();
    expect(reconciliation.queryByRole('button', { name: 'Подготовить новый счёт' })).toBeNull();
    expect(reconciliation.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    const invoices = reconciliation.getByRole('combobox', { name: /^Счёт для сверки/ });
    await waitFor(() => expect(invoices).toHaveProperty('disabled', false));
    fireEvent.click(invoices);
    fireEvent.click(await screen.findByRole('option', { name: /ТЕСТ-989/ }));
    await reconciliation.findByText(/Выбранный счёт относится к другому делу/);
    expect(reconciliation.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    fireEvent.click(reconciliation.getByRole('button', { name: 'Вернуться к проверке учёта' }));

    billing = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    expect(billing.getByText(/Зафиксировано: 2/)).toBeTruthy();
    expect(billing.getByText('Учёт изменён → «Внутренняя».')).toBeTruthy();
    expect(billing.getByText(reason)).toBeTruthy();
    expect(billing.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each([false, true])('resumes the same partial billing result after invoice review (link task: %s)', async (linkTask) => {
    const approved = createTask({ id: 410, title: 'Подготовка заявления', status: 'done', billingStatus: 'unbilled', clientCaseId: undefined });
    const protectedTask = createTask({ ...approved, id: 411, title: 'Подготовка отчёта', billingContractId: 88, billingMode: 'Actual',
      clientCaseId: linkTask ? 100 : undefined, updatedAt: '2026-12-03T07:02:00.1234567Z' });
    const concurrent = createTask({ ...approved, id: 415, title: 'Подготовка дополнительных пояснений',
      updatedAt: '2026-12-03T07:00:00Z' });
    const freshConcurrent = { ...concurrent, updatedAt: '2026-12-03T08:00:01.1234567Z' };
    const fixed = createTask({ id: 412, title: 'Подготовка по фиксированному договору', billingStatus: 'fixed' });
    const invoiced = createTask({ id: 413, title: 'Подготовка по выставленному счёту', billingStatus: 'invoiced', billingInvoiceId: 986 });
    const internal = createTask({ id: 414, title: 'Подготовка внутренней записки', billingStatus: 'internal' });
    const tasks = [approved, protectedTask, concurrent, fixed, invoiced, internal];
    const freshProtected = { ...protectedTask, updatedAt: '2026-12-03T08:00:02.1234567Z' };
    const invoice = { id: 987, number: '1980', date: '2026-11-30', amount: 1000, type: 'Income', status: 'PartiallyPaid',
      clientId: protectedTask.clientId, clientCaseId: protectedTask.clientCaseId,
      billingReconciliationUpdatedAt: '2026-12-03T07:04:00Z', lineItems: [{ id: 1, name: 'Работы по договору', quantity: 1, unit: 'шт' }] };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    const financialBlock = { id: 411, outcome: 'skipped', reason: 'contractual', contractBlock: 'financialHistory' };
    apiMock.previewTaskBilling.mockResolvedValueOnce({ requested: 3, items: [
      { id: 410, outcome: 'eligible', reason: null },
      financialBlock,
      { id: 415, outcome: 'eligible', reason: null },
    ] }).mockResolvedValueOnce({ requested: linkTask ? 1 : 2, items: [
      ...(linkTask ? [] : [financialBlock]),
      { id: 415, outcome: 'eligible', reason: null },
    ] });
    apiMock.getTaskJournalItem.mockImplementation(async id => id === protectedTask.id
      ? tasks[1].billingInvoiceId ? tasks[1] : freshProtected
      : freshConcurrent);
    if (linkTask) {
      apiMock.bulkLinkTaskBillingInvoice.mockImplementationOnce(async () => {
        tasks[1] = { ...protectedTask, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
        return [tasks[1]];
      });
    }
    apiMock.bulkUpdateTaskJournalItems.mockImplementationOnce(async () => {
      tasks[0] = { ...approved, billingStatus: 'internal', clientBillingClassification: 'internal' };
      tasks[2] = freshConcurrent;
      return { requested: 2, updated: 1, unchanged: 0, skipped: 0, conflicted: 1, items: [
        { id: 410, outcome: 'updated', reason: null, updatedAt: '2026-12-03T08:00:00Z' },
        { id: 415, outcome: 'conflict', reason: 'versionConflict', updatedAt: freshConcurrent.updatedAt },
      ] };
    }).mockImplementationOnce(async () => {
      tasks[2] = { ...freshConcurrent, billingStatus: 'internal', clientBillingClassification: 'internal' };
      return { requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
        items: [{ id: 415, outcome: 'updated', reason: null, updatedAt: '2026-12-03T08:01:00Z' }] };
    });
    await renderJournal(tasks, { billingAnalysisMode: true, initialBillingFilter: 'unbilled', waitForTitle: approved.title,
      onCreateInvoiceDraft: vi.fn(), settings: { contractTaskBillingMode: 'allowFutureClassification' } });

    expect(screen.getByRole('heading', { name: 'Задачи без счёта' })).toBeTruthy();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(
      expect.objectContaining({ billingStatus: 'unbilled', status: 'all' }), expect.anything(),
    );
    expect(screen.queryByText(fixed.title)).toBeNull();
    expect(screen.queryByText(invoiced.title)).toBeNull();
    expect(screen.queryByText(internal.title)).toBeNull();
    const search = screen.getByRole('textbox', { name: 'Поиск задач над таблицей' });
    fireEvent.change(search, { target: { value: 'Подготовка' } });
    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ billingStatus: 'unbilled', search: 'Подготовка' }), expect.anything(),
    ));
    for (const task of [approved, protectedTask, concurrent]) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    }
    const openStandalone = screen.getByRole('button', { name: 'Сверка по клиенту' });
    expect(openStandalone).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Подготовить новый счёт (3)' })).toBeTruthy();
    fireEvent.click(openStandalone);
    const initialReview = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await initialReview.findByText(approved.title)).toBeTruthy();
    expect(initialReview.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', true);
    fireEvent.click(initialReview.getByRole('button', { name: 'Закрыть' }));
    expect(screen.queryByRole('dialog', { name: 'Массовая смена учёта задач' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: `Выбрать задачу ${approved.title}` })).toHaveProperty('checked', true);

    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    let bulk = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    expect(screen.queryByRole('dialog', { name: 'Сверка по клиенту' })).toBeNull();
    expect(bulk.getByText(/Зафиксировано: 3/)).toBeTruthy();
    expect(bulk.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    expect(bulk.getByRole('checkbox', { name: /включить выбранные завершённые/ })).toHaveProperty('checked', true);
    await chooseUnpaidContract(bulk);
    fireEvent.click(bulk.getByRole('button', { name: 'Проверить без изменения' }));
    expect((await bulk.findByRole('status')).textContent).toContain('Можно изменить 2');
    expect(apiMock.previewTaskBilling).toHaveBeenCalledWith(expect.objectContaining({
      ids: [410, 411, 415], includeCompleted: true, allowContractClassification: true,
    }), expect.anything());
    expect(bulk.getByText(/без однозначной привязки/)).toBeTruthy();
    expect(bulk.getAllByText('Можно перевести → «Внутренняя».')).toHaveLength(2);
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();

    fireEvent.click(bulk.getByRole('button', { name: 'Изменить учёт' }));
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ids: [410, 415], billingClassification: 'internal', includeCompleted: true }),
    ));
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: `Выбрать задачу ${approved.title}` })).toBeNull());
    expect(screen.getByRole('button', { name: '2 задачи без счёта у 1 клиента' })).toBeTruthy();
    expect(search).toHaveProperty('value', 'Подготовка');

    fireEvent.click(bulk.getByRole('button', { name: 'Сверить с существующим счётом' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await reconciliation.findByText(protectedTask.title)).toBeTruthy();
    expect(reconciliation.queryByText(concurrent.title)).toBeNull();
    expect(document.activeElement).toBe(reconciliation.getByRole('textbox', { name: 'Поиск по номеру счёта' }));
    const link = () => reconciliation.getByRole('button', { name: 'Привязать к счёту' });
    expect(link()).toHaveProperty('disabled', true);
    expect(reconciliation.queryByRole('button', { name: 'Подготовить новый счёт' })).toBeNull();
    fireEvent.click(reconciliation.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /1980/ }));
    expect(await reconciliation.findByText('Состав счёта №1980')).toBeTruthy();
    expect(link()).toHaveProperty('disabled', !linkTask);
    if (!linkTask) {
      expect(reconciliation.getByText(/У выбранного счёта другой договор или указано дело/)).toBeTruthy();
      expect(reconciliation.getByRole('link', { name: 'Открыть задачу' }).getAttribute('href')).toBe('/tasks/411');
    }
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    if (linkTask) {
      dialogMock.confirm.mockResolvedValueOnce(false);
      fireEvent.click(link());
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
        title: 'Привязать выбранные задачи к счёту №1980?',
      })));
      expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
      await waitFor(() => expect(link()).toHaveProperty('disabled', false));
      fireEvent.click(link());
      expect(await reconciliation.findByText('К счёту №1980 привязано задач: 1.')).toBeTruthy();
      expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id,
        invoice.billingReconciliationUpdatedAt, { [protectedTask.id]: freshProtected.updatedAt });
    }
    fireEvent.click(reconciliation.getByRole('button', { name: 'Вернуться к проверке учёта' }));

    const resumed = await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' });
    bulk = within(resumed);
    expect(resumed.contains(document.activeElement)).toBe(true);
    expect(bulk.getByText(/Зафиксировано: 3/)).toBeTruthy();
    expect(bulk.getByText('Учёт изменён → «Внутренняя».')).toBeTruthy();
    expect(bulk.getByText(/без однозначной привязки/)).toBeTruthy();
    expect(bulk.getByRole('combobox', { name: /Выбрано: Неоплачиваемая по договору/ })).toBeTruthy();
    expect(bulk.getByRole('checkbox', { name: /включить выбранные завершённые/ })).toHaveProperty('checked', true);
    expect(bulk.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(1);
    expect(apiMock.previewTaskBilling).toHaveBeenCalledTimes(1);
    expect(apiMock.getTaskJournalItem).toHaveBeenCalledExactlyOnceWith(411, expect.objectContaining({ cache: 'no-store' }));
    apiMock.getTaskJournalItem.mockClear();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledTimes(linkTask ? 1 : 0);

    fireEvent.click(bulk.getByRole('button', { name: 'Обновить оставшиеся задачи' }));
    const checkAgain = await bulk.findByRole('button', { name: 'Проверить без изменения' });
    expect(apiMock.getTaskJournalItem.mock.calls.map(([id]) => id).sort()).toEqual([411, 415]);
    expect(bulk.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', true);
    if (linkTask) {
      expect(bulk.getByText('Со счётом, вне повтора: 1.')).toBeTruthy();
      expect(bulk.getByText(/Есть связанный счёт/)).toBeTruthy();
    }
    fireEvent.click(checkAgain);
    await waitFor(() => expect(bulk.getByRole('button', { name: 'Подтвердить повтор оставшихся' })).toHaveProperty('disabled', false));
    expect(apiMock.previewTaskBilling).toHaveBeenLastCalledWith(expect.objectContaining({
      ids: linkTask ? [415] : [411, 415],
      expectedUpdatedAtById: { ...(linkTask ? {} : { 411: freshProtected.updatedAt }), 415: freshConcurrent.updatedAt },
    }), expect.anything());
    fireEvent.click(bulk.getByRole('button', { name: 'Подтвердить повтор оставшихся' }));
    await waitFor(() => expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({
      ids: [415], expectedUpdatedAtById: { 415: freshConcurrent.updatedAt },
    })));
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledTimes(2);
  });

  it.each([
    { change: 'escape', unbilledEntry: true },
    { change: 'invoice access', unbilledEntry: true },
    { change: 'invoice access', unbilledEntry: false },
    { change: 'filter', unbilledEntry: true },
    { change: 'invoice access', unbilledEntry: true, contractBlock: 'reviewRequired' },
  ])('guards a paused invoice review after $change (unbilled entry: $unbilledEntry)', async ({ change, unbilledEntry, contractBlock = 'financialHistory' }) => {
    authState.isAdmin = false;
    permissionsState.accountCanEdit = change !== 'escape';
    const ordinary = createTask({ id: 440, title: 'Работа для счета', billingStatus: 'unbilled', authorUserId: authState.user.id });
    const protectedTask = createTask({ ...ordinary, id: 441, title: 'Работа по договору', billingContractId: 89, billingMode: 'Actual' });
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 2, items: [
      { id: ordinary.id, outcome: 'eligible', reason: null },
      { id: protectedTask.id, outcome: 'skipped', reason: 'contractual', contractBlock },
    ] });
    await renderJournal([ordinary, protectedTask], { billingAnalysisMode: unbilledEntry, initialBillingFilter: unbilledEntry ? 'unbilled' : undefined,
      withRoleRerender: true, withRoute: true, settings: { contractTaskBillingMode: 'allowFutureClassification' } });
    for (const task of [ordinary, protectedTask]) {
      fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    const billing = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    fireEvent.click(billing.getByRole('combobox', { name: /^Новый тип учёта выбранных задач/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Платная' }));
    fireEvent.click(billing.getByRole('checkbox', { name: /включить выбранные завершённые/ }));
    const includeContracts = billing.getByRole('checkbox', { name: /включить договорные задачи без счетов/i });
    await waitFor(() => expect(includeContracts).toHaveProperty('disabled', false));
    fireEvent.click(includeContracts);
    fireEvent.click(billing.getByRole('button', { name: 'Проверить без изменения' }));
    await waitFor(() => expect(billing.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', false));
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(billing.getByRole('button', { name: 'Изменить учёт' }));
    const reviewButton = await billing.findByRole('button', {
      name: contractBlock === 'reviewRequired' ? 'Открыть сверку по клиенту' : 'Сверить с существующим счётом',
    });
    fireEvent.click(reviewButton);
    const review = await screen.findByRole('dialog', { name: 'Сверка по клиенту' });
    const resume = within(review).getByRole('button', { name: 'Вернуться к проверке учёта' });

    if (change === 'escape') {
      expect(within(review).queryByRole('button', { name: 'Привязать к счёту' })).toBeNull();
      expect(within(review).getByText(/Для привязки нужен доступ на изменение счетов/)).toBeTruthy();
      const escape = vi.fn();
      window.addEventListener('keydown', escape);
      try {
        fireEvent.keyDown(within(review).getByRole('textbox', { name: 'Поиск по номеру счёта' }), { key: 'Escape' });
      } finally {
        window.removeEventListener('keydown', escape);
      }
      expect(escape).not.toHaveBeenCalled();
      const reopened = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
      expect(reopened.getByRole('combobox', { name: /^Новый тип учёта выбранных задач/ }).textContent).toContain('Платная');
      expect(reopened.getByRole('checkbox', { name: /включить выбранные завершённые/ })).toHaveProperty('checked', false);
      expect(reopened.getByRole('checkbox', { name: /включить договорные задачи без счетов/i })).toHaveProperty('checked', true);
      expect(reopened.getByText(/Предыдущая проверка/)).toBeTruthy();
      expect(reopened.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    } else {
      if (change === 'invoice access') {
        authState.user = { ...authState.user, role: { id: 81 } };
        permissionsState.accountCanView = false;
        fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
      } else {
        fireEvent.change(screen.getByRole('textbox', { name: 'Поиск задач над таблицей' }), { target: { value: 'договору' } });
      }
      await waitFor(() => expect(document.body.contains(review)).toBe(false));
      fireEvent.click(resume);
      expect(screen.queryByRole('dialog', { name: 'Массовая смена учёта задач' })).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: 'Открыть зафиксированный учёт задач' }));
      const reopened = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
      expect(reopened.getByText(/Изменилась область или права/)).toBeTruthy();
      expect(reopened.queryByText(/без однозначной привязки/)).toBeNull();
      expect(reopened.queryByRole('link', { name: 'Открыть задачу' })).toBeNull();
      expect(reopened.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    }
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(apiMock.previewTaskBilling).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('reviews existing invoice lines and links a confirmed group from the selected client', async () => {
    const first = createTask({ id: 341, title: 'Подготовка заявления', clientCaseTitle: 'Сверяемое дело', billingStatus: 'unbilled',
      updatedAt: '2026-10-24T01:02:03.1234567Z' });
    const second = createTask({ ...first, id: 342, title: 'Подача заявления', status: 'done', updatedAt: undefined });
    const other = createTask({ id: 343, title: 'Работа другого клиента', clientId: 11, billingStatus: 'unbilled' });
    const tasks = [first, second, other];
    const invoice = { id: 987, number: 'SYNTHETIC-987', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: first.clientId, clientCaseId: first.clientCaseId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [{ id: 1, name: 'Подготовка и подача заявления', quantity: 1, unit: 'шт' }] };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    apiMock.bulkLinkTaskBillingInvoice.mockImplementation(async () => {
      tasks[0] = { ...first, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
      tasks[1] = { ...second, billingStatus: 'invoiced', billingInvoiceId: invoice.id };
      return tasks.slice(0, 2);
    });
    await renderJournal(tasks, { billingAnalysisMode: true });
    fireEvent.click(screen.getByRole('button', { name: '3 задачи без счёта у 2 клиентов' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Выбрать задачу Подготовка заявления' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText('Подача заявления')).toBeTruthy();
    expect(dialog.queryByText(other.title)).toBeNull();
    expect(apiMock.getInvoices).toHaveBeenCalledWith(expect.objectContaining({ type: 'Income', clientRole: 'counterparty', clientId: first.clientId }), expect.anything());
    fireEvent.click(dialog.getByRole('button', { name: 'Выбрать все задачи: Сверяемое дело на странице' }));
    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /SYNTHETIC-987/ }));
    expect(await dialog.findByText(/Подготовка и подача заявления/)).toBeTruthy();

    const linkButton = dialog.getByRole('button', { name: 'Привязать к счёту' });
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(linkButton);
    await waitFor(() => expect((linkButton as HTMLButtonElement).disabled).toBe(false));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    fireEvent.click(linkButton);
    expect(await dialog.findByText('К счёту №SYNTHETIC-987 привязано задач: 2.')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(987, invoice.billingReconciliationUpdatedAt, {
      341: first.updatedAt, 342: null,
    });
    await waitFor(() => expect(dialog.queryByText(first.title)).toBeNull());
  });

  it('reviews one unselected control task without a case and leaves checked work and protected payouts alone', async () => {
    const work = createTask({ id: 710, title: 'Работа по заказу', billingStatus: 'unbilled', clientBillingClassification: 'billable' });
    const control = createTask({ ...work, id: 711, title: 'Проверить движение по делу', type: 'control',
      clientCaseId: null, clientCaseTitle: undefined, status: 'done', tags: ['автоконтроль'] });
    const paid = { ...control, id: 712, title: 'Контроль с выплатой', contractorPaymentId: 85 };
    const tasks = [work, control, paid];
    apiMock.getInvoices.mockResolvedValue({ items: [], total: 0 });
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 1, items: [{ id: control.id, outcome: 'eligible' }] });
    apiMock.bulkUpdateTaskJournalItems.mockImplementationOnce(async () => {
      const updatedAt = '2026-12-11T10:00:00Z';
      tasks[1] = { ...control, updatedAt, billingStatus: 'internal', clientBillingClassification: 'internal' };
      return { requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0, items: [{ id: control.id, outcome: 'updated', updatedAt }] };
    });
    await renderJournal(tasks, { billingAnalysisMode: true, initialBillingFilter: 'unbilled' });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${work.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const review = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    const one = await review.findByRole('button', { name: 'Не выставлять счёт за задачу №711' });
    expect(review.getByText(paid.title)).toBeTruthy();
    expect(review.queryByRole('button', { name: /Не выставлять счёт за задачу №712/ })).toBeNull();
    expect(review.getByRole('checkbox', { name: /Проверить движение/ })).toHaveProperty('checked', false);
    fireEvent.click(one);
    const wizard = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    expect(wizard.queryByText(work.title)).toBeNull();
    expect(wizard.getByRole('button', { name: 'Новый выбор с текущей страницы' })).toHaveProperty('disabled', true);
    expect(wizard.getByRole('button', { name: 'Изменить учёт' })).toHaveProperty('disabled', true);
    fireEvent.click(await wizard.findByRole('button', { name: 'Проверить без изменения' }));
    await wizard.findByText('Можно перевести → «Внутренняя».');
    const expected = { ids: [control.id], billingClassification: 'internal', includeCompleted: true,
      expectedUpdatedAtById: { [control.id]: control.updatedAt } };
    expect(apiMock.previewTaskBilling).toHaveBeenCalledExactlyOnceWith(expected, expect.anything());
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(wizard.getByRole('button', { name: 'Изменить учёт' }));
    await wizard.findByText('Учёт изменён → «Внутренняя».');
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith(expected);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    fireEvent.click(wizard.getByRole('button', { name: 'Закрыть' }));
    const returned = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await returned.findByRole('checkbox', { name: /Работа по заказу/ })).toHaveProperty('checked', true);
    expect(returned.queryByText(control.title)).toBeNull();
  });

  it('does not offer to reclassify a control task without edit rights', async () => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    permissionsState.taskViewScope = 'all';
    const task = createTask({ id: 715, title: 'Контроль без прав на изменение', type: 'control',
      clientCaseId: null, clientCaseTitle: undefined, billingStatus: 'unbilled', clientBillingClassification: 'billable' });
    apiMock.getInvoices.mockResolvedValue({ items: [], total: 0 });
    await renderJournal([task], { billingAnalysisMode: true, initialBillingFilter: 'unbilled', onCreateInvoiceDraft: vi.fn() });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const review = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await review.findByText('Недостаточно прав на изменение этой задачи.');
    expect(review.queryByRole('button', { name: /Не выставлять счёт/ })).toBeNull();
    expect(review.queryByRole('button', { name: 'Изменить учёт выбранных задач' })).toBeNull();
    expect(apiMock.previewTaskBilling).not.toHaveBeenCalled();
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('requires a reason and rechecks the selection after editing a covered-work decision', async () => {
    const task = createTask({ id: 614, title: 'Услуги по договору', clientCaseId: null, billingContractId: 51,
      billingStatus: 'unbilled', billingMode: 'Actual', clientBillingClassification: 'billable' });
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 1, items: [{ id: task.id, outcome: 'eligible' }] });
    await renderJournal([task], { billingAnalysisMode: true, initialBillingFilter: 'unbilled',
      settings: { contractTaskBillingMode: 'allowFutureClassification' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    const wizard = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    fireEvent.click(wizard.getByRole('combobox', { name: /^Новый тип учёта выбранных задач/ }));
    const option = await screen.findByRole('option', { name: 'Работа уже учтена в договоре' });
    await waitFor(() => expect(option).toHaveProperty('disabled', false));
    fireEvent.click(option);
    const inspect = wizard.getByRole('button', { name: 'Проверить без изменения' });
    expect(inspect).toHaveProperty('disabled', true);
    const input = wizard.getByRole('textbox', { name: /Причина для истории/ });
    const reviewed = wizard.getByRole('checkbox', { name: /Как администратор подтверждаю сверку/ });
    expect(reviewed).toHaveProperty('disabled', true);
    fireEvent.change(input, { target: { value: ' По договору ' } });
    fireEvent.click(reviewed);
    fireEvent.click(inspect);
    await wizard.findByText('Можно перевести → «Неоплачиваемая по договору».');
    expect(apiMock.previewTaskBilling).toHaveBeenCalledWith(expect.objectContaining({
      ids: [614], coveredByContract: true, confirmedContractReview: true, allowContractClassification: true, billingReason: 'По договору',
    }), expect.anything());
    const apply = wizard.getByRole('button', { name: 'Изменить учёт' });
    expect(apply).toHaveProperty('disabled', false);
    fireEvent.change(input, { target: { value: 'После дополнительной сверки' } });
    expect(reviewed).toHaveProperty('checked', false);
    expect(apply).toHaveProperty('disabled', true);
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('prepares an actual contract invoice without inventing a case and rejects an unrelated invoice', async () => {
    const task = createTask({ id: 613, title: 'Работа без дела по факту', clientCaseId: null, clientCaseTitle: undefined,
      billingStatus: 'unbilled', clientBillingClassification: 'billable', billingContractId: 51, billingMode: 'Actual' });
    const invoice = { id: 619, number: 'TEST-619', date: '2026-11-01', amount: 1000, type: 'Income', status: 'Pending',
      clientId: task.clientId, contractId: 52, billingReconciliationUpdatedAt: task.updatedAt };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal([task], { billingAnalysisMode: true, initialBillingFilter: 'unbilled', onCreateInvoiceDraft });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const review = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    await review.findByText(/Без дела можно выставить счёт/);
    fireEvent.click(review.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /TEST-619/ }));
    await review.findByText('Состав счёта №TEST-619');
    expect(review.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    fireEvent.click(review.getByRole('button', { name: 'Подготовить новый счёт' }));
    expect(onCreateInvoiceDraft).toHaveBeenCalledTimes(1);
    expect(onCreateInvoiceDraft.mock.calls[0][0]).toMatchObject({
      form: { contractId: '51', clientCaseReference: '' }, selectedClientCaseIds: [], billingTaskIds: [613],
    });
  });

  it.each([false, true])('changes only the selected task without a case from client reconciliation (contract: %s)', async (contractual) => {
    const task = createTask({ id: 611, title: 'Выбранная работа без дела', clientCaseId: undefined, clientCaseTitle: undefined,
      billingStatus: 'unbilled', clientBillingClassification: 'billable', ...(contractual ? { billingContractId: 51, billingMode: 'Actual' } : {}),
    });
    const other = { ...task, id: 612, title: 'Другая работа того же клиента' };
    const tasks = [task, other];
    const invoice = { id: 619, number: 'TEST-619', date: '2026-11-01', amount: 1000, type: 'Income', status: 'Pending',
      clientId: task.clientId, billingReconciliationUpdatedAt: task.updatedAt,
    };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    apiMock.previewTaskBilling.mockResolvedValue({ requested: 1, items: [{ id: task.id, outcome: 'eligible' }] });
    apiMock.bulkUpdateTaskJournalItems.mockImplementationOnce(async () => {
      const updatedAt = '2026-12-07T06:15:00Z';
      tasks[0] = { ...task, updatedAt, billingStatus: 'internal', clientBillingClassification: 'internal' };
      return { requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
        items: [{ id: task.id, outcome: 'updated', updatedAt }],
      };
    });
    const onCreateInvoiceDraft = vi.fn();
    await renderJournal(tasks, { billingAnalysisMode: true, initialBillingFilter: 'unbilled', onCreateInvoiceDraft,
      settings: { contractTaskBillingMode: 'allowFutureClassification', allowActualInvoicesWithoutCase: false },
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${task.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const reconciliation = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await reconciliation.findByRole('checkbox', { name: new RegExp(task.title) })).toHaveProperty('checked', true);
    expect(reconciliation.getByRole('checkbox', { name: new RegExp(other.title) })).toHaveProperty('checked', false);
    expect(reconciliation.getAllByText('Для привязки к счёту нужно дело.')).toHaveLength(2);
    expect(reconciliation.getByText(/Смену учёта можно проверить без дела/)).toBeTruthy();
    fireEvent.click(reconciliation.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /TEST-619/ }));
    await reconciliation.findByText('Состав счёта №TEST-619');
    expect(reconciliation.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    expect(reconciliation.getByRole('button', { name: 'Подготовить новый счёт' })).toHaveProperty('disabled', true);

    fireEvent.click(reconciliation.getByRole('button', { name: 'Изменить учёт выбранных задач' }));
    const wizard = within(await screen.findByRole('dialog', { name: 'Массовая смена учёта задач' }));
    if (contractual) await chooseUnpaidContract(wizard);
    fireEvent.click(wizard.getByRole('button', { name: 'Проверить без изменения' }));
    const label = contractual ? 'Неоплачиваемая по договору' : 'Внутренняя';
    await wizard.findByText(`Можно перевести → «${label}».`);
    const expected = { ids: [task.id], billingClassification: 'internal', includeCompleted: true,
      ...(contractual ? { allowContractClassification: true } : {}), expectedUpdatedAtById: { [task.id]: task.updatedAt },
    };
    expect(apiMock.previewTaskBilling).toHaveBeenCalledExactlyOnceWith(expected, expect.anything());
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
    fireEvent.click(wizard.getByRole('button', { name: 'Изменить учёт' }));
    await wizard.findByText(`Учёт изменён → «${label}».`);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(apiMock.bulkUpdateTaskJournalItems).toHaveBeenCalledExactlyOnceWith(expected);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
  });

  it('retains the selected unbilled task outside the first client reconciliation page', async () => {
    const chosen = createTask({ id: 451, title: 'Выбранная работа с другой страницы', billingStatus: 'unbilled' });
    const firstPage = createTask({ ...chosen, id: 452, title: 'Другая работа того же клиента' });
    const invoice = { id: 990, number: 'SYNTHETIC-990', date: '2026-10-30', amount: 1000, type: 'Income', status: 'Pending',
      clientId: chosen.clientId, clientCaseId: chosen.clientCaseId, billingReconciliationUpdatedAt: '2026-11-01T08:00:00Z',
      lineItems: [{ id: 1, name: 'Согласованная работа', quantity: 1, unit: 'шт' }] };
    apiMock.getInvoices.mockResolvedValue({ items: [invoice], total: 1 });
    apiMock.getInvoice.mockResolvedValue(invoice);
    await renderJournal([chosen], { billingAnalysisMode: true, initialBillingFilter: 'unbilled' });
    const freshVersion = '2026-11-02T08:00:00Z';
    apiMock.getTaskJournalItem.mockResolvedValue({ ...chosen, updatedAt: freshVersion });
    apiMock.bulkLinkTaskBillingInvoice.mockResolvedValue([{ ...chosen, billingStatus: 'invoiced', billingInvoiceId: invoice.id }]);
    apiMock.getTaskJournalItems.mockImplementation(async (params: Record<string, unknown> = {}) =>
      params.clientId === chosen.clientId && params.page === 1 && params.pageSize === 100
        ? { items: [firstPage], total: 101, page: 1, pageSize: 100 }
        : { items: [chosen], total: 1, page: 1, pageSize: 100 });

    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${chosen.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(firstPage.title)).toBeTruthy();
    expect(dialog.getByRole('checkbox', { name: new RegExp(chosen.title) })).toHaveProperty('checked', true);
    expect(dialog.getByRole('checkbox', { name: new RegExp(firstPage.title) })).toHaveProperty('checked', false);
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(apiMock.getTaskJournalItem).toHaveBeenCalledExactlyOnceWith(chosen.id, expect.objectContaining({ cache: 'no-store' }));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole('combobox', { name: /^Счёт для сверки/ }));
    fireEvent.click(await screen.findByRole('option', { name: /SYNTHETIC-990/ }));
    expect(await dialog.findByText(/Согласованная работа/)).toBeTruthy();
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(1));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', false));
    fireEvent.click(dialog.getByRole('button', { name: 'Привязать к счёту' }));
    expect(await dialog.findByText('К счёту №SYNTHETIC-990 привязано задач: 1.')).toBeTruthy();
    expect(apiMock.bulkLinkTaskBillingInvoice).toHaveBeenCalledExactlyOnceWith(invoice.id,
      invoice.billingReconciliationUpdatedAt, { [chosen.id]: freshVersion });
    await waitFor(() => expect(dialog.queryByText(chosen.title)).toBeNull());
  });

  it('excludes a selected reconciliation task that becomes unavailable on refresh', async () => {
    const chosen = createTask({ id: 451, title: 'Работа с изменившейся доступностью', billingStatus: 'unbilled' });
    const firstPage = createTask({ ...chosen, id: 452, title: 'Доступная работа того же клиента' });
    await renderJournal([chosen], { billingAnalysisMode: true, initialBillingFilter: 'unbilled' });
    apiMock.getTaskJournalItem.mockResolvedValueOnce(chosen).mockResolvedValueOnce({ ...chosen, clientId: 999 });
    apiMock.getTaskJournalItems.mockResolvedValue({ items: [firstPage], total: 101, page: 1, pageSize: 100 });
    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${chosen.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(chosen.title)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить' }));
    expect(await dialog.findByRole('alert')).toHaveProperty('textContent',
      'Некоторые выбранные задачи недоступны или их учёт изменился. Проверьте список перед продолжением.');
    expect(dialog.queryByText(chosen.title)).toBeNull();
    expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'done'] as const)('checks the current status of an off-page reconciliation task before drafting an invoice: %s', async status => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    const onCreateInvoiceDraft = vi.fn();
    const chosen = createTask({ id: 453, title: 'Проверка документов', assigneeUserId: 9,
      clientBillingClassification: 'billable', billingMode: 'Actual', billingStatus: 'unbilled' });
    await renderJournal([chosen], { billingAnalysisMode: true, initialBillingFilter: 'unbilled', onCreateInvoiceDraft });
    const other = createTask({ ...chosen, id: 454, title: 'Другая работа клиента' });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [chosen], total: 1 })
      .mockResolvedValue({ items: [other], total: 101 });
    apiMock.getTaskJournalItem.mockResolvedValue({ ...chosen, status, result: 'Документы проверены' });

    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${chosen.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    expect(await dialog.findByText(chosen.title)).toBeTruthy();
    const prepare = () => dialog.getByRole('button', { name: 'Подготовить новый счёт' });
    expect(prepare()).toHaveProperty('disabled', false);
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить' }));
    expect(await dialog.findByText(other.title)).toBeTruthy();
    expect(apiMock.getTaskJournalItem).toHaveBeenCalledExactlyOnceWith(chosen.id, expect.objectContaining({ cache: 'no-store' }));
    expect(dialog.getByRole('button', { name: 'Привязать к счёту' })).toHaveProperty('disabled', true);
    if (status === 'cancelled') {
      expect(dialog.queryByText(chosen.title)).toBeNull();
      expect(dialog.getByRole('alert').textContent).toContain('Некоторые выбранные задачи недоступны');
      expect(dialog.getByText('Выбрано задач: 0')).toBeTruthy();
      expect(prepare()).toHaveProperty('disabled', true);
      expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    } else {
      expect(dialog.getByRole('checkbox', { name: new RegExp(chosen.title) })).toHaveProperty('checked', true);
      fireEvent.click(prepare());
      expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        billingTaskIds: [chosen.id], form: expect.objectContaining({ description: expect.stringContaining('Документы проверены') }),
      }));
    }
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
  });

  it('refreshes the current reconciliation selection when a newly selected task moves off the page', async () => {
    const initial = createTask({ id: 460, title: 'Задача, с которой открыли сверку', billingStatus: 'unbilled' });
    const added = createTask({ ...initial, id: 461, title: 'Задача, выбранная внутри сверки' });
    const unrelated = createTask({ ...initial, id: 462, title: 'Другая работа клиента' });
    let reconciliationPage = [initial, added, unrelated];
    await renderJournal([initial], { billingAnalysisMode: true, initialBillingFilter: 'unbilled' });
    apiMock.getTaskJournalItems.mockImplementation(async (params: Record<string, unknown> = {}) =>
      params.clientId === initial.clientId && params.page === 1 && params.pageSize === 100
        ? { items: reconciliationPage, total: 102, page: 1, pageSize: 100 }
        : { items: [initial], total: 1, page: 1, pageSize: 100 });
    const refreshed = { ...added, title: 'Свежая работа, выбранная внутри сверки', updatedAt: '2026-11-03T08:00:00Z' };
    apiMock.getTaskJournalItem.mockImplementation(async id => id === added.id ? refreshed : initial);

    fireEvent.click(await screen.findByRole('checkbox', { name: `Выбрать задачу ${initial.title}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Сверка по клиенту' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Сверка по клиенту' }));
    fireEvent.click(await dialog.findByRole('checkbox', { name: new RegExp(added.title) }));
    fireEvent.click(dialog.getByRole('checkbox', { name: new RegExp(initial.title) }));
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();

    reconciliationPage = [unrelated];
    fireEvent.click(dialog.getByRole('button', { name: 'Обновить' }));
    expect(await dialog.findByRole('checkbox', { name: new RegExp(refreshed.title) })).toHaveProperty('checked', true);
    expect(dialog.queryByText(initial.title)).toBeNull();
    expect(dialog.getByRole('checkbox', { name: new RegExp(unrelated.title) })).toHaveProperty('checked', false);
    expect(dialog.getByText('Выбрано задач: 1')).toBeTruthy();
    expect(apiMock.getTaskJournalItem).toHaveBeenCalledExactlyOnceWith(added.id, expect.objectContaining({ cache: 'no-store' }));
    expect(apiMock.bulkLinkTaskBillingInvoice).not.toHaveBeenCalled();
    expect(apiMock.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('DOC-11 blocks a mixed invoice when an old list still contains a cancelled billable task', async () => {
    const onCreateInvoiceDraft = vi.fn();
    const completed = createTask({ id: 321, title: 'Анализ дела', status: 'done', billingStatus: 'unbilled',
      clientBillingClassification: 'billable', billingMode: 'Actual' });
    const cancelled = createTask({ ...completed, id: 322, title: 'Отменённая работа', status: 'cancelled' });
    await renderJournal([completed], { billingAnalysisMode: true, onCreateInvoiceDraft, waitForTitle: null });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [completed, cancelled], total: 2, page: 1, pageSize: 25 });
    fireEvent.click(within(screen.getByTestId('task-unbilled-reminder')).getByRole('button', { name: '1 задача без счёта у 1 клиента' }));
    await screen.findByText('Отменённая работа');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все задачи на странице' }));
    const prepare = () => screen.getByRole('button', { name: /^Подготовить счёт/ });
    expect(prepare()).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Сверка по клиенту' })).toHaveProperty('disabled', true);
    expect(onCreateInvoiceDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать задачу Отменённая работа' }));
    fireEvent.click(prepare());
    expect(onCreateInvoiceDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ billingTaskIds: [321] }));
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

    expect(onCreateInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({
      billingTaskIds: [321],
      selectedClientCaseIds: [100],
      form: expect.objectContaining({ responsibleIds: ['7'] }),
      lineItems: [expect.objectContaining({ name: expect.stringMatching(/Подготовить иск \(задача №321 от/) })],
    }));

    const draft = onCreateInvoiceDraft.mock.calls[0][0];
    expect(draft.form.description).toContain('Счёт подготовлен на основе фактически выполненных услуг по задачам:');
    expect(draft.form.description).toContain('1. Задача №321 от 10.09.2026 — выполнена 20.09.2026. Подготовить иск.');
    expect(draft.form.description).toContain('Результат: Иск подготовлен и направлен клиенту');
    expect(draft.form.description).toContain(`${window.location.origin}/tasks/321`);
    expect(draft.form.description).toContain('Задачи созданы по поручению клиента и хранятся в электронном виде в CRM-системе исполнителя.');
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

    expect(onCreateInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({
      billingTaskIds: [322],
    }));
  });
});
