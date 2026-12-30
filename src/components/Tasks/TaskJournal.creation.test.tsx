import { setupTaskJournalTests, apiMock, dialogMock, toastMock, casesState, legalEntitiesState, authState, permissionsState, todayAt, toDatetimeLocalInputValue, dateKey, createTask, renderJournal, openFirstTaskForEdit, openNewTaskFormAsGlobalInternal, continueTaskWizardForClient } from './TaskJournal.test-support';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ClientCase, LegalEntitySummary } from '../../types';
import { fromTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { type TaskJournalAssignee } from '../../utils/taskJournalStore';

describe('TaskJournal', () => {
  setupTaskJournalTests();


  it('does not save a new task without a required counterparty', async () => {
    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });

    expect((screen.getByRole('button', { name: 'Проверить договор' }) as HTMLButtonElement).disabled).toBe(true);

    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it('finds and selects a client directly in the new task wizard', async () => {
    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const search = screen.getByRole('combobox', { name: 'Клиент' });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'Иванов' } });
    const listbox = await screen.findByRole('listbox', { name: 'Клиент' });
    fireEvent.click(within(listbox).getByRole('option', { name: /Иванов Иван Иванович/ }));

    expect((search as HTMLInputElement).value).toBe('Иванов Иван Иванович');
    expect(screen.queryByRole('listbox', { name: 'Клиент' })).toBeNull();
  });

  it('keeps the chosen client and case when a replacement search is cancelled', async () => {
    await renderJournal();
    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const search = screen.getByRole('combobox', { name: 'Клиент' }) as HTMLInputElement;
    fireEvent.focus(search);
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));
    const caseSelect = screen.getByTestId('task-billing-wizard-case') as HTMLSelectElement;
    fireEvent.change(caseSelect, { target: { value: '100' } });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'Другой' } });
    expect(caseSelect.value).toBe('100');
    expect((screen.getByRole('button', { name: 'Проверить договор' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Неоплачиваемая задача' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toContain('Иванов Иван Иванович');
    expect(caseSelect.value).toBe('100');
    expect(screen.queryByRole('listbox', { name: 'Клиент' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Проверить договор' }) as HTMLButtonElement).disabled).toBe(false);
    expect(apiMock.getTaskBillingContext).not.toHaveBeenCalled();
  });

  it('clears the previous case only after a different client is selected', async () => {
    legalEntitiesState.legalEntities = [{ id: 20, shortName: 'ООО Ромашка', inn: '5400000000' } as LegalEntitySummary];
    await renderJournal();
    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const search = screen.getByRole('combobox', { name: 'Клиент' }) as HTMLInputElement;
    fireEvent.focus(search);
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));
    const caseSelect = screen.getByTestId('task-billing-wizard-case') as HTMLSelectElement;
    fireEvent.change(caseSelect, { target: { value: '100' } });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'Ромашка' } });
    expect(caseSelect.value).toBe('100');
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /ООО Ромашка/ }));
    expect(search.value).toContain('ООО Ромашка');
    expect(caseSelect.value).toBe('');
    expect((screen.getByRole('button', { name: 'Проверить договор' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('selects a searched client with arrow keys and Enter', async () => {
    legalEntitiesState.legalEntities = [
      { id: 20, shortName: 'ООО Ромашка', inn: '5400000000' } as LegalEntitySummary,
      { id: 21, shortName: 'ООО Василек', inn: '7700000000' } as LegalEntitySummary,
    ];
    await renderJournal();
    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const search = screen.getByRole('combobox', { name: 'Клиент' }) as HTMLInputElement;
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'ООО' } });
    const options = within(screen.getByRole('listbox', { name: 'Клиент' })).getAllByRole('option');
    expect(options).toHaveLength(2);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search.getAttribute('aria-activedescendant')).toBe(options[0].id);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search.getAttribute('aria-activedescendant')).toBe(options[1].id);
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(search.getAttribute('aria-activedescendant')).toBe(options[0].id);
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(search.getAttribute('aria-activedescendant')).toBe(options[1].id);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(options[1].textContent).toContain(search.value);
    expect(search.value).toMatch(/^ООО /);
    expect(screen.queryByRole('listbox', { name: 'Клиент' })).toBeNull();
  });

  it('clears the highlighted option when the client search changes', async () => {
    legalEntitiesState.legalEntities = [{ id: 20, shortName: 'ООО Ромашка', inn: '5400000000' } as LegalEntitySummary];
    await renderJournal();
    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const search = screen.getByRole('combobox', { name: 'Клиент' });
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(search.getAttribute('aria-activedescendant')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'отсутствующий клиент' } });
    expect(search.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect((search as HTMLInputElement).value).toBe('отсутствующий клиент');
    expect(apiMock.getTaskBillingContext).not.toHaveBeenCalled();
  });

  it('creates an internal task without a counterparty', async () => {
    await renderJournal();

    await openNewTaskFormAsGlobalInternal();

    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Internal process' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      isInternal: true,
      clientId: null,
      legalEntityId: null,
      clientCaseId: null,
      objectName: 'Внутренняя задача',
      title: 'Internal process',
    }));
  });

  it.each(['legacy', 'modern'] as const)('checks changed deadlines against the saved version in the %s card', async taskCardWindowMode => {
    const task = createTask({ updatedAt: '2026-05-01T12:00:00.1234560Z' });
    await renderJournal([task], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = screen.getByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.change(within(card).getByTestId('task-due-at-input'), { target: { value: '2030-05-10T13:45' } });
    apiMock.updateTaskJournalItem.mockResolvedValueOnce({ ...task, calendarConflict: true });
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(task.id, expect.objectContaining({
      expectedDueAt: task.dueAt,
      calendarChange: { expectedUpdatedAt: task.updatedAt, calendarView: false, conflictPolicy: 'warn' },
    })));
    expect(toastMock.success).toHaveBeenCalledWith('Задача обновлена, но у исполнителя есть пересечение по времени.', 'Журнал задач');
  });

  it.each(['legacy', 'modern'] as const)('opens the weekly schedule, blocks overlaps and applies a free slot in the %s card', async (taskCardWindowMode) => {
    const busySlot = new Date();
    const daysUntilTuesday = (2 - busySlot.getDay() + 7) % 7 || 7;
    busySlot.setDate(busySlot.getDate() + daysUntilTuesday);
    busySlot.setHours(14, 0, 0, 0);

    const selectedSlot = new Date(busySlot);
    selectedSlot.setHours(14, 30, 0, 0);

    const otherDay = new Date(busySlot);
    otherDay.setDate(otherDay.getDate() + 1);

    await renderJournal([
      createTask({
        title: 'Busy slot',
        dueAt: busySlot.toISOString(),
        plannedDurationMinutes: 60,
        assigneeUserId: 7,
        assigneeName: 'Администратор',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
      createTask({
        id: 102,
        title: 'Other day task',
        dueAt: otherDay.toISOString(),
        assigneeUserId: 7,
        assigneeName: 'Администратор',
      }),
      createTask({
        id: 103,
        title: 'Other assignee same day task',
        dueAt: busySlot.toISOString(),
        assigneeUserId: 8,
        assigneeName: 'Другой исполнитель',
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Другой исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], { waitForTitle: null, settings: { taskCardWindowMode } });

    await openNewTaskFormAsGlobalInternal();

    fireEvent.change(screen.getByTestId('task-due-at-input'), {
      target: { value: toDatetimeLocalInputValue(selectedSlot) },
    });
    fireEvent.click(screen.getByTestId(taskCardWindowMode === 'modern' ? 'task-week-schedule-toggle' : 'task-day-schedule-toggle'));

    const dialog = screen.getByTestId('task-week-schedule-dialog');
    expect(await within(dialog).findByText('Busy slot')).toBeTruthy();
    expect(within(dialog).queryByText('Other assignee same day task')).toBeNull();
    expect(within(dialog).getByText('Other day task')).toBeTruthy();
    expect(within(dialog).getByText(/Найдено пересечений: 1/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);

    const selectedDateKey = dateKey(selectedSlot);
    fireEvent.click(within(dialog).getByTestId(`task-week-schedule-day-${selectedDateKey}`), { clientY: 64 });
    expect(within(dialog).getByText('Время свободно')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '− 15 мин' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить расписание' }));

    const dueInput = screen.getByTestId('task-due-at-input') as HTMLInputElement;
    expect(dueInput.value).toContain('T09:00');
  });

  it.each(['legacy', 'modern'] as const)('loads busy slots excluded by the journal filters in the %s card', async (taskCardWindowMode) => {
    const busySlot = new Date();
    busySlot.setHours(14, 0, 0, 0);
    await renderJournal([
      createTask({ title: 'Скрытая фильтром занятость', dueAt: busySlot.toISOString(), isUnderControl: false }),
    ], { underControlOnly: true, waitForTitle: null, settings: { taskCardWindowMode } });
    expect(screen.queryByText('Скрытая фильтром занятость')).toBeNull();
    await openNewTaskFormAsGlobalInternal();
    fireEvent.change(screen.getByTestId('task-due-at-input'), { target: { value: toDatetimeLocalInputValue(busySlot) } });
    expect(await screen.findByText('У исполнителя уже есть задача на это время.', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByText('Скрытая фильтром занятость')).toBeNull();
    expect(screen.getByRole('button', { name: 'Посмотреть неделю' })).toBeTruthy();
    fireEvent.click(screen.getByTestId(taskCardWindowMode === 'modern' ? 'task-week-schedule-toggle' : 'task-day-schedule-toggle'));
    const dialog = screen.getByTestId('task-week-schedule-dialog');
    expect(await within(dialog).findByText('Скрытая фильтром занятость')).toBeTruthy();
    expect(within(dialog).getByText('Найдено пересечений: 1')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);
    const scheduleRequest = apiMock.getTaskJournalItems.mock.calls.find(([params]) => params.assigneeUserId === 7 && params.from && params.to);
    expect(scheduleRequest?.[0]).toMatchObject({ status: 'active', assigneeUserId: 7, page: 1, pageSize: 200 });
    expect(scheduleRequest?.[0].underControl).toBeUndefined();
  });

  it.each(['legacy', 'modern'] as const)('detects a week-boundary overlap in the profile time zone in the %s card', async (taskCardWindowMode) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-09-28T08:00:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId' ? { key, value: 'Europe/Samara' } : null
    ));
    await renderJournal([
      createTask({ title: 'Занято в понедельник', dueAt: '2026-09-27T20:00:00.000Z' }),
    ], { waitForTitle: null, settings: { taskCardWindowMode } });
    await openNewTaskFormAsGlobalInternal();
    fireEvent.change(screen.getByTestId('task-due-at-input'), { target: { value: '2026-09-27T20:00' } });
    const durationSelect = screen.getByTestId(`task-${taskCardWindowMode}-card-window`).querySelector('option[value="480"]')?.closest('select');
    expect(durationSelect).not.toBeNull();
    fireEvent.change(durationSelect!, { target: { value: '480' } });
    fireEvent.click(screen.getByTestId(taskCardWindowMode === 'modern' ? 'task-week-schedule-toggle' : 'task-day-schedule-toggle'));
    const dialog = screen.getByTestId('task-week-schedule-dialog');
    expect(await within(dialog).findByText('Найдено пересечений: 1')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toContain('Занято в понедельник');
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);
    const scheduleRequests = apiMock.getTaskJournalItems.mock.calls.filter(([params]) => params.assigneeUserId === 7 && params.from && params.to);
    expect(scheduleRequests).toHaveLength(1);
    expect(scheduleRequests[0][0]).toMatchObject({
      from: '2026-09-20T12:00:00.000Z',
      to: '2026-09-28T03:59:59.999Z',
    });
  });

  describe('CAL-06 weekly keyboard', () => {
    const toggle = (mode: 'legacy' | 'modern') =>
      screen.getByTestId(mode === 'modern' ? 'task-week-schedule-toggle' : 'task-day-schedule-toggle');
    const schedule = () => screen.getByRole('dialog', { name: 'Расписание задачи на неделю' });
    const start = () => within(schedule()).getByLabelText('Дата и время в расписании');
    const apply = () => within(schedule()).getByRole('button', { name: 'Применить расписание' });
    const changeStart = (value: string) => fireEvent.change(start(), { target: { value } });
    const mockProfileZone = (zone: string) => apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId' ? { key, value: zone } : null
    ));

    it.each(['legacy', 'modern'] as const)('checks the typed week in the profile zone and applies only to the %s draft', async taskCardWindowMode => {
      const user = userEvent.setup();
      mockProfileZone('Europe/Samara');
      await renderJournal([createTask({ title: 'Занято в понедельник', dueAt: '2026-09-27T20:00:00Z' })],
        { waitForTitle: null, settings: { taskCardWindowMode } });
      await openNewTaskFormAsGlobalInternal();
      const due = screen.getByTestId('task-due-at-input');
      fireEvent.change(due, { target: { value: '2026-09-23T10:00' } });
      const duration = screen.getByTestId(`task-${taskCardWindowMode}-card-window`).querySelector('option[value="480"]')!.closest('select')!;
      fireEvent.change(duration, { target: { value: '60' } });
      toggle(taskCardWindowMode).focus();
      await user.keyboard('{Enter}');
      expect(document.activeElement).toBe(start());
      expect(start()).toHaveProperty('value', '2026-09-23T10:00');
      await within(schedule()).findByText('Время свободно');

      changeStart('2026-09-28T00:15');
      await within(schedule()).findByText('Найдено пересечений: 1');
      expect(schedule().querySelector('[aria-current="date"]')?.textContent).toContain('28');
      expect(apply()).toHaveProperty('disabled', true);
      expect(apiMock.getTaskJournalItems.mock.calls.some(([query]) =>
        query.assigneeUserId === 7 && query.from === '2026-09-27T12:00:00.000Z' && query.to === '2026-10-05T03:59:59.999Z')).toBe(true);
      changeStart('2026-09-28T01:00');
      expect(within(schedule()).getByText('Время свободно')).toBeTruthy();
      within(schedule()).getByRole('button', { name: '+ 15 мин' }).focus();
      await user.keyboard('{Enter}');
      expect(due).toHaveProperty('value', '2026-09-23T10:00');
      expect(duration).toHaveProperty('value', '60');
      apply().focus();
      await user.keyboard('{Enter}');
      expect(screen.queryByTestId('task-week-schedule-dialog')).toBeNull();
      expect(due).toHaveProperty('value', '2026-09-28T01:00');
      expect(duration).toHaveProperty('value', '75');
      expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it.each(['legacy', 'modern'] as const)('rejects empty and skipped local times and resets the %s draft on Escape', async taskCardWindowMode => {
      mockProfileZone('Europe/Moscow');
      await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode } });
      await openNewTaskFormAsGlobalInternal();
      const initial = '2010-03-28T10:00';
      const due = screen.getByTestId('task-due-at-input');
      fireEvent.change(due, { target: { value: initial } });
      const trigger = toggle(taskCardWindowMode);
      trigger.focus();
      fireEvent.click(trigger);
      await within(schedule()).findByText('Время свободно');
      changeStart('');
      expect(within(schedule()).getByText('Введите дату и время')).toBeTruthy();
      expect(apply()).toHaveProperty('disabled', true);
      changeStart('2010-03-28T02:30');
      expect(start().getAttribute('aria-invalid')).toBe('true');
      expect(within(schedule()).getByText('Такого времени нет в выбранном часовом поясе')).toBeTruthy();
      expect(within(schedule()).queryByText('Время свободно')).toBeNull();
      expect(apply()).toHaveProperty('disabled', true);
      fireEvent.click(within(schedule()).getByTestId('task-week-schedule-day-2010-03-28'), { clientY: 64 });
      expect(start()).toHaveProperty('value', '2010-03-28T09:00');
      expect(apply()).toHaveProperty('disabled', false);
      fireEvent.keyDown(start(), { key: 'Escape' });
      expect(document.activeElement).toBe(trigger);
      expect(due).toHaveProperty('value', initial);
      fireEvent.click(trigger);
      expect(start()).toHaveProperty('value', initial);
      expect(start().getAttribute('aria-invalid')).toBe('false');
    });

    it('requires a fresh check on return to the starting week and ignores a late response', async () => {
      await renderJournal([], { waitForTitle: null });
      await openNewTaskFormAsGlobalInternal();
      const initial = '2026-09-23T10:00';
      fireEvent.change(screen.getByTestId('task-due-at-input'), { target: { value: initial } });
      fireEvent.click(toggle('legacy'));
      await within(schedule()).findByText('Время свободно');
      let finish!: () => void;
      apiMock.getTaskJournalItems.mockClear().mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ items: [], total: 0 });
      })).mockRejectedValueOnce(new Error('Расписание недоступно'));
      changeStart('2026-09-30T10:00');
      expect(within(schedule()).getByText('Загрузка занятости…')).toBeTruthy();
      expect(apply()).toHaveProperty('disabled', true);
      changeStart(initial);
      expect(apiMock.getTaskJournalItems.mock.calls[0][1].signal.aborted).toBe(true);
      expect(apply()).toHaveProperty('disabled', true);
      await within(schedule()).findByText('Занятость не проверена');
      await act(async () => finish());
      expect(within(schedule()).queryByText('Время свободно')).toBeNull();
      expect(apply()).toHaveProperty('disabled', true);
      fireEvent.click(within(schedule()).getByRole('button', { name: 'Повторить загрузку' }));
      await within(schedule()).findByText('Время свободно');
      expect(apply()).toHaveProperty('disabled', false);
    });

    it.each(['legacy', 'modern'] as const)('keeps the %s schedule locked when a deadline request is required', async taskCardWindowMode => {
      await renderJournal([createTask({ assigneeUserId: 7, authorUserId: 7 })], {
        settings: { taskCardWindowMode, restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true },
      });
      await openFirstTaskForEdit();
      expect(toggle(taskCardWindowMode)).toHaveProperty('disabled', true);
      fireEvent.click(toggle(taskCardWindowMode));
      expect(screen.queryByTestId('task-week-schedule-dialog')).toBeNull();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });
  });

  it.each(['legacy', 'modern'] as const)('shows a 15-minute schedule adjustment in the %s card duration field', async (taskCardWindowMode) => {
    await renderJournal([createTask({ plannedDurationMinutes: 60 })], {
      settings: { taskCardWindowMode },
    });
    await openFirstTaskForEdit();
    const card = screen.getByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByTestId(taskCardWindowMode === 'modern'
      ? 'task-week-schedule-toggle'
      : 'task-day-schedule-toggle'));
    const dialog = screen.getByTestId('task-week-schedule-dialog');
    expect(await within(dialog).findByText('Время свободно')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '+ 15 мин' }));
    expect(within(dialog).getByText('1 ч 15 мин', { exact: false })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Применить расписание' }));
    const durationSelect = card.querySelector('option[value="75"]')?.closest('select');
    expect(durationSelect).not.toBeNull();
    expect(durationSelect?.value).toBe('75');
    expect(durationSelect?.selectedOptions[0]?.textContent).toBe('1 ч 15 мин');
  });

  it.each(['legacy', 'modern'] as const)('checks the latest time before a fast save and keeps the %s card on refusal', async (taskCardWindowMode) => {
    const busySlot = new Date();
    busySlot.setHours(14, 0, 0, 0);
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode } });
    await openNewTaskFormAsGlobalInternal();
    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Обсудить сроки' } });
    let resolve: (value: unknown) => void = () => undefined;
    const schedule = vi.fn(() => new Promise(done => { resolve = done; }));
    apiMock.getTaskJournalItems.mockImplementationOnce(schedule);
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.change(screen.getByTestId('task-due-at-input'), { target: { value: toDatetimeLocalInputValue(busySlot) } });
    const submit = () => fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);
    submit();
    await waitFor(() => expect(schedule).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
    resolve({ items: [createTask({ dueAt: busySlot.toISOString() })], total: 1 });
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: 'У исполнителя уже есть задача на это время.',
    })));
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Обсудить сроки')).toBeTruthy();
    dialogMock.confirm.mockResolvedValueOnce(true);
    apiMock.createTaskJournalItem.mockResolvedValueOnce(createTask({ calendarConflict: true }));
    submit();
    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem.mock.calls[0][0].calendarChange).toEqual({
      conflictPolicy: 'warn', calendarView: false, expectedUpdatedAt: null,
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
    expect(toastMock.info).not.toHaveBeenCalledWith(expect.stringContaining('пересечение по времени'), 'Журнал задач');
  });

  const serverConflict = () => Object.assign(new Error('Занято'), { status: 409, code: 'calendarConflict' });
  const openScheduledDraft = async (taskCardWindowMode: 'legacy' | 'modern') => {
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode, requireCompletionResult: true } });
    await openNewTaskFormAsGlobalInternal();
    const card = within(screen.getByTestId(`task-${taskCardWindowMode}-card-window`));
    fireEvent.change(card.getByTestId('task-title-input'), { target: { value: 'Проверка срока' } });
    return {
      card,
      submit: () => fireEvent.click(card.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!),
    };
  };

  it.each(['legacy', 'modern'] as const)('shows an HTTP 409 calendar conflict without re-posting the %s draft on refusal', async mode => {
    const { apiService } = await vi.importActual<typeof import('../../services/api')>('../../services/api');
    const { documentCopyTestSession } = await import('../../test/documentCopySession');
    const session = documentCopyTestSession();
    const send = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      code: 'calendarConflict', message: 'Исполнитель уже занят в это время. Обновите календарь и выберите другое время.',
    }, { status: 409 }));
    vi.stubGlobal('fetch', send);
    try {
      const { card, submit } = await openScheduledDraft(mode);
      apiMock.createTaskJournalItem.mockImplementationOnce(apiService.createTaskJournalItem.bind(apiService));
      dialogMock.confirm.mockResolvedValueOnce(false);
      submit();
      const message = 'У исполнителя уже есть задача на это время.';
      expect(await screen.findByText(message)).toBeTruthy();
      await waitFor(() => expect(card.getAllByRole('button', { name: 'Создать задачу' }).at(-1)).toHaveProperty('disabled', false));
      expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ description: message }));
      expect(send).toHaveBeenCalledTimes(1);
      const [url, options] = send.mock.calls[0];
      expect(String(url)).toMatch(/\/tasks$/);
      expect(options?.method).toBe('POST');
      expect(JSON.parse(String(options?.body)).calendarChange.conflictPolicy).toBe('block');
      expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1);
      expect(card.getByDisplayValue('Проверка срока')).toBeTruthy();
      expect(apiMock.createTaskJournalComment).not.toHaveBeenCalled();
      expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      session.restore();
    }
  });

  it.each(['legacy', 'modern'] as const)('asks once about a server-only conflict and sends materials once in the %s card', async mode => {
    const { card, submit } = await openScheduledDraft(mode);
    fireEvent.change(card.getByPlaceholderText(mode === 'modern' ? 'Напишите комментарий...' : 'Введите первый комментарий'), { target: { value: 'Уточнить время' } });
    apiMock.createTaskJournalItem.mockRejectedValueOnce(serverConflict()).mockResolvedValueOnce(createTask({ calendarConflict: true }));
    let accept!: (value: boolean) => void;
    dialogMock.confirm.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    submit();
    await waitFor(() => expect(accept).toBeDefined());
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      calendarChange: { conflictPolicy: 'block', calendarView: false, expectedUpdatedAt: null },
    }));
    expect(apiMock.createTaskJournalComment).not.toHaveBeenCalled();
    expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      description: 'У исполнителя уже есть задача на это время.', confirmLabel: 'Создать всё равно',
    }));
    accept(true);
    await waitFor(() => expect(apiMock.createTaskJournalComment).toHaveBeenCalledTimes(1));
    const [[first], [retry]] = apiMock.createTaskJournalItem.mock.calls;
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(2);
    expect(retry).toEqual({ ...first, calendarChange: { ...first.calendarChange, conflictPolicy: 'warn' } });
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(toastMock.info).not.toHaveBeenCalledWith(expect.stringContaining('пересечение по времени'), 'Журнал задач');
  });

  it.each(['legacy', 'modern'] as const)('keeps the %s draft when the user accepts a failed lookup but declines the server conflict', async mode => {
    const { card, submit } = await openScheduledDraft(mode);
    fireEvent.change(card.getByPlaceholderText(mode === 'modern' ? 'Напишите комментарий...' : 'Введите первый комментарий'), { target: { value: 'Оставить в черновике' } });
    const file = new File(['draft'], 'черновик.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId(`task-${mode}-card-window`).querySelector('input[type="file"][multiple]')!, {
      target: { files: [file] },
    });
    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Ошибка загрузки'));
    fireEvent.change(card.getByTestId('task-due-at-input'), { target: { value: '2030-05-10T13:45' } });
    apiMock.createTaskJournalItem.mockRejectedValueOnce(serverConflict());
    dialogMock.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    submit();
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(2));
    expect(dialogMock.confirm).toHaveBeenNthCalledWith(1, expect.objectContaining({ description: 'Не удалось проверить занятость.' }));
    expect(dialogMock.confirm).toHaveBeenNthCalledWith(2, expect.objectContaining({ description: 'У исполнителя уже есть задача на это время.' }));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      calendarChange: expect.objectContaining({ conflictPolicy: 'block' }),
    }));
    expect(apiMock.createTaskJournalComment).not.toHaveBeenCalled();
    expect(apiMock.uploadTaskJournalFile).not.toHaveBeenCalled();
    expect(card.getByDisplayValue('Оставить в черновике')).toBeTruthy();
    expect(card.getByTestId('task-pending-files').textContent).toContain(file.name);
  });

  it.each(['legacy', 'modern'] as const)('keeps the approval result on refusal and confirms a new attempt in the %s card', async mode => {
    const { card, submit } = await openScheduledDraft(mode);
    fireEvent.change(card.getByTestId('task-editor-status-select'), { target: { value: 'onApproval' } });
    submit();
    const prompt = within(await screen.findByRole('dialog', { name: 'Отправка на согласование' }));
    fireEvent.change(prompt.getByLabelText('Результат'), { target: { value: 'Срок проверен' } });
    const send = prompt.getByRole('button', { name: 'Отправить на согласование' });
    apiMock.createTaskJournalItem.mockRejectedValueOnce(serverConflict()).mockRejectedValueOnce(serverConflict());
    dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(send);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(send).toHaveProperty('disabled', false));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1);
    expect(prompt.getByDisplayValue('Срок проверен')).toBeTruthy();
    expect(prompt.queryByText(/Не удалось подтвердить сохранение/)).toBeNull();
    fireEvent.click(send);
    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(3));
    expect(apiMock.createTaskJournalItem.mock.calls.map(([draft]) => draft.calendarChange.conflictPolicy)).toEqual(['block', 'block', 'warn']);
    expect(apiMock.createTaskJournalItem.mock.calls[2][0]).toMatchObject({ status: 'onApproval', result: 'Срок проверен' });
    expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
  });

  it.each(['legacy', 'modern'] as const)('does not retry with obsolete data after editing the %s draft during confirmation', async mode => {
    const { card, submit } = await openScheduledDraft(mode);
    apiMock.createTaskJournalItem.mockRejectedValueOnce(serverConflict());
    let accept!: (value: boolean) => void;
    dialogMock.confirm.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    submit();
    await waitFor(() => expect(accept).toBeDefined());
    fireEvent.change(card.getByTestId('task-title-input'), { target: { value: 'Новая редакция' } });
    accept(true);
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('черновик изменился'), 'Журнал задач'));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1);
    expect(card.getByDisplayValue('Новая редакция')).toBeTruthy();
  });

  it('ignores a late server conflict when the draft was edited during the first POST', async () => {
    const { card, submit } = await openScheduledDraft('modern');
    let rejectPost!: (error: Error) => void;
    apiMock.createTaskJournalItem.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
    submit();
    await waitFor(() => expect(rejectPost).toBeDefined());
    fireEvent.change(card.getByPlaceholderText('Напишите комментарий...'), { target: { value: 'Дополнение' } });
    rejectPost(serverConflict());
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('черновик изменился'), 'Журнал задач'));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(card.getByDisplayValue('Дополнение')).toBeTruthy();
  });

  it('never retries a second failure after the conflict was accepted', async () => {
    const { card, submit } = await openScheduledDraft('legacy');
    apiMock.createTaskJournalItem.mockRejectedValueOnce(serverConflict()).mockRejectedValueOnce(serverConflict());
    dialogMock.confirm.mockResolvedValueOnce(true);
    submit();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(apiMock.createTaskJournalItem.mock.calls.map(([draft]) => draft.calendarChange.conflictPolicy)).toEqual(['block', 'warn']);
    expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
    expect(card.getByDisplayValue('Проверка срока')).toBeTruthy();
  });

  it.each([
    { reason: 'network', error: new Error('HTTP 409 calendarConflict'), block: false },
    { reason: 'other conflict', error: Object.assign(new Error('calendarConflict'), { status: 409, code: 'staleTask' }), block: false },
    { reason: 'forbidden', error: Object.assign(new Error('Доступ запрещён'), { status: 403, code: 'calendarConflict' }), block: false },
    { reason: 'block mode', error: serverConflict(), block: true },
  ])('does not offer a retry on $reason', async ({ error, block }) => {
    if (block) window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'list', calendarConflictPolicy: 'block',
    }));
    const { card, submit } = await openScheduledDraft('legacy');
    apiMock.createTaskJournalItem.mockRejectedValueOnce(error);
    submit();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(card.getByDisplayValue('Проверка срока')).toBeTruthy();
  });

  it.each([
    { taskCardWindowMode: 'legacy', edit: 'title' },
    { taskCardWindowMode: 'modern', edit: 'title' },
    { taskCardWindowMode: 'legacy', edit: 'comment' },
    { taskCardWindowMode: 'modern', edit: 'file' },
  ] as const)('keeps a $taskCardWindowMode creation draft when its $edit changes during the schedule check', async ({ taskCardWindowMode, edit }) => {
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode } });
    await openNewTaskFormAsGlobalInternal();
    const card = screen.getByTestId(`task-${taskCardWindowMode}-card-window`);
    const title = within(card).getByTestId('task-title-input');
    fireEvent.change(title, { target: { value: 'Первая версия' } });
    const slot = new Date();
    slot.setHours(14, 0, 0, 0);
    let finish!: () => void;
    apiMock.getTaskJournalItems.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ items: [], total: 0 });
    }));
    fireEvent.change(within(card).getByTestId('task-due-at-input'), { target: { value: toDatetimeLocalInputValue(slot) } });
    const submit = () => fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);
    submit();
    await waitFor(() => expect(finish).toBeDefined());
    if (edit === 'title') {
      fireEvent.change(title, { target: { value: 'Уточнённая версия' } });
    } else if (edit === 'comment') {
      fireEvent.change(within(card).getByPlaceholderText('Введите первый комментарий'), { target: { value: 'Важное дополнение' } });
    } else {
      fireEvent.change(card.querySelector('input[type="file"][multiple]')!, {
        target: { files: [new File(['draft'], 'черновик.txt', { type: 'text/plain' })] },
      });
    }
    finish();
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('черновик изменился'), 'Журнал задач'));
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
    expect(screen.getByTestId(`task-${taskCardWindowMode}-card-window`)).toBe(card);
    if (edit === 'file') {
      expect(within(card).getByTestId('task-pending-files').textContent).toContain('черновик.txt');
    } else if (edit === 'comment') {
      expect(within(card).getByDisplayValue('Важное дополнение')).toBeTruthy();
    } else {
      expect(title).toHaveProperty('value', 'Уточнённая версия');
      submit();
      await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        title: 'Уточнённая версия',
      })));
    }
  });

  it('keeps a blocked creation draft without offering an override, then checks the same time again', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'list', calendarConflictPolicy: 'block',
    }));
    await renderJournal([], { waitForTitle: null });
    await openNewTaskFormAsGlobalInternal();
    const due = new Date();
    due.setHours(14, 0, 0, 0);
    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Сверка сроков' } });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ dueAt: due.toISOString() })], total: 1 });
    fireEvent.change(screen.getByTestId('task-due-at-input'), { target: { value: toDatetimeLocalInputValue(due) } });
    const submit = () => fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);
    submit();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Выберите другое время'), 'Журнал задач'));
    expect(dialogMock.confirm).not.toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Создать всё равно' }));
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Сверка сроков')).toBeTruthy();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], total: 0 });
    submit();
    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      calendarChange: { conflictPolicy: 'block', calendarView: false, expectedUpdatedAt: null },
    })));
  });

  it('warns in the creation form, discards an obsolete result and can open the week on a lookup error', async () => {
    await renderJournal([], { waitForTitle: null });
    await openNewTaskFormAsGlobalInternal();
    const due = screen.getByTestId('task-due-at-input');
    const first = new Date();
    first.setHours(14, 0, 0, 0);
    const second = new Date(first.getTime() + 60 * 60_000);
    let finish: (value: unknown) => void = () => undefined;
    let request: AbortSignal | undefined;
    apiMock.getTaskJournalItems.mockImplementationOnce((_params, options) => {
      request = options.signal;
      return new Promise(resolve => { finish = resolve; });
    });
    fireEvent.change(due, { target: { value: toDatetimeLocalInputValue(first) } });
    await waitFor(() => expect(request).toBeDefined(), { timeout: 3000 });
    apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('Synthetic schedule error'));
    fireEvent.change(due, { target: { value: toDatetimeLocalInputValue(second) } });
    expect(request?.aborted).toBe(true);
    expect(await screen.findByText('Не удалось проверить занятость.', {}, { timeout: 3000 })).toBeTruthy();
    finish({ items: [createTask({ dueAt: first.toISOString() })], total: 1 });
    expect(screen.queryByText('У исполнителя уже есть задача на это время.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Посмотреть неделю' }));
    expect(await within(screen.getByTestId('task-week-schedule-dialog')).findByText('Время свободно')).toBeTruthy();
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it('does not claim a free slot while loading or after a schedule error, and allows retry', async () => {
    await renderJournal([], { waitForTitle: null });
    await openNewTaskFormAsGlobalInternal();
    let rejectSchedule: (reason: Error) => void = () => undefined;
    apiMock.getTaskJournalItems.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSchedule = reject; }));
    fireEvent.click(screen.getByTestId('task-day-schedule-toggle'));
    const dialog = screen.getByTestId('task-week-schedule-dialog');
    expect(within(dialog).getByText('Загрузка занятости…')).toBeTruthy();
    expect(within(dialog).queryByText('Время свободно')).toBeNull();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);
    rejectSchedule(new Error('Не удалось загрузить занятость исполнителей.'));
    expect(await within(dialog).findByText('Занятость не проверена')).toBeTruthy();
    expect(within(dialog).queryByText('Время свободно')).toBeNull();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Повторить загрузку' }));
    expect(await within(dialog).findByText('Время свободно')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Следующая неделя' }));
    expect(await within(dialog).findByText('Выберите время на этой неделе')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Применить расписание' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('stacks description and result fields vertically in the task form', async () => {
    await renderJournal();

    await openNewTaskFormAsGlobalInternal();

    const textFields = screen.getByTestId('task-text-fields');
    const description = screen.getByTestId('task-description-field');
    const result = screen.getByTestId('task-result-field');

    expect(textFields.contains(description)).toBe(true);
    expect(textFields.contains(result)).toBe(true);
    expect(textFields.className).toContain('grid');
    expect(textFields.className).not.toContain('lg:grid-cols-2');
    expect(description.className).toContain('resize-y');
    expect(result.className).toContain('resize-y');
  });

  it('saves selected client and case from the task form', async () => {
    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    await continueTaskWizardForClient();
    fireEvent.change(screen.getByPlaceholderText('Что нужно сделать'), { target: { value: 'Подготовить документы' } });
    const submitButtons = screen.getAllByRole('button', { name: 'Создать задачу' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 10,
      clientCaseId: 100,
      title: 'Подготовить документы',
    }));
  });

  it('sends contractor payment fields for an external assignee', async () => {
    await renderJournal([createTask()], {
      waitForTitle: null,
      assignees: [
        { id: 9, name: 'Привлеченный исполнитель', email: 'contractor@example.com', isExternalContractor: true },
      ],
    });
    await waitFor(() => expect(apiMock.getUserSetting).toHaveBeenCalledWith('profile.timeZoneId'));

    await openNewTaskFormAsGlobalInternal();

    fireEvent.change(screen.getByTestId('task-assignee-select'), { target: { value: '9' } });
    fireEvent.change(screen.getByPlaceholderText('Что нужно сделать'), { target: { value: 'Оплатить работу исполнителя' } });

    fireEvent.click(screen.getByTestId('task-contractor-payment-checkbox'));
    fireEvent.change(screen.getByTestId('task-contractor-payment-amount'), { target: { value: '7500' } });
    fireEvent.click(screen.getByTestId('task-contractor-payment-on-result'));
    fireEvent.change(screen.getByTestId('task-contractor-payment-result-delay-days'), { target: { value: '5' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      assigneeUserId: 9,
      contractorPaymentEnabled: true,
      contractorPaymentAmount: 7500,
      contractorPaymentDueDate: null,
      contractorPaymentOnResult: true,
      contractorPaymentResultDelayDays: 5,
    }));
  });

  it('saves contractor payment exact date using the profile time zone', async () => {
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Europe/Samara' }
        : null
    ));

    await renderJournal([createTask()], {
      waitForTitle: null,
      assignees: [
        { id: 9, name: 'Привлеченный исполнитель', email: 'contractor@example.com', isExternalContractor: true },
      ],
    });

    await openNewTaskFormAsGlobalInternal();

    fireEvent.change(screen.getByTestId('task-assignee-select'), { target: { value: '9' } });
    fireEvent.change(screen.getByPlaceholderText('Что нужно сделать'), { target: { value: 'Оплатить работу исполнителя' } });

    fireEvent.click(screen.getByTestId('task-contractor-payment-checkbox'));
    fireEvent.change(screen.getByTestId('task-contractor-payment-amount'), { target: { value: '7500' } });
    fireEvent.change(screen.getByTestId('task-contractor-payment-date'), { target: { value: '2026-05-26' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      assigneeUserId: 9,
      contractorPaymentEnabled: true,
      contractorPaymentAmount: 7500,
      contractorPaymentDueDate: fromTimeZoneDateTimeInput('2026-05-26T00:00', 'Europe/Samara'),
      contractorPaymentOnResult: false,
      contractorPaymentResultDelayDays: null,
    }));
  });

  it('uses user notification defaults when a new task is created', async () => {
    apiMock.getUserSetting.mockResolvedValue({
      key: 'tasks.notificationDefaults.v1',
      value: JSON.stringify({
        reminders: ['before1d', 'before15m', 'dailyOverdue'],
        channels: ['inApp', 'email', 'telegram'],
      }),
      updatedAt: todayAt(8),
    });

    await renderJournal();

    await openNewTaskFormAsGlobalInternal();

    fireEvent.change(screen.getByPlaceholderText('Что нужно сделать'), { target: { value: 'Созвониться с клиентом' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      reminders: ['before1d', 'before15m', 'dailyOverdue'],
      channels: ['inApp', 'email', 'telegram'],
    }));
  });

  it('shows only non-closed cases in the task case selector', async () => {
    casesState.cases = [
      { id: 100, clientId: 10, title: 'Открытое дело', status: 'Open', createdAt: todayAt(8) } as ClientCase,
      { id: 101, clientId: 10, title: 'Приостановленное дело', status: 'OnHold', createdAt: todayAt(8) } as ClientCase,
      { id: 102, clientId: 10, title: 'Закрытое дело', status: 'Closed', createdAt: todayAt(8) } as ClientCase,
      { id: 107, clientId: 10, title: 'Проигранное дело', status: 'Lost', createdAt: todayAt(8) } as ClientCase,
      { id: 103, clientId: 10, title: 'Закрытое импортом', status: 'Закрытое', createdAt: todayAt(8) } as ClientCase,
      { id: 104, clientId: 10, title: 'Завершенное дело', status: 'Завершено', createdAt: todayAt(8) } as ClientCase,
      { id: 105, clientId: 10, title: 'Архивное дело', status: 'Archived', createdAt: todayAt(8) } as ClientCase,
      { id: 106, clientId: 10, title: 'Числовой закрытый статус', status: '2', createdAt: todayAt(8) } as ClientCase,
    ];

    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Клиент' }));
    fireEvent.click(within(await screen.findByRole('listbox', { name: 'Клиент' })).getByRole('option', { name: /Иванов Иван Иванович/ }));

    const caseSelect = screen.getByLabelText('Дело');
    const options = Array.from(caseSelect.querySelectorAll('option')).map((option) => option.textContent);

    expect(options).toContain('Открытое дело');
    expect(options).toContain('Приостановленное дело');
    expect(options).not.toContain('Закрытое дело');
    expect(options).not.toContain('Проигранное дело');
    expect(options).not.toContain('Закрытое импортом');
    expect(options).not.toContain('Завершенное дело');
    expect(options).not.toContain('Архивное дело');
    expect(options).not.toContain('Числовой закрытый статус');
  });

  it('saves selected legal entity and legal entity case from the task form', async () => {
    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    apiMock.getTaskBillingContext.mockResolvedValueOnce({
      clientId: null,
      legalEntityId: 20,
      clientCaseId: 200,
      contracts: [{ id: 502, number: '16/26', title: 'Фиксированные усулги', billingMode: 'Actual', status: 'Concluded' }],
    });
    await continueTaskWizardForClient({ legalEntity: true });
    fireEvent.change(screen.getByPlaceholderText('Что нужно сделать'), { target: { value: 'Проверить документы юрлица' } });
    const submitButtons = screen.getAllByRole('button', { name: 'Создать задачу' });
    fireEvent.click(submitButtons[submitButtons.length - 1]);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      clientId: null,
      legalEntityId: 20,
      clientCaseId: 200,
      title: 'Проверить документы юрлица',
    }));
  });

  it('finds legal entities in counterparty lookup by INN and latin legal form', async () => {
    legalEntitiesState.legalEntities = [
      { id: 20, shortName: 'ООО Ромашка', inn: '5400000000', email: 'office@example.com' } as LegalEntitySummary,
      { id: 21, shortName: 'АО Василек', inn: '7700000000', email: 'vasilek@example.com' } as LegalEntitySummary,
    ];

    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Добавить задачу/i }));
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    const searchInput = screen.getByRole('combobox', { name: 'Клиент' });
    fireEvent.focus(searchInput);
    const listbox = await screen.findByRole('listbox', { name: 'Клиент' });

    fireEvent.change(searchInput, { target: { value: '5400000000' } });

    expect(await within(listbox).findByRole('option', { name: /ООО Ромашка/ })).toBeTruthy();
    expect(within(listbox).queryByRole('option', { name: /АО Василек/ })).toBeNull();

    fireEvent.change(searchInput, { target: { value: 'ooo' } });

    expect(await within(listbox).findByRole('option', { name: /ООО Ромашка/ })).toBeTruthy();
    expect(within(listbox).queryByRole('option', { name: /АО Василек/ })).toBeNull();
  });

  it.each(['legacy', 'modern'] as const)('shows and saves approval due date in the task editor (%s)', async (taskCardWindowMode) => {
    const approvalDueAt = todayAt(16, 30);
    const task = createTask({ approvalDueAt });
    await renderJournal([task], { settings: { taskCardWindowMode } });

    await openFirstTaskForEdit();

    const approvalDueAtInput = screen.getByTestId('task-approval-due-at-input') as HTMLInputElement;
    expect(approvalDueAtInput.value).toBe(toDatetimeLocalInputValue(new Date(approvalDueAt)));

    const nextApprovalDueAt = new Date();
    nextApprovalDueAt.setHours(18, 45, 0, 0);
    fireEvent.change(approvalDueAtInput, {
      target: { value: toDatetimeLocalInputValue(nextApprovalDueAt) },
    });
    if (taskCardWindowMode === 'modern') {
      const card = within(screen.getByTestId('task-modern-card-window'));
      for (const [name, mode] of [['Расширенный вид', 'expanded'], ['Компактный вид', 'compact']] as const) {
        fireEvent.click(card.getByRole('button', { name: 'Еще' }));
        fireEvent.click(card.getByRole('button', { name }));
        expect(card.getByTestId('task-modern-layout').getAttribute('data-layout-mode')).toBe(mode);
        expect(card.getByTestId('task-approval-due-at-input')).toHaveProperty('value', toDatetimeLocalInputValue(nextApprovalDueAt));
      }
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      dueAt: task.dueAt,
      approvalDueAt: nextApprovalDueAt.toISOString(),
    }));
  });

  it('clears the approval due date before approval through the modern card picker', async () => {
    const task = createTask({ status: 'new', approvalDueAt: todayAt(16, 30) });
    await renderJournal([task], { settings: { taskCardWindowMode: 'modern' } });
    await openFirstTaskForEdit();
    const group = within(screen.getByTestId('task-modern-approver-group'));
    fireEvent.click(group.getByRole('button', { name: 'Выбрать: Срок согласования' }));
    const picker = await screen.findByRole('dialog', { name: 'Выбор даты' });
    fireEvent.click(within(picker).getByRole('button', { name: 'Очистить' }));
    expect(group.getByTestId('task-approval-due-at-input')).toHaveProperty('value', '');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
      dueAt: task.dueAt, approvalDueAt: null,
    })));
  });

  it.each(['legacy', 'modern'] as const)('shows the approval due date without editing in the read-only %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    const approvalDueAt = todayAt(16, 30);
    await renderJournal([createTask({ approvalDueAt })], { settings: { taskCardWindowMode } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const input = await screen.findByTestId('task-approval-due-at-input');
    expect(input).toHaveProperty('value', toDatetimeLocalInputValue(new Date(approvalDueAt)));
    expect(input).toHaveProperty('disabled', true);
    if (taskCardWindowMode === 'modern') {
      const picker = screen.getByRole('button', { name: 'Выбрать: Срок согласования' });
      expect(picker.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(picker);
      expect(screen.queryByRole('dialog', { name: 'Выбор даты' })).toBeNull();
    }
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('adds an observer from the task actions menu', async () => {
    await renderJournal([createTask()], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Наблюдатель', email: 'observer@example.com' },
      ],
    });

    await openFirstTaskForEdit();

    fireEvent.click(screen.getByRole('button', { name: 'Действия с задачей' }));
    fireEvent.click(screen.getByRole('button', { name: 'Добавить подписчика-наблюдателя' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Наблюдатель' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      participants: expect.arrayContaining([
        expect.objectContaining({ role: 'observer', userId: 8, displayName: 'Наблюдатель' }),
      ]),
    }));
  });

  it.each(['legacy', 'modern'] as const)('reviews a department before saving its observers in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([createTask()], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Руководитель отдела', email: 'lead@example.com', departmentId: 4, roleName: 'Руководитель' },
        { id: 9, name: 'Другой отдел', email: 'other@example.com', departmentId: 5 },
      ],
      settings: { taskCardWindowMode },
    });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить наблюдателя' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Руководители' }));
    expect(await within(card).findByRole('button', { name: 'Руководитель отдела' })).toBeTruthy();
    expect(apiMock.previewTaskObservers).toHaveBeenCalledWith(expect.objectContaining({ leadersOnly: true }), expect.anything());

    fireEvent.click(within(card).getByRole('button', { name: 'Отделы' }));
    fireEvent.change(within(card).getByLabelText('Отдел наблюдателей'), { target: { value: '4' } });
    const listed = await within(card).findByRole('list', { name: 'Наблюдатели из отдела' });
    expect(within(listed).getByText('Руководитель отдела')).toBeTruthy();
    expect(within(listed).queryByText('Другой отдел')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить сотрудников отдела (1)' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      participants: expect.arrayContaining([expect.objectContaining({ userId: 8, role: 'observer', observerDepartmentId: 4 })]),
    })));
  });

  it('adds extra participants from dropdowns without duplicating the primary executor', async () => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Дополнительный исполнитель', email: 'helper@example.com' },
      ],
    });

    await openFirstTaskForEdit();

    const extraExecutorSelect = screen.getByLabelText('Добавить исполнителя');
    expect(within(extraExecutorSelect).queryByRole('option', { name: /Администратор/ })).toBeNull();

    fireEvent.change(extraExecutorSelect, { target: { value: '8' } });
    expect(screen.getByRole('button', { name: 'Удалить участника Дополнительный исполнитель' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(payload.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assignee', userId: 7, displayName: 'Администратор' }),
      expect.objectContaining({ role: 'assignee', userId: 8, displayName: 'Дополнительный исполнитель' }),
    ]));
    expect(payload.participants.filter((participant: { role: string; userId?: number | null }) => participant.role === 'assignee' && participant.userId === 7)).toHaveLength(1);
  });

  it.each(['legacy', 'modern'] as const)('adds and removes several executors directly in the %s executor field', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Второй исполнитель', email: 'second@example.com' },
        { id: 9, name: 'Третий исполнитель', email: 'third@example.com' },
      ],
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const addExecutor = within(card).getByLabelText('Добавить исполнителя');

    fireEvent.change(addExecutor, { target: { value: '8' } });
    fireEvent.change(addExecutor, { target: { value: '9' } });

    const selected = within(card).getByTestId('task-additional-assignees-list');
    expect(within(selected).getByText('Второй исполнитель')).toBeTruthy();
    expect(within(selected).getByText('Третий исполнитель')).toBeTruthy();
    expect(within(selected).getByText('second@example.com')).toBeTruthy();
    expect(within(selected).getByText('third@example.com')).toBeTruthy();

    if (taskCardWindowMode === 'modern') {
      expect(within(card).getByTestId('task-schedule-fields-row')).toBeTruthy();
      expect(within(card).getByTestId('task-classification-fields-row')).toBeTruthy();
    }

    fireEvent.click(within(selected).getByRole('button', { name: 'Удалить участника Второй исполнитель' }));
    expect(within(selected).queryByText('Второй исполнитель')).toBeNull();
    expect(within(selected).getByText('Третий исполнитель')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const executorIds = payload.participants
      .filter((participant: { role: string }) => participant.role === 'assignee')
      .map((participant: { userId?: number | null }) => participant.userId);

    expect(executorIds).toEqual(expect.arrayContaining([7, 9]));
    expect(executorIds).not.toContain(8);
  });

  it.each(['legacy', 'modern'] as const)('creates a task with several executors from the %s executor field', async (taskCardWindowMode) => {
    await renderJournal([], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Второй исполнитель', email: 'second@example.com' },
        { id: 9, name: 'Третий исполнитель', email: 'third@example.com' },
      ],
      settings: { taskCardWindowMode },
      waitForTitle: null,
    });

    await openNewTaskFormAsGlobalInternal();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.change(within(card).getByTestId('task-title-input'), { target: { value: 'Совместная задача' } });

    const addExecutor = within(card).getByLabelText('Добавить исполнителя');
    fireEvent.change(addExecutor, { target: { value: '8' } });
    fireEvent.change(addExecutor, { target: { value: '9' } });
    fireEvent.click(within(card).getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    const [payload] = apiMock.createTaskJournalItem.mock.calls[0];
    const executorIds = payload.participants
      .filter((participant: { role: string }) => participant.role === 'assignee')
      .map((participant: { userId?: number | null }) => participant.userId);

    expect(executorIds).toEqual(expect.arrayContaining([7, 8, 9]));
  });

  it.each(['legacy', 'modern'] as const)('keeps multiple approvers selected in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Первый согласующий', email: 'first-approver@example.com' },
        { id: 9, name: 'Второй согласующий', email: 'second-approver@example.com' },
      ],
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const addApproverLabel = taskCardWindowMode === 'modern' ? 'Добавить согласующего' : 'Добавить: Согласующие';

    fireEvent.change(within(card).getByLabelText(addApproverLabel), { target: { value: '8' } });
    fireEvent.change(within(card).getByLabelText(addApproverLabel), { target: { value: '9' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const approvers = payload.participants.filter((participant: { role: string }) => participant.role === 'approver');

    expect(approvers).toHaveLength(2);
    expect(approvers).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 8, displayName: 'Первый согласующий', role: 'approver' }),
      expect.objectContaining({ userId: 9, displayName: 'Второй согласующий', role: 'approver' }),
    ]));
  });

  it('shows selected approvers in the modern task card and removes them from the list', async () => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Первый согласующий', email: 'first-approver@example.com' },
        { id: 9, name: 'Второй согласующий', email: 'second-approver@example.com' },
      ],
      settings: { taskCardWindowMode: 'modern' },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId('task-modern-card-window');
    const addApproverSelect = within(card).getByLabelText('Добавить согласующего');

    fireEvent.change(addApproverSelect, { target: { value: '8' } });
    fireEvent.change(addApproverSelect, { target: { value: '9' } });

    const approverList = await within(card).findByTestId('task-modern-approver-list');
    expect(within(approverList).getByText('Первый согласующий')).toBeTruthy();
    expect(within(approverList).getByText('first-approver@example.com')).toBeTruthy();
    expect(within(approverList).getByText('Второй согласующий')).toBeTruthy();

    fireEvent.click(within(approverList).getByRole('button', { name: 'Удалить согласующего Первый согласующий' }));

    expect(within(approverList).queryByText('Первый согласующий')).toBeNull();
    expect(within(approverList).getByText('Второй согласующий')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const approvers = payload.participants.filter((participant: { role: string }) => participant.role === 'approver');

    expect(approvers).toEqual([
      expect.objectContaining({ userId: 9, displayName: 'Второй согласующий', role: 'approver' }),
    ]);
  });

  it.each(['legacy', 'modern'] as const)('keeps multiple observers selected in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 10, name: 'Первый наблюдатель', email: 'first-observer@example.com' },
        { id: 11, name: 'Второй наблюдатель', email: 'second-observer@example.com' },
      ],
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить наблюдателя' }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Первый наблюдатель' }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Второй наблюдатель' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const observers = payload.participants.filter((participant: { role: string }) => participant.role === 'observer');

    expect(observers).toHaveLength(2);
    expect(observers).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 10, displayName: 'Первый наблюдатель', role: 'observer' }),
      expect.objectContaining({ userId: 11, displayName: 'Второй наблюдатель', role: 'observer' }),
    ]));
  });

  it('shows selected observers in the modern task card and removes them from the list', async () => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 10, name: 'Первый наблюдатель', email: 'first-observer@example.com' },
        { id: 11, name: 'Второй наблюдатель', email: 'second-observer@example.com' },
      ],
      settings: { taskCardWindowMode: 'modern' },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId('task-modern-card-window');
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить наблюдателя' }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Первый наблюдатель' }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Второй наблюдатель' }));

    const observerList = await within(card).findByTestId('task-modern-observer-list');
    expect(within(observerList).getByText('Первый наблюдатель')).toBeTruthy();
    expect(within(observerList).getByText('first-observer@example.com')).toBeTruthy();
    expect(within(observerList).getByText('Второй наблюдатель')).toBeTruthy();

    fireEvent.click(within(observerList).getByRole('button', { name: 'Удалить наблюдателя Первый наблюдатель' }));

    expect(within(observerList).queryByText('Первый наблюдатель')).toBeNull();
    expect(within(observerList).getByText('Второй наблюдатель')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const observers = payload.participants.filter((participant: { role: string }) => participant.role === 'observer');

    expect(observers).toEqual([
      expect.objectContaining({ userId: 11, displayName: 'Второй наблюдатель', role: 'observer' }),
    ]);
  });

  it.each(['legacy', 'modern'] as const)('keeps existing participants visible and saved in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', email: 'admin@example.com', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Текущий согласующий', email: 'current-approver@example.com', approvalStatus: 'pending' },
          { userId: 10, role: 'observer', displayName: 'Текущий наблюдатель', email: 'current-observer@example.com', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Текущий согласующий', email: 'current-approver@example.com' },
        { id: 10, name: 'Текущий наблюдатель', email: 'current-observer@example.com' },
      ],
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    if (taskCardWindowMode === 'modern') {
      const approverGroup = await within(card).findByTestId('task-modern-approver-group');
      const observerGroup = await within(card).findByTestId('task-modern-observer-group');
      const approverList = within(approverGroup).getByTestId('task-modern-approver-list');
      const observerList = within(observerGroup).getByTestId('task-modern-observer-list');
      expect(within(approverList).getByText('Текущий согласующий')).toBeTruthy();
      expect(within(approverList).getByText('Ожидает решения')).toBeTruthy();
      expect(within(approverGroup).getByText('Принимают решение по задаче по очереди')).toBeTruthy();
      expect(within(approverList).queryByText('Текущий наблюдатель')).toBeNull();
      expect(within(observerList).getByText('Текущий наблюдатель')).toBeTruthy();
      expect(within(observerGroup).getByText('Следят за задачей, но не принимают решение')).toBeTruthy();
      expect(within(observerList).queryByText('Текущий согласующий')).toBeNull();
    } else {
      const approverGroup = await within(card).findByTestId('task-legacy-approver-group');
      const observerGroup = await within(card).findByTestId('task-legacy-observer-group');
      expect(within(approverGroup).getByRole('button', { name: 'Удалить согласующего Текущий согласующий' })).toBeTruthy();
      expect(within(approverGroup).getByText('Принимают решение по задаче по очереди.')).toBeTruthy();
      expect(within(approverGroup).queryByText('Текущий наблюдатель')).toBeNull();
      expect(within(observerGroup).getByRole('button', { name: 'Удалить наблюдателя Текущий наблюдатель' })).toBeTruthy();
      expect(within(observerGroup).getByText('Следят за задачей, но не принимают решение.')).toBeTruthy();
      expect(within(observerGroup).queryByText('Текущий согласующий')).toBeNull();
    }

    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];

    expect(payload.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 8, displayName: 'Текущий согласующий', role: 'approver' }),
      expect.objectContaining({ userId: 10, displayName: 'Текущий наблюдатель', role: 'observer' }),
    ]));
  });

  it.each(['legacy', 'modern'] as const)('returns an actively approved task to work after removing its last approver in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([
      createTask({
        status: 'onApproval',
        result: 'Документ отправлен на согласование.',
        approvalDueAt: todayAt(16, 30),
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Администратор', email: 'admin@example.com', approvalStatus: 'pending' },
          { userId: 8, role: 'approver', displayName: 'Ошибочный согласующий', email: 'removed-approver@example.com', approvalStatus: 'pending' },
        ],
      }),
    ], {
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com' },
        { id: 8, name: 'Ошибочный согласующий', email: 'removed-approver@example.com' },
      ],
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    fireEvent.click(within(card).getByRole('button', { name: 'Удалить согласующего Ошибочный согласующий' }));

    expect((within(card).getByTestId('task-editor-status-select') as HTMLSelectElement).value).toBe('inProgress');
    expect(within(card).queryByTitle('Задача находится на согласовании')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(payload.status).toBe('inProgress');
    expect(payload.approvalDueAt).toBeNull();
    expect(payload.participants.some((participant: { role: string }) => participant.role === 'approver')).toBe(false);
  });

  it.each(['legacy', 'modern'] as const)('covers participant create edit remove reopen and save in the %s task card', async (taskCardWindowMode) => {
    const assignees: TaskJournalAssignee[] = [
      { id: 7, name: 'Администратор', email: 'admin@example.com' },
      { id: 8, name: 'Первый согласующий', email: 'first-approver@example.com' },
      { id: 10, name: 'Первый наблюдатель', email: 'first-observer@example.com' },
    ];
    const addApproverLabel = taskCardWindowMode === 'modern' ? 'Добавить согласующего' : 'Добавить: Согласующие';
    const createdTaskTitle = `Проверка участников ${taskCardWindowMode}`;

    await renderJournal([], {
      assignees,
      settings: { taskCardWindowMode },
      waitForTitle: null,
    });

    await openNewTaskFormAsGlobalInternal();
    const createCard = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    fireEvent.change(within(createCard).getByTestId('task-title-input'), { target: { value: createdTaskTitle } });
    fireEvent.change(within(createCard).getByLabelText(addApproverLabel), { target: { value: '8' } });
    fireEvent.click(within(createCard).getByRole('button', { name: 'Добавить наблюдателя' }));
    fireEvent.click(await within(createCard).findByRole('button', { name: 'Первый наблюдатель' }));
    fireEvent.click(within(createCard).getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    const [createPayload] = apiMock.createTaskJournalItem.mock.calls[0];
    expect(createPayload.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 8, displayName: 'Первый согласующий', role: 'approver' }),
      expect.objectContaining({ userId: 10, displayName: 'Первый наблюдатель', role: 'observer' }),
    ]));

    const createdTask = createTask({
      id: 202,
      title: createdTaskTitle,
      isInternal: true,
      clientId: null,
      legalEntityId: null,
      clientCaseId: null,
      objectName: 'Внутренняя задача',
      participants: createPayload.participants,
    });

    cleanup();
    apiMock.createTaskJournalItem.mockClear();
    apiMock.updateTaskJournalItem.mockClear();

    await renderJournal([createdTask], {
      assignees,
      settings: { taskCardWindowMode },
      waitForTitle: createdTaskTitle,
    });
    await openFirstTaskForEdit();
    const editCard = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    if (taskCardWindowMode === 'modern') {
      expect(within(await within(editCard).findByTestId('task-modern-approver-list')).getByText('Первый согласующий')).toBeTruthy();
      expect(within(await within(editCard).findByTestId('task-modern-observer-list')).getByText('Первый наблюдатель')).toBeTruthy();
    } else {
      expect(within(editCard).getByRole('button', { name: 'Удалить согласующего Первый согласующий' })).toBeTruthy();
      expect(within(editCard).getByRole('button', { name: 'Удалить наблюдателя Первый наблюдатель' })).toBeTruthy();
    }
    fireEvent.click(within(editCard).getByRole('button', { name: 'Удалить согласующего Первый согласующий' }));
    expect(within(editCard).queryByRole('button', { name: 'Удалить согласующего Первый согласующий' })).toBeNull();
    expect(within(editCard).getByRole('button', { name: 'Удалить наблюдателя Первый наблюдатель' })).toBeTruthy();
    fireEvent.click(within(editCard).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, updatePayload] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(updatePayload.participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: 10, displayName: 'Первый наблюдатель', role: 'observer' }),
    ]));
    expect(updatePayload.participants.some((participant: { role: string; userId?: number | null }) => (
      participant.role === 'approver' && participant.userId === 8
    ))).toBe(false);

    cleanup();
    apiMock.updateTaskJournalItem.mockClear();

    await renderJournal([{ ...createdTask, participants: updatePayload.participants }], {
      assignees,
      settings: { taskCardWindowMode },
      waitForTitle: createdTaskTitle,
    });
    await openFirstTaskForEdit();
    const reopenedCard = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);

    expect(within(reopenedCard).queryByRole('button', { name: 'Удалить согласующего Первый согласующий' })).toBeNull();
    expect(within(reopenedCard).getByRole('button', { name: 'Удалить наблюдателя Первый наблюдатель' })).toBeTruthy();
  }, 30_000);

  it.each(['legacy', 'modern'] as const)('identifies the role when removing the same participant in the %s card', async (taskCardWindowMode) => {
    const participants = [
      { userId: 8, displayName: 'Один сотрудник', role: 'approver' as const },
      { userId: 8, displayName: 'Один сотрудник', role: 'observer' as const },
    ];
    await renderJournal([createTask({ participants })], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    fireEvent.click(within(card).getByRole('button', { name: 'Удалить согласующего Один сотрудник' }));
    expect(within(card).queryByRole('button', { name: 'Удалить согласующего Один сотрудник' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Удалить наблюдателя Один сотрудник' })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const payload = apiMock.updateTaskJournalItem.mock.calls[0][1];
    expect(payload.participants).toEqual(expect.arrayContaining([expect.objectContaining({ userId: 8, role: 'observer' })]));
    expect(payload.participants.some((participant: { userId?: number | null; role: string }) => participant.userId === 8 && participant.role === 'approver')).toBe(false);
  });

  describe.each(['legacy', 'modern'] as const)('TSK-09 namesakes in the %s task card', (taskCardWindowMode) => {
    const primary = { id: 7, name: 'Администратор', email: 'admin@example.com' };
    const first = { id: 18, name: 'Анна Иванова', email: 'first@example.com' };
    const second = { id: 19, name: 'Анна Иванова', email: 'second@example.com' };
    const options = { assignees: [primary, first, second], settings: { taskCardWindowMode } };

    it.each(['assignee', 'approver', 'observer'] as const)('removes only the selected %s and keeps their other role', async (role) => {
      const otherRole = role === 'observer' ? 'approver' : 'observer';
      await renderJournal([createTask({
        ...(role === 'approver' && {
          status: 'onApproval',
          result: 'Документ отправлен на согласование.',
          approvalDueAt: todayAt(16, 30),
        }),
        participants: [
          { id: 101, userId: first.id, role, displayName: first.name, email: first.email, sortOrder: 0 },
          { id: 102, userId: second.id, role, displayName: second.name, email: second.email, sortOrder: 1 },
          { id: 103, userId: first.id, role: otherRole, displayName: first.name, email: first.email },
        ],
      })], options);
      await openFirstTaskForEdit();
      const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
      const groupId = role === 'assignee' ? 'task-additional-assignees-list' : `task-${taskCardWindowMode}-${role}-group`;
      const group = within(card).getByTestId(groupId);
      const removeButtons = within(group).getAllByRole('button', { name: /^Удалить (участника|исполнителя|согласующего|наблюдателя) Анна Иванова/ });
      expect(removeButtons).toHaveLength(2);
      expect.soft(removeButtons[0].getAttribute('aria-label')).toContain(`(${first.email})`);
      expect.soft(removeButtons[1].getAttribute('aria-label')).toContain(`(${second.email})`);
      fireEvent.click(removeButtons[0]);

      const remainingGroup = within(card).queryByTestId(groupId);
      expect.soft(remainingGroup && within(remainingGroup).queryByText(second.email)).toBeTruthy();
      expect.soft(remainingGroup && within(remainingGroup).queryByText(first.email)).toBeNull();
      fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
      const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
      expect(payload.participants).toEqual(expect.arrayContaining([
        expect.objectContaining({ userId: second.id, role }),
        expect.objectContaining({ userId: first.id, role: otherRole }),
      ]));
      expect(payload.participants).not.toContainEqual(expect.objectContaining({ userId: first.id, role }));
      if (role === 'approver') {
        expect(payload.status).toBe('onApproval');
        expect(payload.approvalDueAt).toBeTruthy();
      }
    });

    it('keeps the additional assignee when replacing a primary assignee with the same name', async () => {
      await renderJournal([createTask({
        assigneeUserId: first.id,
        assigneeName: first.name,
        participants: [
          { userId: first.id, role: 'assignee', displayName: first.name, email: first.email },
          { userId: second.id, role: 'assignee', displayName: second.name, email: second.email },
        ],
      })], options);
      await openFirstTaskForEdit();
      const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
      expect(within(card).getByTestId('task-additional-assignees-list').textContent).toContain(second.email);
      fireEvent.change(within(card).getByTestId('task-assignee-select'), { target: { value: String(primary.id) } });

      expect.soft(within(card).queryByTestId('task-additional-assignees-list')?.textContent ?? '').toContain(second.email);
      fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
      const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
      expect(payload.assigneeUserId).toBe(primary.id);
      expect(payload.participants).toContainEqual(expect.objectContaining({ userId: second.id, role: 'assignee' }));
      expect(payload.participants).not.toContainEqual(expect.objectContaining({ userId: first.id, role: 'assignee' }));
    });
  });

  it('sends a change comment with task edits', async () => {
    await renderJournal();

    await openFirstTaskForEdit();

    fireEvent.change(screen.getByPlaceholderText('Что изменили по задаче'), { target: { value: 'Поменяли уведомления и срок.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      changeComment: 'Поменяли уведомления и срок.',
    }));
  });

  it('duplicates a task from the task actions menu', async () => {
    apiMock.createTaskJournalItem.mockResolvedValue(createTask({ id: 202, title: 'Тестовая задача (копия)' }));
    await renderJournal([createTask({
      contractorPaymentEnabled: true, contractorPaymentAmount: 700, contractorPaymentDueDate: '2026-06-10',
    })]);

    await openFirstTaskForEdit();

    fireEvent.click(screen.getByRole('button', { name: 'Действия с задачей' }));
    expect(screen.getByTestId('task-duplicate-icon')).toBeTruthy();
    expect(screen.getByText('Создать новую задачу с основными данными')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Дублировать задачу' }));

    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    fireEvent.click(screen.getByRole('button', { name: 'Проверить договор' }));
    await screen.findByRole('heading', { name: 'Определите учёт задачи' });
    fireEvent.click(screen.getByRole('button', { name: /Платная задача/ }));
    await screen.findByRole('heading', { name: 'Новая задача' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);

    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Тестовая задача (копия)',
      status: 'new',
      result: '',
      contractorPaymentEnabled: false,
      contractorPaymentAmount: null,
      contractorPaymentDueDate: null,
      recurrenceEnabled: false,
    }));
  });

  it.each(['legacy', 'modern'] as const)('configures and saves monthly recurrence in the %s task card', async (taskCardWindowMode) => {
    await renderJournal([createTask({ recurrenceTimeZoneId: 'Europe/Moscow' })], {
      settings: { taskCardWindowMode },
    });

    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') {
      fireEvent.click(within(card).getByRole('button', { name: 'Повторение задачи' }));
    }

    const editor = await within(card).findByTestId('task-recurrence-editor');
    fireEvent.click(within(editor).getByRole('checkbox', { name: 'Повторять задачу' }));
    fireEvent.change(within(editor).getByRole('spinbutton', { name: 'Число месяца повторения' }), { target: { value: '21' } });
    fireEvent.change(within(editor).getByLabelText('Время повторения'), { target: { value: '09:30' } });
    expect(within(editor).getByText(/Новая копия появится только после завершения текущей задачи/)).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      recurrenceEnabled: true,
      recurrenceFrequency: 'monthly',
      recurrenceInterval: 1,
      recurrenceDayOfMonth: 21,
      recurrenceTimeMinutes: 570,
      recurrenceSkipWeekends: true,
      recurrenceTimeZoneId: 'Europe/Moscow',
    }));
  });

  it('cancels a task from the legacy actions menu without deleting it', async () => {
    dialogMock.prompt.mockResolvedValueOnce('  Задачу поставили по ошибке  ');
    await renderJournal([createTask({ status: 'new' })]);

    await openFirstTaskForEdit();

    fireEvent.click(screen.getByRole('button', { name: 'Действия с задачей' }));
    expect(screen.getByTestId('task-cancel-icon')).toBeTruthy();
    expect(screen.getByText('Оставить в журнале со статусом «Отменена»')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отменить задачу' }));

    expect(dialogMock.prompt).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Причина отмены',
      confirmLabel: 'Отменить задачу',
    }));
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'cancelled',
      cancellationReason: 'Задачу поставили по ошибке',
    })));
    expect(apiMock.deleteTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('duplicates a task from the %s card without opening the menu', async (taskCardWindowMode) => {
    await renderJournal([createTask({ status: 'new' })], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const button = within(card).getByRole('button', { name: 'Быстро дублировать задачу' });
    expect(button.getAttribute('title')).toContain('Создать отдельную копию');
    fireEvent.click(button);
    await screen.findByRole('heading', { name: 'Выберите клиента и дело' });
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('requires a reason to cancel from the %s card without opening its menu', async (taskCardWindowMode) => {
    dialogMock.prompt.mockResolvedValueOnce('  ').mockResolvedValueOnce('Отмена по просьбе клиента');
    await renderJournal([createTask({ status: 'new' })], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    const button = within(card).getByRole('button', { name: 'Быстро отменить задачу' });
    expect(button.getAttribute('title')).toContain('статусом «Отменена»');
    fireEvent.click(button);
    expect(dialogMock.prompt).toHaveBeenCalledWith(expect.objectContaining({ title: 'Причина отмены' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Укажите причину отмены задачи'), 'Журнал задач'));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'cancelled', cancellationReason: 'Отмена по просьбе клиента',
    })));
    expect(apiMock.deleteTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', false], ['legacy', true], ['modern', false], ['modern', true],
  ] as const)('cancels from the %s card in view mode (routed: %s) without saving task fields', async (taskCardWindowMode, withRoute) => {
    const task = createTask({ status: 'inProgress', authorUserId: 7 });
    const tasks = [task];
    authState.isAdmin = false;
    dialogMock.prompt.mockResolvedValueOnce(null).mockResolvedValueOnce('  Задача больше не нужна  ');
    apiMock.updateTaskJournalStatus.mockImplementationOnce(async () => {
      tasks[0] = { ...task, status: 'cancelled' };
      return tasks[0];
    });
    await renderJournal(tasks, { settings: { taskCardWindowMode }, withRoute });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();
    if (withRoute) expect(card.getByRole('button', { name: 'К журналу задач' })).toBeTruthy();
    const button = card.getByRole('button', { name: 'Быстро отменить задачу' });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    expect(dialogMock.prompt).toHaveBeenCalledTimes(1);
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(apiMock.updateTaskJournalStatus).toHaveBeenCalledExactlyOnceWith(
      task.id, 'cancelled', undefined, undefined, undefined, 'Задача больше не нужна',
    ));
    await waitFor(() => expect(card.queryByRole('button', { name: 'Быстро отменить задачу' })).toBeNull());
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    expect(apiMock.deleteTaskJournalItem).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 'done'], ['legacy', 'cancelled'], ['modern', 'done'], ['modern', 'cancelled'],
  ] as const)('hides cancellation in the %s card for archived status %s', async (taskCardWindowMode, status) => {
    const task = createTask({ status });
    apiMock.getTaskJournalItem.mockResolvedValue(task);
    await renderJournal([task], { settings: { taskCardWindowMode }, withRoute: true, waitForTitle: null, nextRouteTaskId: task.id });
    fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(card.getByRole('heading', { name: 'Просмотр задачи' })).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Быстро отменить задачу' })).toBeNull();
    expect(apiMock.updateTaskJournalStatus).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'modern'] as const)('hides unavailable quick actions in the %s card', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanCreate = false;
    await renderJournal([createTask({ status: 'new', authorUserId: 7 })], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: 'Быстро дублировать задачу' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Быстро отменить задачу' })).toBeTruthy();
  });

  it.each(['legacy', 'modern'] as const)('hides quick actions in read-only %s cards', async (taskCardWindowMode) => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    await renderJournal([createTask({ status: 'new' })], { settings: { taskCardWindowMode } });
    fireEvent.click(screen.getAllByTitle('Просмотр')[0]);
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    expect(within(card).queryByRole('button', { name: 'Быстро дублировать задачу' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Быстро отменить задачу' })).toBeNull();
  });

  it('keeps duplicate and cancel actions in the compact modern card menu', async () => {
    await renderJournal([createTask({ status: 'new' })], {
      settings: { taskCardWindowMode: 'modern' },
    });

    await openFirstTaskForEdit();

    const card = await screen.findByTestId('task-modern-card-window');
    expect(within(card).queryByRole('button', { name: 'Дублировать задачу' })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Еще' }));

    const duplicateButton = screen.getByRole('button', { name: 'Дублировать задачу' });
    const cancelButton = screen.getByRole('button', { name: 'Отменить задачу' });
    expect(duplicateButton.getAttribute('title')).toContain('Создать отдельную копию');
    expect(cancelButton.getAttribute('title')).toContain('статусом «Отменена»');
    expect(within(duplicateButton).getByTestId('task-duplicate-icon')).toBeTruthy();
    expect(within(cancelButton).getByTestId('task-cancel-icon')).toBeTruthy();
    expect(within(duplicateButton).getByText('Создать новую задачу с основными данными')).toBeTruthy();
    expect(within(cancelButton).getByText('Оставить в журнале со статусом «Отменена»')).toBeTruthy();

    fireEvent.click(cancelButton);
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      status: 'cancelled',
    })));
  });
});
