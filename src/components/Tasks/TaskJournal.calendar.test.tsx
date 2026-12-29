import { setupTaskJournalTests, apiMock, dialogMock, toastMock, authState, permissionsState, todayAt, dateKey, dateAt, getSameWeekDateOutsideTodayForTest, createDataTransfer, createTask, renderJournal, taskScheduleFailure } from './TaskJournal.test-support';
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fromTimeZoneDateTimeInput, getZonedParts, toTimeZoneDateKey } from '../../utils/timeZoneDate';
import { loadAllTaskJournalItems } from './loadAllTaskJournalItems';
import { TASK_JOURNAL_EVENT } from '../../utils/taskJournalStore';
import { TASK_JOURNAL_REALTIME_EVENT } from '../../services/realtimeNotifications';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';

describe('TaskJournal', () => {
  setupTaskJournalTests();

  it('rejects a calendar load when an empty page arrives before the reported total', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask()], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], page: 2, pageSize: 200, total: 2 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('неполную выборку');
  });

  it('rejects a changing total and stops paging an aborted calendar request', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask()], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], page: 2, pageSize: 200, total: 1 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    apiMock.getTaskJournalItems.mockReset();
    const controller = new AbortController();
    apiMock.getTaskJournalItems.mockImplementationOnce(async () => {
      controller.abort();
      return { items: [createTask()], page: 1, pageSize: 200, total: 2 };
    });
    await expect(loadAllTaskJournalItems(undefined, false, true, 'dueAt', 'asc', false, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('rejects repeated task IDs across calendar pages instead of counting them twice', async () => {
    const first = createTask({ id: 101 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [first], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [first], page: 2, pageSize: 200, total: 2 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('повторилась');
  });

  it('rejects a growing total and duplicate IDs on a single calendar page', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 101 })], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 102 })], page: 2, pageSize: 200, total: 3 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    apiMock.getTaskJournalItems.mockReset();
    const task = createTask({ id: 101 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [task, task], page: 1, pageSize: 200, total: 2 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('повторилась');
  });

  it.each([
    { total: -1, page: 1 }, { total: 1.5, page: 1 }, { total: Number.NaN, page: 1 },
    { total: 0, page: 1 }, { total: 1, page: 2 },
  ])('CAL-02 rejects a malformed or inconsistent page before updating the offline snapshot %o', async values => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 32 })], pageSize: 200, ...values });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('CAL-02 refuses an excess final page and invalid task identifiers', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 31 })], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 32 }), createTask({ id: 33 })], page: 2, pageSize: 200, total: 2 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [{ ...createTask(), id: 0 }], page: 1, pageSize: 200, total: 1 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('идентификатор');
  });

  it('CAL-02 discards an aborted response even when the final page is complete', async () => {
    const controller = new AbortController();
    apiMock.getTaskJournalItems.mockImplementationOnce(async () => {
      controller.abort();
      return { items: [createTask()], page: 1, pageSize: 200, total: 1 };
    });
    await expect(loadAllTaskJournalItems(undefined, false, true, 'dueAt', 'asc', false, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('loads distinct tasks across all calendar pages in order', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 101 })], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 102 })], page: 2, pageSize: 200, total: 2 });
    const result = await loadAllTaskJournalItems();
    expect(result.map((task) => task.id)).toEqual([101, 102]);
  });

  it('warns when a calendar refresh returns an incomplete page and clears the warning on retry', async () => {
    await renderJournal([createTask({ id: 101, title: 'Прежняя задача' })], { initialView: 'calendar', waitForTitle: null });
    await screen.findByTestId('task-calendar-task-101');
    apiMock.getTaskJournalItems.mockReset();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 102, title: 'Частичная задача' })], page: 1, pageSize: 200, total: 2 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], page: 2, pageSize: 200, total: 2 });
    fireEvent.click(screen.getByRole('button', { name: /Нагрузка/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('могут быть неполными или устаревшими');
    expect(screen.queryByTestId('task-timeline-task-102')).toBeNull();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 103, title: 'Полная задача' })], page: 1, pageSize: 200, total: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByTestId('task-timeline-task-103')).toBeTruthy();
  });


  it('renders task calendar as a journal subgroup', async () => {
    await renderJournal();

    fireEvent.click(screen.getByRole('button', { name: /Календарь/i }));

    expect(screen.getByText('Календарь задач')).toBeTruthy();
    const calendarTask = await screen.findByTestId('task-calendar-task-101');
    expect(screen.getAllByText('Тестовая задача').length).toBeGreaterThan(0);
    expect(screen.getByTestId('task-calendar-mobile-strip')).toBeTruthy();
    expect(screen.getByTestId('task-calendar-layout').className).toContain('grid-cols-[minmax(0,1fr)]');
    expect(screen.getByTestId('task-calendar-layout').className).toContain('min-w-0');
    expect(screen.getByTestId('task-calendar-grid-scroll').className).toContain('max-w-full');
    expect(screen.getByTestId('task-calendar-grid-scroll').className).toContain('overflow-x-auto');
    expect(calendarTask.getAttribute('title')).toContain('Статус: Новая');
    expect(calendarTask.getAttribute('title')).toContain('Исполнитель: Администратор');
    expect(calendarTask.getAttribute('title')).toContain('Поручил: Постановщик');
    expect(screen.getByTestId('task-calendar-tooltip-101').textContent).toContain('Дело: БАНКРОТСТВО');
    expect(screen.getByTestId('task-calendar-tooltip-101').textContent).toContain('Поручил: Постановщик');
  });

  it('keeps the chosen employee across all seven dates of a week crossing New Year and back to the list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 29, 12));
      const first = createTask({ id: 101, assigneeUserId: 7, title: 'Задача сотрудника А', participants: [] });
      const second = createTask({ id: 102, assigneeUserId: 8, assigneeName: 'Сотрудник Б', title: 'Задача сотрудника Б', participants: [] });
      await renderJournal([first, second], { assignees: [
        { id: 7, name: 'Администратор', email: 'test7@example.test' },
        { id: 8, name: 'Сотрудник Б', email: 'test8@example.test' },
      ], waitForTitle: second.title });
      const employee = () => screen.getByLabelText('Исполнитель') as HTMLSelectElement;
      fireEvent.change(employee(), { target: { value: '8' } });
      await waitFor(() => expect(screen.queryByText(first.title)).toBeNull());
      expect(screen.getAllByText(second.title).length).toBeGreaterThan(0);
      fireEvent.click(screen.getByTestId('task-view-calendar'));
      fireEvent.click(await screen.findByRole('button', { name: 'Неделя' }));
      expect(await screen.findByTestId('task-calendar-task-102')).toBeTruthy();
      expect(screen.queryByTestId('task-calendar-task-101')).toBeNull();
      const days = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
      expect(screen.getAllByTestId(/^task-calendar-day-\d{4}-/).map(day => day.dataset.testid))
        .toEqual(days.map(day => `task-calendar-day-${day}`));
      const strip = within(screen.getByTestId('task-calendar-mobile-strip'));
      expect(strip.getAllByRole('button', { name: /^Выбрать / }).map(button => button.getAttribute('aria-label')))
        .toEqual(days.map(day => 'Выбрать ' + new Date(day + 'T12:00:00').toLocaleDateString('ru-RU', {
          day: '2-digit', month: 'long', year: 'numeric',
        })));
      fireEvent.click(screen.getByTestId('task-view-list'));
      await screen.findByTestId('task-table');
      expect(employee().value).toBe('8');
      expect(screen.queryByText(first.title)).toBeNull();
      expect(screen.getAllByText(second.title).length).toBeGreaterThan(0);
      expect(screen.queryByTestId('task-calendar-mobile-strip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('can open directly in calendar mode from the journal submenu', async () => {
    await renderJournal([createTask()], { initialView: 'calendar' });

    expect(screen.getByText('Календарь задач')).toBeTruthy();
    expect(screen.getByText('Загрузка за день')).toBeTruthy();
  });

  it('opens quick create form from a calendar date', async () => {
    await renderJournal([createTask()], { initialView: 'calendar' });

    fireEvent.click(screen.getAllByTitle('Создать задачу на дату')[0]);

    expect(await screen.findByRole('heading', { name: 'Выберите клиента и дело' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Создать общую внутреннюю задачу без клиента' }));
    expect(await screen.findByRole('heading', { name: 'Новая задача' })).toBeTruthy();
    const dueInput = document.querySelector('input[type="datetime-local"]') as HTMLInputElement | null;
    expect(dueInput?.value).toMatch(/T09:00$/);
  });

  it.each([false, true])('moves a task to another calendar day by drag and drop, using other-author exception: %s', async (restricted) => {
    const task = createTask({ authorUserId: 8, assigneeUserId: 7 });
    await renderJournal([task], {
      initialView: 'calendar',
      settings: { restrictExecutorDeadlineChanges: restricted, canDirectlyMoveOtherAuthorDeadline: restricted },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Неделя' }));
    const currentKey = dateKey(new Date());
    const targetDay = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="task-calendar-day-"]'))
      .find((element) => element.dataset.testid !== `task-calendar-day-${currentKey}`);
    expect(targetDay).toBeTruthy();
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(screen.getByTestId('task-calendar-task-101'), { dataTransfer });
    fireEvent.dragOver(targetDay!, { dataTransfer });
    fireEvent.drop(targetDay!, { dataTransfer });

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      clientId: 10,
      expectedDueAt: task.dueAt,
      title: 'Тестовая задача',
      dueAt: expect.any(String),
    }));
    expect(apiMock.updateTaskJournalItem.mock.calls[0][1].dueAt).not.toEqual(createTask().dueAt);
  });

  it.each([
    { applies: true, assigneeUserId: 7, authorUserId: 7, draggable: false },
    { applies: false, assigneeUserId: 7, authorUserId: 7, draggable: true },
    { applies: true, assigneeUserId: 8, authorUserId: 7, draggable: true },
  ])('uses the current executor restriction for calendar drag %#', async ({ applies, assigneeUserId, authorUserId, draggable }) => {
    const task = createTask({ assigneeUserId, authorUserId, participants: [] });
    await renderJournal([task], {
      initialView: 'calendar',
      settings: { restrictExecutorDeadlineChanges: true, restrictExecutorEditing: false, executorDeadlineRestrictionApplies: applies },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Неделя' }));
    const card = screen.getByTestId('task-calendar-task-101');
    expect(card.draggable).toBe(draggable);
    const nextDay = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="task-calendar-day-"]'))
      .find(element => element.dataset.testid !== `task-calendar-day-${dateKey(new Date(task.dueAt))}`);
    const dataTransfer = createDataTransfer();
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragOver(nextDay!, { dataTransfer });
    fireEvent.drop(nextDay!, { dataTransfer });
    if (!draggable) {
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101,
      expect.objectContaining({ expectedDueAt: task.dueAt })));
  });

  it('blocks drag immediately and keeps the deadline request available to the assigned administrator', async () => {
    const task = createTask({ assigneeUserId: 7, authorUserId: 7 });
    await renderJournal([task], {
      initialView: 'calendar',
      settings: { restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Неделя' }));
    const targetDay = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="task-calendar-day-"]'))
      .find((element) => element.dataset.testid !== `task-calendar-day-${dateKey(new Date(task.dueAt))}`);
    expect(targetDay).toBeTruthy();
    const dataTransfer = createDataTransfer();

    const card = screen.getByTestId('task-calendar-task-101');
    expect(card.getAttribute('draggable')).toBe('false');
    expect(card.getAttribute('title')).toContain('Откройте карточку задачи и нажмите «Запросить перенос срока».');
    fireEvent.dragStart(card, { dataTransfer });
    expect(dataTransfer.getData('application/x-task-id')).toBe('');
    fireEvent.dragOver(targetDay!, { dataTransfer });
    fireEvent.drop(targetDay!, { dataTransfer });

    expect(screen.queryByRole('button', { name: /^Запросить перенос срока$/u })).toBeNull();
    fireEvent.click(card);
    fireEvent.click(await screen.findByRole('button', { name: /^Запросить перенос срока$/u }));
    expect(await screen.findByRole('dialog', { name: 'Запрос переноса срока' })).toBeTruthy();
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('shows the effective policy and blocks drag in the workload timeline with transfer requests disabled', async () => {
    authState.isAdmin = false;
    const task = createTask({ assigneeUserId: 7, authorUserId: 8 });
    await renderJournal([task], {
      initialView: 'timeline',
      settings: { restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true, allowExecutorDeadlineChangeRequests: false },
    });

    const card = await screen.findByTestId('task-timeline-task-101');
    expect(card.getAttribute('draggable')).toBe('false');
    expect(card.getAttribute('title')).toContain('Запросы переноса отключены.');
    const dataTransfer = createDataTransfer();
    fireEvent.dragStart(card, { dataTransfer });
    expect(dataTransfer.getData('application/x-task-id')).toBe('');
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  it('keeps the local task time when calendar drag-and-drop uses the profile time zone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Asia/Kamchatka' }
        : null
    ));
    const dueAt = fromTimeZoneDateTimeInput('2026-06-04T23:30', 'Asia/Kamchatka');

    await renderJournal([
      createTask({
        dueAt,
      }),
    ], { initialView: 'calendar', waitForTitle: null });

    const targetDay = await screen.findByTestId('task-calendar-day-2026-06-05');
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(screen.getByTestId('task-calendar-task-101'), { dataTransfer });
    fireEvent.dragOver(targetDay, { dataTransfer });
    fireEvent.drop(targetDay, { dataTransfer });

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(payload.dueAt).toBe(fromTimeZoneDateTimeInput('2026-06-05T23:30', 'Asia/Kamchatka'));
    expect(getZonedParts(payload.dueAt, 'Asia/Kamchatka')).toMatchObject({
      year: 2026,
      month: 6,
      day: 5,
      hour: 23,
      minute: 30,
    });
  });

  it('groups calendar tasks by the user profile time zone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
      statusFilter: 'all',
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Europe/Moscow' }
        : null
    ));
    const profileDateKey = toTimeZoneDateKey(new Date(), 'Europe/Moscow');
    const dueAt = fromTimeZoneDateTimeInput(`${profileDateKey}T23:30`, 'Europe/Moscow');

    await renderJournal([
      createTask({
        title: 'Поздняя задача профиля',
        dueAt,
      }),
    ], { initialView: 'calendar', waitForTitle: null });

    const profileDay = await screen.findByTestId(`task-calendar-day-${profileDateKey}`);
    await waitFor(
      () => expect(within(profileDay).getByTestId('task-calendar-task-101')).toBeTruthy(),
      { timeout: 5000 },
    );
  });

  it('opens the task calendar on today from the user profile time zone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Asia/Kamchatka' }
        : null
    ));
    const profileDateKey = toTimeZoneDateKey(new Date(), 'Asia/Kamchatka');
    const dueAt = fromTimeZoneDateTimeInput(`${profileDateKey}T10:00`, 'Asia/Kamchatka');

    await renderJournal([
      createTask({
        title: 'Profile timezone task',
        dueAt,
      }),
    ], { initialView: 'calendar', periodMode: 'day' });

    const profileDay = await screen.findByTestId(`task-calendar-day-${profileDateKey}`);
    expect(profileDay.className).toContain('border-blue-300');
    expect(within(profileDay).getByTestId('task-calendar-task-101')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      from: profileDateKey,
      to: profileDateKey,
    })));
  });

  it('uses the selected assignee profile time zone when an admin views the task calendar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'day',
      assigneeFilter: '8',
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Europe/Moscow' }
        : null
    ));
    const assigneeDateKey = toTimeZoneDateKey(new Date(), 'Asia/Kamchatka');
    const dueAt = fromTimeZoneDateTimeInput(`${assigneeDateKey}T10:00`, 'Asia/Kamchatka');

    await renderJournal([
      createTask({
        assigneeUserId: 8,
        assigneeName: 'Исполнитель Камчатка',
        dueAt,
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Исполнитель Камчатка', approvalStatus: 'pending' },
        ],
      }),
    ], {
      initialView: 'calendar',
      assignees: [
        { id: 7, name: 'Администратор', email: 'admin@example.com', timeZoneId: 'Europe/Moscow' },
        { id: 8, name: 'Исполнитель Камчатка', email: 'kamchatka@example.com', timeZoneId: 'Asia/Kamchatka' },
      ],
      waitForTitle: null,
    });

    const assigneeDay = await screen.findByTestId(`task-calendar-day-${assigneeDateKey}`);
    expect(assigneeDay.className).toContain('border-blue-300');
    expect(within(assigneeDay).getByTestId('task-calendar-task-101')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      from: assigneeDateKey,
      to: assigneeDateKey,
      responsibleUserId: 8,
    })));
  });

  it('uses the selected assignee profile time zone when the role can view employee task calendars', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    authState.isAdmin = false;
    permissionsState.calendarViewScope = 'all';
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'day',
      assigneeFilter: '8',
    }));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Europe/Moscow' }
        : null
    ));
    const assigneeDateKey = toTimeZoneDateKey(new Date(), 'Asia/Kamchatka');
    const dueAt = fromTimeZoneDateTimeInput(`${assigneeDateKey}T10:00`, 'Asia/Kamchatka');

    await renderJournal([
      createTask({
        assigneeUserId: 8,
        assigneeName: 'Исполнитель Камчатка',
        dueAt,
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Исполнитель Камчатка', approvalStatus: 'pending' },
        ],
      }),
    ], {
      initialView: 'calendar',
      assignees: [
        { id: 7, name: 'Секретарь', email: 'secretary@example.com', timeZoneId: 'Europe/Moscow' },
        { id: 8, name: 'Исполнитель Камчатка', email: 'kamchatka@example.com', timeZoneId: 'Asia/Kamchatka' },
      ],
      waitForTitle: null,
    });

    const assigneeDay = await screen.findByTestId(`task-calendar-day-${assigneeDateKey}`);
    expect(assigneeDay.className).toContain('border-blue-300');
    expect(within(assigneeDay).getByTestId('task-calendar-task-101')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      from: assigneeDateKey,
      to: assigneeDateKey,
      responsibleUserId: 8,
    })));
  });

  it('limits task calendar rows to the current user when the calendar role scope is own', async () => {
    authState.isAdmin = false;
    permissionsState.taskViewScope = 'all';
    permissionsState.calendarViewScope = 'own';

    await renderJournal([
      createTask({
        id: 101,
        title: 'Своя задача',
        assigneeUserId: 7,
        assigneeName: 'Секретарь',
        participants: [
          { userId: 7, role: 'assignee', displayName: 'Секретарь', approvalStatus: 'pending' },
        ],
      }),
      createTask({
        id: 102,
        title: 'Чужая задача',
        assigneeUserId: 8,
        assigneeName: 'Другой исполнитель',
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Другой исполнитель', approvalStatus: 'pending' },
        ],
      }),
    ], {
      initialView: 'calendar',
      waitForTitle: null,
    });

    await waitFor(() => expect(screen.getByTestId('task-calendar-task-101')).toBeTruthy());
    expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      responsibleUserId: 7,
    })));
  });

  it('limits task calendar rows to the current department when the calendar role scope is department', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Секретарь', email: 'secretary@example.com', departmentId: 1, department: 'Офис' };
    permissionsState.taskViewScope = 'all';
    permissionsState.calendarViewScope = 'department';
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'day',
      assigneeFilter: '8',
    }));

    await renderJournal([
      createTask({
        id: 101,
        title: 'Задача отдела',
        assigneeUserId: 8,
        assigneeName: 'Сотрудник отдела',
        participants: [
          { userId: 8, role: 'assignee', displayName: 'Сотрудник отдела', approvalStatus: 'pending' },
        ],
      }),
      createTask({
        id: 102,
        title: 'Задача другого отдела',
        assigneeUserId: 9,
        assigneeName: 'Другой отдел',
        participants: [
          { userId: 9, role: 'assignee', displayName: 'Другой отдел', approvalStatus: 'pending' },
        ],
      }),
    ], {
      initialView: 'calendar',
      assignees: [
        { id: 7, name: 'Секретарь', email: 'secretary@example.com', departmentId: 1, department: 'Офис' },
        { id: 8, name: 'Сотрудник отдела', email: 'team@example.com', departmentId: 1, department: 'Офис' },
        { id: 9, name: 'Другой отдел', email: 'other@example.com', departmentId: 2, department: 'Юристы' },
      ],
      waitForTitle: null,
    });

    await waitFor(() => expect(screen.getByTestId('task-calendar-task-101')).toBeTruthy());
    expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      responsibleUserId: 8,
    })));
  });

  it('links an administrator from task calendar to the exact shared visibility setting', async () => {
    await renderJournal([], { initialView: 'calendar', waitForTitle: null });
    const link = await screen.findByRole('link', { name: 'Выполненные и отменённые задачи в календарях' });
    expect(link.getAttribute('href')).toBe('/?ppTab=settings&settingsSection=integrations&integrationTab=calendars#completed-task-calendar');
    fireEvent.click(screen.getByTestId('task-view-list'));
    expect(screen.queryByRole('link', { name: 'Выполненные и отменённые задачи в календарях' })).toBeNull();
  });

  it('does not expose the administrative visibility link to an employee', async () => {
    authState.isAdmin = false;
    await renderJournal([], { initialView: 'calendar', waitForTitle: null });
    expect(screen.queryByRole('link', { name: 'Выполненные и отменённые задачи в календарях' })).toBeNull();
  });

  it('hides completed and cancelled tasks without hiding active tasks when the calendar setting says to hide them', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
      statusFilter: 'all',
    }));
    apiMock.getCalendarSyncSettings.mockResolvedValueOnce({
      externalCalendarSyncEnabled: false,
      googleCalendarSyncEnabled: false,
      yandexCalendarSyncEnabled: false,
      googleSyncIntervalMinutes: 10,
      yandexSyncIntervalMinutes: 10,
      manualFullSyncCooldownMinutes: 10,
      completedTaskCalendarAction: 'hide',
      completedTaskGoogleColorId: '8',
      syncMode: 'notConfigured',
      conflictResolutionMode: 'manualConfirmation',
      userControlMode: 'userManaged',
      defaultSyncFromDate: null,
      inactiveUserAction: 'cleanupExternalData',
      requireManualConfirmation: true,
      dryRunConfirmed: false,
      notes: '',
      updatedAt: null,
    });

    await renderJournal([
      createTask({ id: 101, status: 'done', result: 'Готово', dueAt: todayAt(11) }),
      createTask({ id: 102, status: 'cancelled', dueAt: todayAt(12) }),
      createTask({ id: 103, status: 'new', dueAt: todayAt(13) }),
    ], { initialView: 'calendar', waitForTitle: null });

    expect(await screen.findByTestId('task-calendar-task-103')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-101')).toBeNull();
    expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
  });

  it.each(['done', 'cancelled'] as const)('shows a reopened %s task after the calendar refresh when completed tasks are hidden', async (status) => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'week', statusFilter: 'all',
    }));
    apiMock.getCalendarSyncSettings.mockResolvedValueOnce({
      completedTaskCalendarAction: 'hide',
    });
    const tasks = [
      createTask({ id: 101, status, dueAt: todayAt(11) }),
      createTask({ id: 102, status: 'new', dueAt: todayAt(12) }),
    ];
    await renderJournal(tasks, { initialView: 'calendar', waitForTitle: null });
    await screen.findByTestId('task-calendar-task-102');
    expect(screen.queryByTestId('task-calendar-task-101')).toBeNull();

    tasks[0] = createTask({ id: 101, status: 'inProgress', dueAt: todayAt(11) });
    fireEvent(window, new CustomEvent(TASK_JOURNAL_EVENT));
    const reopened = await screen.findByTestId('task-calendar-task-101');
    expect(reopened.getAttribute('title')).toContain('В работе');
    expect(reopened.className).not.toContain('bg-slate-200');
  });

  it('colors completed tasks in the task calendar when the calendar setting says to color them', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
      statusFilter: 'all',
    }));

    await renderJournal([
      createTask({ status: 'done', result: 'Готово', dueAt: todayAt(11) }),
    ], { initialView: 'calendar', waitForTitle: null });

    const taskCard = await screen.findByTestId('task-calendar-task-101');
    expect(taskCard.className).toContain('border-slate-300');
    expect(taskCard.className).toContain('bg-slate-200');
  });

  it('colors cancelled tasks while keeping active tasks distinguishable', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'week', statusFilter: 'all',
    }));
    await renderJournal([
      createTask({ id: 101, status: 'cancelled', dueAt: todayAt(11) }),
      createTask({ id: 102, status: 'inProgress', dueAt: todayAt(12) }),
    ], { initialView: 'calendar', waitForTitle: null });

    const cancelled = await screen.findByTestId('task-calendar-task-101');
    const active = await screen.findByTestId('task-calendar-task-102');
    expect(cancelled.className).toContain('bg-slate-200');
    expect(active.className).not.toContain('bg-slate-200');
  });

  it('restores the active-only filter after switching from the completed-task calendar to the list', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'week', statusFilter: 'active',
    }));
    await renderJournal([
      createTask({ id: 101, title: 'Завершённая календарная задача', status: 'done', result: 'Готово', dueAt: todayAt(11) }),
      createTask({ id: 102, title: 'Активная календарная задача', status: 'new', dueAt: todayAt(12) }),
    ], { initialView: 'calendar', waitForTitle: null });
    expect(await screen.findByTestId('task-calendar-task-101')).toBeTruthy();
    fireEvent.click(screen.getByTestId('task-view-list'));
    expect(await screen.findByText('Активная календарная задача')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Завершённая календарная задача')).toBeNull());
  });

  it('updates task duration from the calendar load panel', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Полдень UTC сохраняет один календарный день и в UTC окружения CI,
    // и в часовом поясе пользователя, поэтому тест проверяет изменение
    // длительности, а не зависит от локального часового пояса runner.
    vi.setSystemTime(new Date('2026-06-04T08:00:00.000Z'));
    const dueAt = fromTimeZoneDateTimeInput('2026-06-04T11:00', 'Asia/Kamchatka');
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Asia/Kamchatka' }
        : null
    ));

    await renderJournal([createTask({ dueAt, plannedDurationMinutes: 60 })], { initialView: 'calendar', periodMode: 'day' });

    fireEvent.click(screen.getByRole('button', { name: '+15 мин' }));

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      dueAt,
      plannedDurationMinutes: 75,
    }));
  });

  it('highlights overlapping tasks in the task calendar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T04:00:00.000Z'));
    await renderJournal([
      createTask({ dueAt: todayAt(11), plannedDurationMinutes: 60, assigneeUserId: 7, assigneeName: 'Администратор' }),
      createTask({ id: 102, title: 'Вторая задача', dueAt: todayAt(11, 30), plannedDurationMinutes: 60, assigneeUserId: 7, assigneeName: 'Администратор' }),
    ], { initialView: 'calendar' });

    expect(screen.getByText(/Есть риск конфликта/i)).toBeTruthy();
    expect(screen.getAllByText('Конфликт').length).toBeGreaterThan(0);
    expect(screen.getByTestId('task-calendar-task-101').className).toContain('border-rose-200');
    expect(screen.getByTestId('task-calendar-task-101').getAttribute('title')).toContain('Конфликт: задача пересекается');
  });

  it.each([[65, 60, true], [53, 53, false]] as const)(
    'keeps %i imported minutes when the next event starts %i minutes later',
    async (plannedDurationMinutes, distance, busy) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-06-04T04:00:00.000Z'));
      await renderJournal([
        createTask({ dueAt: todayAt(11), plannedDurationMinutes, assigneeUserId: 7 }),
        createTask({ id: 102, dueAt: todayAt(11, distance), plannedDurationMinutes: 15, assigneeUserId: 7 }),
      ], { initialView: 'calendar' });
      const card = screen.getByTestId('task-calendar-task-101');
      expect(card.className.includes('border-rose-200')).toBe(busy);
    },
  );

  it('saves the selected calendar conflict policy', async () => {
    await renderJournal([createTask()], { initialView: 'calendar' });

    fireEvent.click(screen.getByTestId('task-conflict-policy-block'));

    await waitFor(() => {
      expect(screen.getByTestId('task-conflict-policy-block').getAttribute('aria-pressed')).toBe('true');
      expect(JSON.parse(window.localStorage.getItem('pp.task_journal.filters.v1.user:7') ?? '{}')).toMatchObject({
        calendarConflictPolicy: 'block',
      });
    });
  });

  it('blocks calendar drag-and-drop when the selected conflict policy forbids overlaps', async () => {
    const targetDate = getSameWeekDateOutsideTodayForTest(new Date());
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
      calendarConflictPolicy: 'block',
    }));

    await renderJournal([
      createTask({ dueAt: todayAt(11), plannedDurationMinutes: 60, assigneeUserId: 7, assigneeName: 'Администратор' }),
      createTask({
        id: 102,
        title: 'Занятый слот',
        dueAt: dateAt(targetDate, 11),
        plannedDurationMinutes: 60,
        assigneeUserId: 7,
        assigneeName: 'Администратор',
      }),
    ], { waitForTitle: null });

    const targetDay = await screen.findByTestId(`task-calendar-day-${dateKey(targetDate)}`);
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(screen.getByTestId('task-calendar-task-101'), { dataTransfer });
    fireEvent.dragOver(targetDay, { dataTransfer });
    fireEvent.drop(targetDay, { dataTransfer });

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      'Перенос заблокирован: задача пересекается с "Занятый слот".',
      'Календарь задач',
    ));
    expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
  });

  describe('calendar move availability', () => {
    const instant = (value: string) => fromTimeZoneDateTimeInput(value, 'Asia/Novosibirsk');
    const setupWeek = (policy: 'warn' | 'block', viewMode: 'calendar' | 'timeline' = 'calendar') => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-06-04T04:00:00.000Z'));
      apiMock.getUserSetting.mockImplementation(async (key: string) => (
        key === 'profile.timeZoneId' ? { key, value: 'Asia/Novosibirsk' } : null
      ));
      window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
        quickFilter: 'all', viewMode, periodMode: 'week', calendarConflictPolicy: policy,
      }));
    };
    const waitForSlot = async (time: string, view: 'calendar' | 'timeline' = 'calendar') => {
      await waitFor(() => {
        const source = screen.getByTestId(`task-${view}-task-101`);
        expect(source.draggable).toBe(true);
        expect(view === 'calendar' ? source.title : source.textContent).toContain(time);
      });
    };
    const drop = (day: string, view: 'calendar' | 'timeline' = 'calendar', clientY = 0) => {
      const target = screen.getByTestId(`task-${view}-day-${day}`);
      const dataTransfer = createDataTransfer();
      fireEvent.dragStart(screen.getByTestId(`task-${view}-task-101`), { dataTransfer });
      fireEvent.dragOver(target, { dataTransfer, clientY });
      const event = createEvent.drop(target, { dataTransfer });
      // jsdom's fallback drag event does not copy mouse coordinates.
      Object.defineProperty(event, 'clientY', { value: clientY });
      fireEvent(target, event);
    };
    const deferMoveConfirmation = () => {
      let answer!: (accepted: boolean) => void;
      dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { answer = resolve; }));
      return answer;
    };

    it.each([
      ['00:15', '2026-06-01', '2026-05-31T23:45'],
      ['23:45', '2026-06-07', '2026-06-08T00:15'],
    ])('blocks a %s move across the week edge for a shared additional executor outside the current filter', async (time, day, busyAt) => {
      setupWeek('block');
      const participants = [{ userId: 9, role: 'assignee' as const, displayName: 'Второй исполнитель' }];
      await renderJournal([
        createTask({ dueAt: instant(`2026-06-04T${time}`), participants, isUnderControl: true }),
        createTask({ id: 102, title: 'Задача другого дела', dueAt: instant(busyAt), participants,
          assigneeUserId: 8, assigneeName: 'Другой исполнитель', isUnderControl: false }),
      ], { initialView: 'calendar', underControlOnly: true });
      await waitForSlot(time);
      drop(day);
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
        'Перенос заблокирован: в это время исполнитель занят.', 'Календарь задач',
      ));
      const start = Date.parse(instant(`${day}T${time}`));
      const reads = apiMock.getTaskJournalItems.mock.calls.map(([query]) => query).filter(query => query.assigneeUserId || query.assigneeUserIds);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatchObject({
        assigneeUserIds: [7, 9],
        status: 'active', calendarView: true, from: new Date(start - 8 * 3600_000).toISOString(),
        to: new Date(start + 3600_000 - 1).toISOString(),
      });
      expect(reads[0].assigneeUserId).toBeUndefined();
      expect(reads[0].underControl).toBeUndefined();
      expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it('warns but saves exactly once for a primary executor with an overnight conflict', async () => {
      setupWeek('warn');
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T00:15') }),
        createTask({ id: 102, title: 'Ночная работа', dueAt: instant('2026-06-05T23:30') }),
      ], { initialView: 'calendar' });
      await waitForSlot('00:15');
      let finishPreview!: () => void;
      apiMock.previewTaskSchedule.mockReturnValueOnce(new Promise(resolve => {
        finishPreview = () => resolve({ scheduleConfirmationToken: 'preview-token' });
      }));
      const answer = deferMoveConfirmation();
      drop('2026-06-06');
      await waitFor(() => expect(apiMock.previewTaskSchedule).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        expectedDueAt: instant('2026-06-04T00:15'), dueAt: instant('2026-06-06T00:15'),
        expectedPlannedDurationMinutes: 60, expectedScheduleVersion: expect.any(String),
      }), expect.objectContaining({ signal: expect.objectContaining({ aborted: false }) })));
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      await act(async () => finishPreview());
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        description: expect.stringContaining('Ночная работа'),
      })));
      drop('2026-06-05');
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
      await act(async () => answer(true));
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
        'Задача перенесена, но пересекается с "Ночная работа".', 'Календарь задач',
      ));
      expect(dialogMock.confirm).toHaveBeenCalledOnce();
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1);
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({ dueAt: instant('2026-06-06T00:15') }));
      const [, preview] = apiMock.previewTaskSchedule.mock.calls[0];
      expect(preview.scheduleConfirmationToken).toBeUndefined();
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, { ...preview, scheduleConfirmationToken: 'preview-token' });
    });

    it('CAL-06 ignores a late move preview after the calendar closes', async () => {
      setupWeek('warn');
      const journal = await renderJournal([
        createTask({ dueAt: instant('2026-06-04T10:00') }),
        createTask({ id: 102, dueAt: instant('2026-06-05T10:15') }),
      ], { initialView: 'calendar' });
      await waitForSlot('10:00');
      let finishPreview!: () => void;
      apiMock.previewTaskSchedule.mockReturnValueOnce(new Promise(resolve => {
        finishPreview = () => resolve({ scheduleConfirmationToken: 'late-token' });
      }));
      drop('2026-06-05');
      await waitFor(() => expect(apiMock.previewTaskSchedule).toHaveBeenCalledOnce());
      const signal: AbortSignal = apiMock.previewTaskSchedule.mock.calls[0][2].signal;
      journal.unmount();
      expect(signal.aborted).toBe(true);
      await act(async () => finishPreview());
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it.each(['accept', 'cancel', 'role change', 'changed data', 'second conflict'] as const)(
      'CAL-06 requests one server-only move confirmation and handles %s', async action => {
        setupWeek('warn');
        const tasks = [createTask({ dueAt: instant('2026-06-04T10:00') })];
        await renderJournal(tasks, { initialView: 'calendar' });
        await waitForSlot('10:00');
        apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure());
        if (action === 'second conflict') apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure({ token: 'new-token' }));
        const answer = deferMoveConfirmation();
        drop('2026-06-05');
        await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          description: expect.stringMatching(/занят|пересеч/i),
        })));
        expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toMatch(/Название скрытой задачи|server-token/);
        expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
        expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
          expectedDueAt: tasks[0].dueAt, dueAt: instant('2026-06-05T10:00'),
        }));
        const [, original] = apiMock.updateTaskJournalItem.mock.calls[0];
        expect(original.scheduleConfirmationToken).toBeUndefined();
        if (action === 'role change') {
          fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
            detail: { source: 'realtime', reason: 'user-role-changed' },
          }));
        } else if (action === 'changed data') {
          tasks[0] = { ...tasks[0], title: 'Изменено другим сотрудником', dueAt: instant('2026-06-04T11:00') };
          fireEvent(window, new CustomEvent(TASK_JOURNAL_EVENT));
          await waitFor(() => expect(screen.getByTestId('task-calendar-task-101').textContent).toContain(tasks[0].title));
        }
        await act(async () => answer(action !== 'cancel'));
        if (action === 'accept' || action === 'second conflict') {
          await waitFor(() => expect(action === 'accept' ? toastMock.success : toastMock.error).toHaveBeenCalled());
          expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(2);
          expect(apiMock.updateTaskJournalItem).toHaveBeenLastCalledWith(101, { ...original, scheduleConfirmationToken: 'server-token' });
        } else {
          expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce();
        }
        if (action !== 'accept') expect(toastMock.success).not.toHaveBeenCalled();
        expect(dialogMock.confirm).toHaveBeenCalledOnce();
      },
    );

    it.each([
      { policy: 'block', reason: 'conflict', response: {} },
      { policy: 'warn', reason: 'version conflict', response: { code: 'taskVersionChanged' } },
      { policy: 'warn', reason: 'access denied', response: { status: 403 } },
      { policy: 'warn', reason: 'empty token', response: { token: '' } },
    ] as const)('CAL-06 never retries a $policy move with $reason', async ({ policy, response }) => {
      setupWeek(policy);
      await renderJournal([createTask({ dueAt: instant('2026-06-04T10:00') })], { initialView: 'calendar' });
      await waitForSlot('10:00');
      apiMock.updateTaskJournalItem.mockRejectedValueOnce(taskScheduleFailure(response));
      drop('2026-06-05');
      await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledOnce();
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it('CAL-06 cancels a hidden timeline conflict without disclosing its title and confirms a retry', async () => {
      setupWeek('warn', 'timeline');
      const dueAt = instant('2026-06-04T10:00');
      const hidden = 'Скрытая встреча в другом деле';
      await renderJournal([
        createTask({ dueAt, isUnderControl: true }),
        createTask({ id: 102, title: hidden, dueAt: instant('2026-06-05T08:15'), isUnderControl: false }),
      ], { initialView: 'timeline', underControlOnly: true });
      await waitForSlot('10:00', 'timeline');
      expect(screen.queryByTestId('task-timeline-task-102')).toBeNull();
      const answer = deferMoveConfirmation();
      drop('2026-06-05', 'timeline');
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        description: expect.stringMatching(/занят|пересеч/i),
      })));
      expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toContain(hidden);
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      await act(async () => answer(false));
      await waitForSlot('10:00', 'timeline');
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
      drop('2026-06-05', 'timeline');
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        expectedDueAt: dueAt, dueAt: instant('2026-06-05T08:00'),
      })));
      expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(dialogMock.confirm.mock.calls)).not.toContain(hidden);
      expect(toastMock.success).toHaveBeenCalledWith(
        'Задача перенесена, но у исполнителя есть пересечение по времени.', 'Календарь нагрузки',
      );
    });

    it.each(['cancel', 'role notification', 'edit revoked', 'another task', 'changed data', 'unmount'] as const)(
      'CAL-06 does not write a pending calendar move after %s', async change => {
        setupWeek('warn');
        const tasks = [
          createTask({ dueAt: instant('2026-06-04T10:00') }),
          createTask({ id: 102, title: 'Встреча по делу', dueAt: instant('2026-06-05T10:15') }),
        ];
        const journal = await renderJournal(tasks, {
          initialView: 'calendar', withRoute: true, withRoleRerender: true, nextRouteTaskId: 102,
        });
        await waitForSlot('10:00');
        const answer = deferMoveConfirmation();
        drop('2026-06-05');
        await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          description: expect.stringContaining('Встреча по делу'),
        })));
        expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
        if (change === 'role notification') {
          fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
            detail: { source: 'realtime', reason: 'user-role-changed' },
          }));
        } else if (change === 'edit revoked') {
          authState.isAdmin = false;
          permissionsState.taskCanEdit = false;
          permissionsState.taskCanEditOthers = false;
          fireEvent.click(screen.getByRole('button', { name: 'Обновить роль для теста' }));
        } else if (change === 'another task') {
          fireEvent.click(screen.getByRole('button', { name: 'Перейти в другую задачу' }));
          await waitFor(() => expect(screen.getByTestId('task-title-input')).toHaveProperty('value', tasks[1].title));
        } else if (change === 'changed data') {
          tasks[0] = { ...tasks[0], title: 'Срок уже изменён', dueAt: instant('2026-06-04T11:00') };
          fireEvent(window, new CustomEvent(TASK_JOURNAL_EVENT));
          await waitFor(() => expect(screen.getByTestId('task-calendar-task-101').textContent).toContain(tasks[0].title));
        } else if (change === 'unmount') {
          journal.unmount();
        }
        await act(async () => answer(change !== 'cancel'));
        expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
        expect(toastMock.success).not.toHaveBeenCalled();
        if (change === 'cancel') {
          expect(within(screen.getByTestId('task-calendar-day-2026-06-04')).getByTestId('task-calendar-task-101')).toBeTruthy();
        }
      },
    );

    it.each(['block', 'warn'] as const)('reports the first overlap across executors and pages in %s mode', async policy => {
      setupWeek(policy);
      const task = createTask({
        dueAt: instant('2026-06-04T00:15'),
        participants: [{ role: 'assignee', userId: 9, displayName: 'Второй исполнитель' }],
      });
      const late = createTask({ id: 102, title: 'Позднее пересечение', dueAt: instant('2026-06-05T01:00') });
      const early = createTask({ id: 103, title: 'Ближайшее пересечение', dueAt: instant('2026-06-05T00:30'),
        assigneeUserId: 9, assigneeName: 'Второй исполнитель' });
      await renderJournal([task, late, early], { initialView: 'calendar' });
      await waitForSlot('00:15');
      apiMock.getTaskJournalItems.mockClear()
        .mockResolvedValueOnce({ items: [late, { ...early, id: 104, dueAt: instant('2026-06-04T22:00') }], total: 3 })
        .mockResolvedValueOnce({ items: [early], total: 3 });
      drop('2026-06-05');
      await waitFor(() => expect(policy === 'block' ? toastMock.error : toastMock.success).toHaveBeenCalledWith(
        expect.stringContaining('Ближайшее пересечение'), 'Календарь задач',
      ));
      expect(apiMock.getTaskJournalItems.mock.calls.slice(0, 2).map(([query]) => [query.assigneeUserIds, query.page]))
        .toEqual([[[7, 9], 1], [[7, 9], 2]]);
      if (policy === 'block') expect(dialogMock.confirm).not.toHaveBeenCalled();
      else expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        description: expect.stringContaining('Ближайшее пересечение'),
      }));
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(policy === 'block' ? 0 : 1);
    });

    it('allows adjacent slots at midnight and ignores inactive tasks, unrelated employees and observers', async () => {
      setupWeek('block');
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T00:00') }),
        createTask({ id: 102, dueAt: instant('2026-06-02T23:00') }),
        createTask({ id: 103, dueAt: instant('2026-06-03T01:00') }),
        createTask({ id: 104, dueAt: instant('2026-06-03T00:00'), status: 'done' }),
        createTask({ id: 105, dueAt: instant('2026-06-03T00:00'), status: 'cancelled' }),
        createTask({ id: 106, dueAt: instant('2026-06-02T23:15'), assigneeUserId: 8,
          participants: [{ userId: 7, role: 'observer', displayName: 'Наблюдатель' }] }),
      ], { initialView: 'calendar' });
      await waitForSlot('00:00');
      drop('2026-06-03');
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
        dueAt: instant('2026-06-03T00:00'),
      })));
      expect(toastMock.error).not.toHaveBeenCalled();
    });

    it('marks both sides of a visible overnight overlap, but not a touching interval', async () => {
      setupWeek('block');
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T23:45') }),
        createTask({ id: 102, dueAt: instant('2026-06-05T00:15') }),
        createTask({ id: 103, dueAt: instant('2026-06-05T01:15') }),
      ], { initialView: 'calendar' });
      expect(screen.getByTestId('task-calendar-task-101').title).toContain('Конфликт');
      expect(screen.getByTestId('task-calendar-task-102').title).toContain('Конфликт');
      expect(screen.getByTestId('task-calendar-task-103').title).not.toContain('Конфликт');
    });

    it('clips the daily workload on both sides of midnight for each shared executor', async () => {
      setupWeek('block');
      const participants = [{ role: 'assignee' as const, userId: 9, displayName: 'Второй исполнитель' }];
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T23:45'), participants }),
        createTask({ id: 102, dueAt: instant('2026-06-05T00:15'), plannedDurationMinutes: 15,
          assigneeUserId: 8, assigneeName: 'Другой исполнитель', participants }),
        createTask({ id: 103, dueAt: instant('2026-06-05T00:30'), plannedDurationMinutes: 15,
          assigneeUserId: 9, assigneeName: 'Второй исполнитель' }),
        createTask({ id: 104, dueAt: instant('2026-06-05T00:45'), plannedDurationMinutes: 15, participants }),
      ], { initialView: 'calendar' });
      await waitForSlot('23:45');
      const panel = within(screen.getByText('Загрузка за день').closest('aside')!);
      expect(panel.getByText('Плановая загрузка: 15 мин')).toBeTruthy();
      expect(panel.queryByText(/пересечений/u)).toBeNull();
      expect(within(screen.getByTestId('task-calendar-mobile-strip')).getAllByText('Конфликт')).toHaveLength(1);
      fireEvent.click(within(screen.getByTestId('task-calendar-day-2026-06-05')).getByText('5'));
      expect(panel.getByText('Плановая загрузка: 1 ч 30 мин')).toBeTruthy();
      expect(panel.getByText('Второй исполнитель: 4 · 1 ч 30 мин · пересечений 2')).toBeTruthy();
      expect(panel.getByText('Администратор: 2 · 1 ч')).toBeTruthy();
      expect(panel.getByText('Другой исполнитель: 1 · 15 мин')).toBeTruthy();
      expect(screen.getAllByTestId('task-calendar-task-101')).toHaveLength(1);
      fireEvent.click(screen.getByTestId('task-period-day'));
      expect(panel.getByText('Плановая загрузка: 1 ч 30 мин')).toBeTruthy();
    });

    it.each([
      ['2010-03-28', '2010-03-28T19:45:00Z'],
      ['2010-10-31', '2010-10-31T20:45:00Z'],
    ])('uses the actual length of the Moscow DST transition day %s at the week boundary', async (day, utcStart) => {
      // These Sundays cover both clock changes in the supported Europe/Moscow profile.
      setupWeek('block');
      vi.setSystemTime(new Date(`${day}T09:00:00Z`));
      apiMock.getUserSetting.mockImplementation(async (key: string) => (
        key === 'profile.timeZoneId' ? { key, value: 'Europe/Moscow' } : null
      ));
      await renderJournal([createTask({ dueAt: utcStart })], { initialView: 'calendar', waitForTitle: null });
      await waitForSlot('23:45');
      expect(screen.getByText('Плановая загрузка: 15 мин')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Следующий период' }));
      const monday = within(screen.getByTestId('task-calendar-mobile-strip')).getAllByRole('button')[0];
      expect(monday.textContent).not.toContain('Свободно');
      fireEvent.click(monday);
      expect(screen.getByText('Плановая загрузка: 45 мин')).toBeTruthy();
      expect(screen.getByText('Администратор: 1 · 45 мин')).toBeTruthy();
    });

    it('counts an overnight task once and clips the timeline workload at both week edges', async () => {
      setupWeek('block', 'timeline');
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T23:45') }),
        createTask({ id: 102, dueAt: instant('2026-05-31T23:45') }),
        createTask({ id: 103, dueAt: instant('2026-06-07T23:45') }),
        createTask({ id: 104, dueAt: instant('2026-05-31T23:00') }),
      ], { initialView: 'timeline' });
      await waitForSlot('23:45', 'timeline');
      expect(screen.getByText('В недельной шкале задач: 3')).toBeTruthy();
      expect(screen.getByText('Администратор: активных 3 · 2 ч')).toBeTruthy();
      expect(screen.getAllByText('1 · 45 мин')).toHaveLength(2);
      expect(screen.getAllByText('1 · 15 мин')).toHaveLength(2);
      expect(screen.getAllByTestId('task-timeline-task-101')).toHaveLength(1);
    });

    it('blocks a long timeline drop before a busy slot on the next Monday', async () => {
      setupWeek('block', 'timeline');
      await renderJournal([
        createTask({ dueAt: instant('2026-06-04T10:00'), plannedDurationMinutes: 480 }),
        createTask({ id: 102, dueAt: instant('2026-06-08T00:00'), title: 'Раннее начало' }),
      ], { initialView: 'timeline' });
      await waitForSlot('10:00', 'timeline');
      drop('2026-06-07', 'timeline', 12 * 64);
      expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(expect.objectContaining({
        from: instant('2026-06-07T12:00'), to: new Date(Date.parse(instant('2026-06-08T04:00')) - 1).toISOString(),
      }), expect.anything());
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('Перенос заблокирован'), 'Календарь нагрузки',
      ));
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it('requires a complete availability check even in warning mode and allows retry', async () => {
      setupWeek('warn');
      await renderJournal([createTask({ dueAt: instant('2026-06-04T00:15') })], { initialView: 'calendar' });
      await waitForSlot('00:15');
      apiMock.getTaskJournalItems.mockRejectedValueOnce(new Error('403'));
      drop('2026-06-01');
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('Не удалось проверить занятость'), 'Календарь задач',
      ));
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
      drop('2026-06-01');
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
      expect(apiMock.previewTaskSchedule).not.toHaveBeenCalled();
      expect(dialogMock.confirm).not.toHaveBeenCalled();
    });

    it.each(['calendar', 'timeline'] as const)('moves by keyboard or touch with the same guard in %s', async view => {
      setupWeek('block', view);
      const dueAt = instant('2026-06-04T23:45');
      await renderJournal([createTask({ title: 'Подписать акт', dueAt })], { initialView: view });
      await waitForSlot('23:45', view);
      fireEvent.click(await screen.findByRole('button', { name: 'Перенести задачу «Подписать акт»' }));
      const dialog = within(screen.getByRole('dialog', { name: 'Перенос задачи' }));
      expect(dialog.getByLabelText('Новый срок')).toHaveProperty('value', '2026-06-04T23:45');
      expect(dialog.getByRole('button', { name: 'Перенести' })).toHaveProperty('disabled', true);
      fireEvent.click(dialog.getByRole('button', { name: 'На 15 минут позже' }));
      expect(dialog.getByLabelText('Новый срок')).toHaveProperty('value', '2026-06-05T00:00');
      fireEvent.click(dialog.getByRole('button', { name: 'Перенести' }));
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        expectedDueAt: dueAt, dueAt: instant('2026-06-05T00:00'),
        calendarChange: { operation: 'move', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
      })));
      expect(screen.queryByRole('dialog', { name: 'Перенос задачи' })).toBeNull();
    });

    it.each(['calendar', 'timeline'] as const)('hides the alternative move action for a restricted executor in %s', async view => {
      setupWeek('warn', view);
      const task = createTask({ authorUserId: 7, assigneeUserId: 7, dueAt: instant('2026-06-04T11:00') });
      await renderJournal([task], { initialView: view, settings: {
        restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true, executorDeadlineRestrictionApplies: true,
      } });
      const source = await screen.findByTestId(`task-${view}-task-101`);
      await waitFor(() => expect(source.title).toContain('Запросить перенос срока'));
      expect(source.draggable).toBe(false);
      expect(screen.queryByRole('button', { name: `Перенести задачу «${task.title}»` })).toBeNull();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it('keeps the chosen time for correction when busy and closes on Escape', async () => {
      setupWeek('block');
      await renderJournal([
        createTask({ title: 'Отчёт', dueAt: instant('2026-06-04T09:00') }),
        createTask({ id: 102, title: 'Встреча', dueAt: instant('2026-06-05T09:00') }),
      ], { initialView: 'calendar' });
      await waitForSlot('09:00');
      const opener = await screen.findByRole('button', { name: 'Перенести задачу «Отчёт»' });
      opener.focus();
      fireEvent.click(opener);
      const dialog = screen.getByRole('dialog', { name: 'Перенос задачи' });
      fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Отмена' }));
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Выбрать: Новый срок' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'На день позже' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Перенести' }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Встреча'), 'Календарь задач'));
      expect(within(dialog).getByLabelText('Новый срок')).toHaveProperty('value', '2026-06-05T09:00');
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Перенос задачи' })).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it('warns about a concurrent move found only by the server and preserves payment settings', async () => {
      setupWeek('warn');
      const updatedAt = '2026-06-03T08:00:00.1234560Z';
      const payment = {
        contractorPaymentEnabled: true, contractorPaymentAmount: 700,
        contractorPaymentDueDate: '2026-06-10', contractorPaymentOnResult: false, contractorPaymentResultDelayDays: 0,
      };
      await renderJournal([createTask({ ...payment, dueAt: instant('2026-06-04T00:15'), updatedAt })], { initialView: 'calendar' });
      await waitForSlot('00:15');
      apiMock.updateTaskJournalItem.mockResolvedValueOnce(createTask({ calendarConflict: true }));
      drop('2026-06-01');
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
        'Задача перенесена, но у исполнителя есть пересечение по времени.', 'Календарь задач',
      ));
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledExactlyOnceWith(101, expect.objectContaining({
        ...payment, calendarChange: { operation: 'move', calendarView: true, conflictPolicy: 'warn', expectedUpdatedAt: updatedAt },
      }));
    });

    it('keeps the original deadline if the update fails after the availability check', async () => {
      setupWeek('block');
      const dueAt = instant('2026-06-04T00:15');
      await renderJournal([createTask({ dueAt })], { initialView: 'calendar' });
      await waitForSlot('00:15');
      apiMock.updateTaskJournalItem.mockRejectedValueOnce(new Error('409'));
      drop('2026-06-01');
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.any(String), 'Календарь задач'));
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
        expectedDueAt: dueAt, dueAt: instant('2026-06-01T00:15'),
        calendarChange: { operation: 'move', calendarView: true, conflictPolicy: 'block', expectedUpdatedAt: expect.any(String) },
      }));
      expect(within(screen.getByTestId('task-calendar-day-2026-06-04')).getByTestId('task-calendar-task-101')).toBeTruthy();
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it('cancels an in-flight calendar move when editing another author’s task becomes restricted', async () => {
      setupWeek('warn');
      authState.isAdmin = false;
      const task = createTask({ dueAt: instant('2026-06-04T00:15'), authorUserId: 8, assigneeUserId: 7, participants: [] });
      await renderJournal([task], { initialView: 'calendar', settings: {
        restrictExecutorEditing: false, restrictExecutorDeadlineChanges: false, executorDeadlineRestrictionApplies: false,
      } });
      await waitForSlot('00:15');
      const settings = await apiMock.getTaskJournalSettings();
      let resolveRead!: () => void;
      apiMock.getTaskJournalItems.mockClear().mockImplementationOnce(() => new Promise((resolve) => {
        resolveRead = () => resolve({ items: [], total: 0 });
      }));
      drop('2026-06-01');
      expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
      const signal = apiMock.getTaskJournalItems.mock.calls[0][1].signal;
      apiMock.getTaskJournalSettings.mockClear().mockResolvedValueOnce({ ...settings, restrictExecutorEditing: true });
      fireEvent(window, new CustomEvent(TASK_JOURNAL_REALTIME_EVENT, { detail: { settingsChanged: true } }));
      await waitFor(() => expect(apiMock.getTaskJournalSettings).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByTestId('task-calendar-task-101').draggable).toBe(false));
      expect(signal.aborted).toBe(true);
      resolveRead();
      await waitFor(() => expect(screen.queryByRole('button', { name: `Перенести задачу «${task.title}»` })).toBeNull());
      expect(screen.getByTestId('task-calendar-task-101').draggable).toBe(false);
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });

    it.each(['unmount', 'role change'])('ignores a second drop and aborts a pending availability read on %s', async (action) => {
      setupWeek('block');
      const journal = await renderJournal([createTask({ dueAt: instant('2026-06-04T00:15') })], { initialView: 'calendar' });
      await waitForSlot('00:15');
      let resolveRead!: () => void;
      apiMock.getTaskJournalItems.mockClear().mockImplementationOnce(() => new Promise((resolve) => {
        resolveRead = () => resolve({ items: [], total: 0 });
      }));
      drop('2026-06-01');
      drop('2026-06-02');
      expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
      const signal = apiMock.getTaskJournalItems.mock.calls[0][1].signal;
      if (action === 'unmount') journal.unmount();
      else fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
        detail: { source: 'realtime', reason: 'user-role-changed' },
      }));
      expect(signal.aborted).toBe(true);
      resolveRead();
      await Promise.resolve();
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    });
  });

  it('saves and applies the selected calendar load warning mode', async () => {
    await renderJournal([
      createTask({ dueAt: todayAt(9), plannedDurationMinutes: 60 }),
      createTask({ id: 102, title: 'Вторая задача', dueAt: todayAt(10), plannedDurationMinutes: 60 }),
      createTask({ id: 103, title: 'Третья задача', dueAt: todayAt(11), plannedDurationMinutes: 60 }),
    ], { initialView: 'calendar' });

    expect(screen.queryByText('Высокая загрузка')).toBeNull();

    fireEvent.click(screen.getByTestId('task-load-warning-strict'));

    await waitFor(() => {
      expect(screen.getByText('Высокая загрузка')).toBeTruthy();
      expect(JSON.parse(window.localStorage.getItem('pp.task_journal.filters.v1.user:7') ?? '{}')).toMatchObject({
        calendarLoadWarningMode: 'strict',
      });
    });
  });

  it('restores the saved relaxed calendar load warning mode', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all',
      viewMode: 'calendar',
      periodMode: 'week',
      calendarLoadWarningMode: 'relaxed',
    }));

    await renderJournal([
      createTask({ dueAt: todayAt(9), plannedDurationMinutes: 60 }),
      createTask({ id: 102, title: 'Вторая задача', dueAt: todayAt(10), plannedDurationMinutes: 60 }),
      createTask({ id: 103, title: 'Третья задача', dueAt: todayAt(11), plannedDurationMinutes: 60 }),
      createTask({ id: 104, title: 'Четвертая задача', dueAt: todayAt(12), plannedDurationMinutes: 60 }),
      createTask({ id: 105, title: 'Пятая задача', dueAt: todayAt(13), plannedDurationMinutes: 60 }),
    ], { waitForTitle: null });

    await waitFor(() => expect(screen.getByTestId('task-load-warning-relaxed').getAttribute('aria-pressed')).toBe('true'));
    expect(screen.queryByText('Высокая загрузка')).toBeNull();
    expect(screen.queryByText(/Есть риск конфликта/i)).toBeNull();
  });

  it('renders a weekly workload timeline with color legend', async () => {
    await renderJournal([
      createTask({ assigneeUserId: 7, assigneeName: 'Администратор' }),
      createTask({ id: 102, title: 'Закрытая задача', status: 'done', result: 'Готово', assigneeUserId: 7, assigneeName: 'Администратор' }),
    ]);

    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: /Нагрузка/i }));

    expect(screen.getByText('Календарь нагрузки')).toBeTruthy();
    expect(screen.getByText('Мои / выбранный исполнитель')).toBeTruthy();
    expect(screen.getByText('Выполненные/отмененные')).toBeTruthy();
    expect(await screen.findByTestId('task-timeline-task-101')).toBeTruthy();
    expect(await screen.findByTestId('task-timeline-task-102')).toBeTruthy();
  });

  it('keeps weekly workload separate for different employees with identical names', async () => {
    await renderJournal([
      createTask({ id: 101, title: 'Первая задача', assigneeUserId: 7, assigneeName: 'Иван Иванов', dueAt: todayAt(10), plannedDurationMinutes: 60, participants: [{ userId: 7, role: 'assignee', displayName: 'Иван Иванов', approvalStatus: 'pending' }] }),
      createTask({ id: 102, title: 'Вторая задача', assigneeUserId: 8, assigneeName: 'Иван Иванов', dueAt: todayAt(11), plannedDurationMinutes: 120, participants: [{ userId: 8, role: 'assignee', displayName: 'Иван Иванов', approvalStatus: 'pending' }] }),
    ], { initialView: 'timeline', waitForTitle: null });
    expect(await screen.findByText(/Иван Иванов \(№7\): активных 1/)).toBeTruthy();
    expect(screen.getByText(/Иван Иванов \(№8\): активных 1/)).toBeTruthy();
    expect(screen.queryByText(/Иван Иванов: активных 2/)).toBeNull();
  });

  it('reveals remaining employee workloads on demand', async () => {
    const tasks = Array.from({ length: 9 }, (_, index) => createTask({
      id: 201 + index, title: `Задача ${index + 1}`, dueAt: todayAt(10),
      assigneeUserId: 101 + index, assigneeName: `Исполнитель ${index + 1}`,
      participants: [{ userId: 101 + index, role: 'assignee', displayName: `Исполнитель ${index + 1}`, approvalStatus: 'pending' }],
    }));
    await renderJournal(tasks, { initialView: 'timeline', waitForTitle: null });
    const showMore = await screen.findByRole('button', { name: 'Ещё исполнителей: 1' });
    expect(showMore.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(showMore);
    expect(screen.getByText(/Исполнитель 9: активных 1/)).toBeTruthy();
    const showLess = screen.getByRole('button', { name: 'Показать меньше' });
    expect(showLess.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(showLess);
    expect(screen.queryByText(/Исполнитель 9: активных 1/)).toBeNull();
  });

  it('keeps overlapping workload timeline tasks wide enough to show text', async () => {
    const overlappingTasks = Array.from({ length: 6 }, (_, index) => createTask({
      id: 200 + index,
      title: `Пересекающаяся задача ${index + 1}`,
      dueAt: todayAt(13),
      plannedDurationMinutes: 60,
      assigneeUserId: 7,
      assigneeName: 'Администратор',
    }));

    await renderJournal(overlappingTasks, {
      initialView: 'timeline',
    });

    const bodyGrid = screen.getByTestId('task-timeline-body-grid') as HTMLElement;

    expect(bodyGrid.style.gridTemplateColumns).toContain('minmax(744px, 1fr)');
    expect(screen.getByTestId('task-timeline-task-200').className).toContain('min-w-[7.25rem]');
    expect(screen.getByText('Пересекающаяся задача 1')).toBeTruthy();
  });

  it('moves a task to another time slot in the workload timeline', async () => {
    await renderJournal([createTask({ dueAt: todayAt(11), plannedDurationMinutes: 60 })], { initialView: 'timeline' });

    const targetDay = screen.getByTestId(`task-timeline-day-${dateKey(new Date())}`);
    targetDay.getBoundingClientRect = vi.fn(() => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 832,
      right: 180,
      width: 180,
      height: 832,
      toJSON: () => ({}),
    }));
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(screen.getByTestId('task-timeline-task-101'), { dataTransfer });
    fireEvent.dragOver(targetDay, { dataTransfer, clientY: 96 });
    fireEvent.drop(targetDay, { dataTransfer, clientY: 96 });

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    const movedDueAt = new Date(payload.dueAt);
    expect(movedDueAt.getHours()).toBe(8);
    expect(movedDueAt.getMinutes()).toBe(0);
  });

  it('moves a timeline task to the selected local slot in the profile time zone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T13:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId'
        ? { key, value: 'Asia/Kamchatka' }
        : null
    ));
    const dueAt = fromTimeZoneDateTimeInput('2026-06-04T11:00', 'Asia/Kamchatka');

    await renderJournal([
      createTask({
        dueAt,
        plannedDurationMinutes: 60,
      }),
    ], { initialView: 'timeline' });

    const targetDay = await screen.findByTestId('task-timeline-day-2026-06-04');
    targetDay.getBoundingClientRect = vi.fn(() => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 832,
      right: 180,
      width: 180,
      height: 832,
      toJSON: () => ({}),
    }));
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(screen.getByTestId('task-timeline-task-101'), { dataTransfer });
    fireEvent.dragOver(targetDay, { dataTransfer, clientY: 96 });
    fireEvent.drop(targetDay, { dataTransfer, clientY: 96 });

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    const [, payload] = apiMock.updateTaskJournalItem.mock.calls[0];
    expect(payload.dueAt).toBe(fromTimeZoneDateTimeInput('2026-06-04T08:00', 'Asia/Kamchatka'));
    expect(getZonedParts(payload.dueAt, 'Asia/Kamchatka')).toMatchObject({
      year: 2026,
      month: 6,
      day: 4,
      hour: 8,
      minute: 0,
    });
  });
});
