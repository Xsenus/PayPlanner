import { setupTaskJournalTests, apiMock, toastMock, authState, permissionsState, todayAt, dateKey, dateAt, getSameWeekDateOutsideTodayForTest, createDataTransfer, createTask, renderJournal } from './TaskJournal.test-support';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fromTimeZoneDateTimeInput, getZonedParts, toTimeZoneDateKey } from '../../utils/timeZoneDate';
import { loadAllTaskJournalItems } from './loadAllTaskJournalItems';
import { TASK_JOURNAL_EVENT } from '../../utils/taskJournalStore';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { TASK_CALENDAR_VISIBILITY_SETTINGS_CHANGED } from '../../utils/calendarSettingsNavigation';
import { TaskJournal } from './TaskJournal';
import type { CaseCalendarEvent } from '../../types';

const fullCalendarPage = () => Array.from({ length: 200 }, (_, index) => createTask({ id: 101 + index }));

describe('TaskJournal', () => {
  setupTaskJournalTests();

  it.each([['calendar', 'list'], ['timeline', 'board']] as const)(
    'opens the %s entry independently of the saved %s journal view',
    async (initialView, savedView) => {
      const journalKey = 'pp.task_journal.filters.v1.user:7';
      const calendarKey = 'pp.task_journal.filters.v1.calendar.user:7';
      const journalFilters = JSON.stringify({ viewMode: savedView, assigneeFilter: '8' });
      window.localStorage.setItem(journalKey, journalFilters);
      const first = render(<TaskJournal initialView={initialView} calendarEntry />);
      const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
      expect(selector).toHaveProperty('value', 'all');
      expect(screen.getByTestId(`task-view-${initialView}`).getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(screen.getByTestId('task-view-list'));
      expect(JSON.parse(window.localStorage.getItem(calendarKey) ?? '{}')).toMatchObject({ viewMode: 'list' });
      first.unmount();

      render(<TaskJournal initialView={initialView} calendarEntry />);
      expect(await screen.findByLabelText('Календарь сотрудника или отдела')).toBeTruthy();
      expect(screen.getByTestId(`task-view-${initialView}`).getAttribute('aria-pressed')).toBe('true');
      expect(window.localStorage.getItem(journalKey)).toBe(journalFilters);
    },
  );

  it('keeps the admin calendar selection independent of the task list assignee', async () => {
    const storageKey = 'pp.task_journal.filters.v1.user:7';
    window.localStorage.setItem(storageKey, JSON.stringify({
      viewMode: 'calendar', assigneeFilter: '8', quickFilter: 'all', periodMode: 'all',
    }));
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const tasks = [createTask({ assigneeUserId: 7 }), createTask({ id: 102, title: 'Задача Анны', assigneeUserId: 8, assigneeName: 'Анна' })];
    const view = await renderJournal(tasks, { assignees, waitForTitle: null });
    const calendarLabel = 'Календарь сотрудника или отдела';
    await waitFor(() => expect(screen.getByLabelText(calendarLabel)).toHaveProperty('value', '8'));
    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}')).toMatchObject({ assigneeFilter: 'all', calendarEmployee: '8' });

    fireEvent.click(screen.getByTestId('task-view-list'));
    const listFilter = await screen.findByLabelText('Исполнитель');
    expect(listFilter).toHaveProperty('value', 'all');
    fireEvent.change(listFilter, { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('task-view-timeline'));
    expect(await screen.findByLabelText(calendarLabel)).toHaveProperty('value', '8');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8 }), expect.anything()));

    fireEvent.change(screen.getByLabelText(calendarLabel), { target: { value: 'department:2' } });
    fireEvent.click(screen.getByTestId('task-view-list'));
    expect(await screen.findByLabelText('Исполнитель')).toHaveProperty('value', '7');
    fireEvent.change(screen.getByLabelText('Исполнитель'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('task-view-calendar'));
    expect(await screen.findByLabelText(calendarLabel)).toHaveProperty('value', 'department:2');
    view.unmount();

    render(<TaskJournal />);
    expect(await screen.findByLabelText(calendarLabel)).toHaveProperty('value', 'department:2');
    fireEvent.click(screen.getByTestId('task-view-list'));
    expect(await screen.findByLabelText('Исполнитель')).toHaveProperty('value', 'all');
  });

  it.each(['assignedToMe', 'untriaged', 'overdue reminder'] as const)('keeps a selected department after opening %s in the journal', async (entry) => {
    const storageKey = 'pp.task_journal.filters.v1.user:7';
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const rows = [
      createTask({ assigneeUserId: 7, title: 'Задача офиса', participants: [] }),
      createTask({ id: 102, title: 'Задача Анны', assigneeUserId: 8, assigneeName: 'Анна', participants: [] }),
    ];
    const view = await renderJournal(rows, { initialView: 'calendar', assignees, waitForTitle: null });
    const calendarLabel = 'Календарь сотрудника или отдела';
    const selector = await screen.findByLabelText(calendarLabel);
    await within(selector).findByText('Юристы (отдел)');
    fireEvent.change(selector, { target: { value: 'department:2' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8 }), expect.anything()));

    if (entry === 'overdue reminder') {
      view.rerender(<TaskJournal initialView="calendar" overdueFilterSignal={1} />);
    } else {
      fireEvent.click(screen.getByTestId('task-view-list'));
      fireEvent.change(await screen.findByLabelText('Показывать задачи'), { target: { value: entry } });
    }
    const quickFilter = await screen.findByLabelText('Показывать задачи');
    expect(quickFilter).toHaveProperty('value', entry === 'overdue reminder' ? 'assignedToMe' : entry);
    if (entry === 'overdue reminder') expect(screen.getByLabelText('Статус')).toHaveProperty('value', 'overdue');
    expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').calendarDepartment).toMatchObject({ value: '2' });

    fireEvent.change(quickFilter, { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('task-view-timeline'));
    expect(await screen.findByLabelText(calendarLabel)).toHaveProperty('value', 'department:2');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8 }), expect.anything()));
  });

  it('rejects a calendar load when an empty page arrives before the reported total', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: fullCalendarPage(), page: 1, pageSize: 200, total: 201 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], page: 2, pageSize: 200, total: 201 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('неполную выборку');
  });

  it.each(['still-visible', 'lost-access', 'legacy-name'] as const)(
    'keeps the selected department scoped when calendar permissions change: %s',
    async (scenario) => {
      const legacy = scenario === 'legacy-name';
      const storageKey = 'pp.task_journal.filters.v1.user:7';
      const assignees = [
        { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис' },
        { id: 8, name: 'Анна', email: 'anna@example.test', departmentId: legacy ? null : 2, department: 'Юристы' },
        { id: 9, name: 'Мария', email: 'maria@example.test', departmentId: 3, department: 'Бухгалтерия' },
      ];
      const rows = assignees.map(assignee => createTask({
        id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
        assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
      }));
      const view = await renderJournal(rows, { initialView: 'calendar', periodMode: 'day', assignees, waitForTitle: null });
      const picker = await screen.findByLabelText('Календарь сотрудника или отдела');
      const departmentKey = legacy ? 'юристы' : '2';
      const option = 'department:' + (legacy ? 'name:' : '') + departmentKey;
      await waitFor(() => expect(picker.querySelector(`option[value="${option}"]`)).toBeTruthy());
      fireEvent.change(picker, { target: { value: option } });
      expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
      const before = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').calendarDepartment;
      const employeeParams = expect.objectContaining({ responsibleUserId: 8 });
      await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(employeeParams, expect.anything()));
      apiMock.getCaseCalendarEvents.mockClear();

      authState.isAdmin = false;
      authState.user = { ...authState.user, role: { id: 3 } };
      permissionsState.calendarViewScope = 'specific';
      permissionsState.calendarVisibleUserIds = scenario === 'lost-access' ? [9] : [8, 9];
      view.rerender(<TaskJournal initialView="calendar" />);

      if (scenario !== 'still-visible') {
        expect(await screen.findByText(legacy ? 'Права на календари изменились. Выберите отдел заново.'
          : 'Выбранный календарь недоступен. Выберите другой календарь.')).toBeTruthy();
        expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
        expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
        expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();
        if (!legacy) {
          fireEvent.click(screen.getByRole('button', { name: 'Показать все доступные календари' }));
          expect(await screen.findByTestId('task-calendar-task-109')).toBeTruthy();
          expect(picker).toHaveProperty('value', 'all');
          return;
        }
        expect(picker).toHaveProperty('value', 'unconfirmed-department');
        fireEvent.change(picker, { target: { value: option } });
      }

      expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
      expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
      expect(await screen.findByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', option);
      await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(employeeParams, expect.anything()));
      expect(apiMock.getCaseCalendarEvents.mock.calls.every(([params]) => params?.responsibleUserId === 8)).toBe(true);
      await waitFor(() => {
        const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').calendarDepartment;
        expect(saved).toMatchObject({ value: departmentKey, scope: expect.any(String) });
        expect(saved.scope).not.toBe(before.scope);
      });
    },
  );

  it('opens a chosen date for the employee, restores it on return and clears it on Today', async () => {
    vi.setSystemTime(new Date('2026-11-14T12:00:00Z'));
    const key = 'pp.task_journal.filters.v1.calendar.user:7';
    window.localStorage.setItem(key, JSON.stringify({
      viewMode: 'calendar', periodMode: 'day', calendarAnchor: '2026-11-20', calendarEmployee: '8',
    }));
    apiMock.getTaskJournalAssignees.mockResolvedValue([
      { id: 8, name: 'Анна', email: 'anna@example.com', department: 'Офис' },
    ]);
    const first = render(<TaskJournal initialView="calendar" calendarEntry />);
    expect(await screen.findByTestId('task-calendar-day-2026-11-20')).toBeTruthy();
    expect(screen.getByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', '8');
    const date = screen.getByLabelText('Перейти к дате календаря');
    expect(date).toHaveProperty('value', '2026-11-20');
    fireEvent.change(date, { target: { value: '2026-12-18' } });
    expect(await screen.findByTestId('task-calendar-day-2026-12-18')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Следующий период' }));
    expect(await screen.findByTestId('task-calendar-day-2026-12-19')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')).toMatchObject({ calendarAnchor: '2026-12-19' });
    first.unmount();

    render(<TaskJournal initialView="calendar" calendarEntry />);
    expect(await screen.findByTestId('task-calendar-day-2026-12-19')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8, from: '2026-12-19', to: '2026-12-19' }), expect.anything()));
    fireEvent.click(screen.getByTestId('task-view-timeline'));
    fireEvent.change(screen.getByLabelText('Перейти к дате календаря'), { target: { value: '2026-12-15' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8, from: '2026-12-14', to: '2026-12-20' }), expect.anything()));
    fireEvent.click(screen.getByTestId('task-view-calendar'));
    fireEvent.click(screen.getByRole('button', { name: 'Сегодня' }));
    expect(await screen.findByTestId('task-calendar-day-2026-11-14')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}').calendarAnchor).toBeUndefined();
  });

  it.each([
    { periodMode: 'week', selectedDay: '2026-11-19' },
    { periodMode: 'month', selectedDay: '2026-10-30' },
  ] as const)('restores the selected day in an employee calendar for $periodMode', async ({ periodMode, selectedDay }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
    const key = 'pp.task_journal.filters.v1.calendar.user:7';
    window.localStorage.setItem(key, JSON.stringify({ viewMode: 'calendar', periodMode, calendarEmployee: '8' }));
    apiMock.getTaskJournalItems.mockResolvedValue({ items: [], page: 1, pageSize: 200, total: 0 });
    apiMock.getTaskJournalAssignees.mockResolvedValue([
      { id: 8, name: 'Анна', email: 'anna@example.com', department: 'Офис' },
    ]);
    const dayLabel = (key: string) => {
      const date = new Date(`${key}T12:00:00`);
      return `Выбрать ${date.toLocaleDateString('ru-RU', { day: '2-digit', month: 'long', year: 'numeric' })}`.replace(/\s+/g, ' ');
    };
    const dayButton = async (day: string) => within(await screen.findByTestId('task-calendar-mobile-strip'))
      .getByRole('button', { name: dayLabel(day) });
    const first = render(<TaskJournal initialView="calendar" calendarEntry />);
    fireEvent.click(await dayButton(selectedDay));
    expect((await dayButton(selectedDay)).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Перейти к дате календаря')).toHaveProperty('value', '2026-11-16');
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')).toMatchObject({
      calendarAnchor: '2026-11-16', calendarSelectedDay: selectedDay, calendarEmployee: '8',
    });
    first.unmount();

    render(<TaskJournal initialView="calendar" calendarEntry />);
    const restored = await dayButton(selectedDay);
    expect(restored.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', '8');
    expect(screen.getByLabelText('Перейти к дате календаря')).toHaveProperty('value', '2026-11-16');

    fireEvent.click(screen.getByRole('button', { name: 'Сегодня' }));
    expect((await dayButton('2026-11-16')).getAttribute('aria-pressed')).toBe('true');
    const preferences = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    expect(preferences.calendarAnchor).toBeUndefined();
    expect(preferences.calendarSelectedDay).toBeUndefined();
  });

  it('rejects a changing total and stops paging an aborted calendar request', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: fullCalendarPage(), page: 1, pageSize: 200, total: 201 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [], page: 2, pageSize: 200, total: 200 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    apiMock.getTaskJournalItems.mockReset();
    const controller = new AbortController();
    apiMock.getTaskJournalItems.mockImplementationOnce(async () => {
      controller.abort();
      return { items: [createTask()], page: 1, pageSize: 200, total: 1 };
    });
    await expect(loadAllTaskJournalItems(undefined, false, true, 'dueAt', 'asc', false, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('uses the day selected in the monthly grid when opening a day or the workload week and exporting it', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      viewMode: 'calendar', periodMode: 'month', calendarAnchor: '2026-11-15', calendarEmployee: '8',
    }));
    const assignees = [{ id: 8, name: 'Анна', email: 'anna@example.com', timeZoneId: 'Asia/Novosibirsk' }];
    await renderJournal([], { initialView: 'calendar', waitForTitle: null, assignees });
    const date = screen.getByLabelText('Перейти к дате календаря');
    const employee = screen.getByLabelText('Календарь сотрудника или отдела');
    const firstDay = await screen.findByTestId('task-calendar-day-2026-11-24');
    fireEvent.click(within(firstDay).getAllByRole('button')[0]);
    expect(date).toHaveProperty('value', '2026-11-15');
    fireEvent.click(screen.getByTestId('task-period-day'));
    expect(date).toHaveProperty('value', '2026-11-24');
    expect(employee).toHaveProperty('value', '8');
    expect(screen.queryByTestId('task-calendar-day-2026-11-15')).toBeNull();

    fireEvent.click(screen.getByTestId('task-period-month'));
    const secondDay = await screen.findByTestId('task-calendar-day-2026-12-01');
    fireEvent.click(within(secondDay).getAllByRole('button')[0]);
    fireEvent.click(screen.getByTestId('task-view-timeline'));
    expect(date).toHaveProperty('value', '2026-12-01');
    expect(employee).toHaveProperty('value', '8');
    expect(await screen.findByTestId('task-timeline-day-2026-12-01')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-11-30', to: '2026-12-06', responsibleUserId: 8 }), expect.anything()));
    const toolbar = within(screen.getByRole('button', { name: 'CSV' }).parentElement!);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(toolbar.getByRole('button', { name: 'ICS' }));
      expect(apiMock.downloadTaskJournalCalendar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        from: '2026-11-29T17:00:00.000Z', to: '2026-12-06T16:59:59.999Z', assigneeUserIds: [8],
      }), { signal: expect.any(AbortSignal) });
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
    } finally {
      click.mockRestore();
    }
  });

  it('rejects repeated task IDs across calendar pages instead of counting them twice', async () => {
    const items = fullCalendarPage();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items, page: 1, pageSize: 200, total: 201 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [items[0]], page: 2, pageSize: 200, total: 201 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('повторилась');
  });

  it('rejects a growing total and duplicate IDs on a single calendar page', async () => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: fullCalendarPage(), page: 1, pageSize: 200, total: 201 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 301 })], page: 2, pageSize: 200, total: 202 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('изменилась');
    apiMock.getTaskJournalItems.mockReset();
    const task = createTask({ id: 101 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [task, task], page: 1, pageSize: 200, total: 2 });
    await expect(loadAllTaskJournalItems()).rejects.toThrow('повторилась');
  });

  it('loads distinct tasks across all calendar pages in order', async () => {
    const items = fullCalendarPage();
    const last = createTask({ id: 301 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items, page: 1, pageSize: 200, total: 201 });
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [last], page: 2, pageSize: 200, total: 201 });
    const result = await loadAllTaskJournalItems();
    expect(result.map((task) => task.id)).toEqual([...items.map(task => task.id), last.id]);
  });

  it.each([
    [{ page: 2 }, 'неподходящую страницу'],
    [{ pageSize: 100 }, 'неподходящую страницу'],
    [{ total: -1 }, 'неподходящую страницу'],
    [{ total: 0 }, 'неполную выборку'],
    [{ total: 2 }, 'неполную выборку'],
  ] as const)('rejects task rows that conflict with their page metadata: %j', async (metadata, message) => {
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask()], page: 1, pageSize: 200, total: 1, ...metadata });
    await expect(loadAllTaskJournalItems()).rejects.toThrow(message);
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('warns when a calendar refresh returns an incomplete page and clears the warning on retry', async () => {
    await renderJournal([createTask({ id: 101, title: 'Прежняя задача' })], { initialView: 'calendar', waitForTitle: null });
    await screen.findByTestId('task-calendar-task-101');
    apiMock.getTaskJournalItems.mockReset();
    apiMock.getTaskJournalItems.mockResolvedValueOnce({ items: [createTask({ id: 102, title: 'Частичная задача' })], page: 1, pageSize: 200, total: 2 });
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

  it('can open directly in calendar mode from the journal submenu', async () => {
    await renderJournal([createTask()], { initialView: 'calendar' });

    expect(screen.getByText('Календарь задач')).toBeTruthy();
    expect(screen.getByText('Загрузка за день')).toBeTruthy();
  });

  it('reloads task rows and staff with calendar visibility when switching from the journal to workload', async () => {
    authState.isAdmin = false;
    await renderJournal([createTask()], { waitForTitle: null });
    await screen.findByText('Тестовая задача');
    apiMock.getTaskJournalItems.mockClear();
    apiMock.getTaskJournalAssignees.mockClear();
    let finish!: (page: { items: ReturnType<typeof createTask>[]; page: number; pageSize: number; total: number }) => void;
    apiMock.getTaskJournalItems.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));

    fireEvent.click(screen.getByRole('button', { name: 'Нагрузка' }));
    expect(screen.queryByTestId('task-timeline-task-101')).toBeNull();
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledWith(
      expect.objectContaining({ calendarView: true }), expect.anything());
    expect(apiMock.getTaskJournalAssignees).toHaveBeenCalledWith(
      { calendarView: true }, expect.anything());
    expect(screen.queryByText('На неделе задач нет')).toBeNull();

    await act(async () => {
      finish({ items: [createTask({ id: 102 })], page: 1, pageSize: 200, total: 1 });
    });
    expect(await screen.findByTestId('task-timeline-task-102')).toBeTruthy();
    expect(screen.queryByTestId('task-timeline-task-101')).toBeNull();
  });

  it('keeps the journal available when a role cannot open either calendar view', async () => {
    authState.isAdmin = false;
    permissionsState.calendarCanView = false;
    await renderJournal([createTask()], { waitForTitle: null });
    await screen.findByText('Тестовая задача');
    apiMock.getTaskJournalItems.mockClear();
    apiMock.getCaseCalendarEvents.mockClear();

    for (const name of ['Нагрузка', 'Календарь']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByText('Календарь недоступен для вашей роли.')).toBeTruthy();
      expect(screen.queryByTestId('task-calendar-task-101')).toBeNull();
      expect(screen.queryByTestId('task-timeline-task-101')).toBeNull();
      expect(screen.getByRole('button', { name: 'ICS' })).toHaveProperty('disabled', true);
    }
    expect(apiMock.getTaskJournalItems).not.toHaveBeenCalled();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Список' }));
    expect(await screen.findByText('Тестовая задача')).toBeTruthy();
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

  it.each(['calendar', 'timeline'] as const)('prefills a confirmed employee when creating from the %s date', async initialView => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-16T01:00:00Z'));
    await renderJournal([], { initialView, waitForTitle: null, assignees: [
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 24, department: 'Офис', timeZoneId: 'Asia/Kamchatka' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 24, department: 'Офис' },
    ] });
    const select = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(select).findByText('Анна');
    fireEvent.change(select, { target: { value: '8' } });
    const [create] = await screen.findAllByRole('button', { name: 'Создать задачу для сотрудника Анна' });
    fireEvent.click(create);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать общую внутреннюю задачу без клиента' }));
    expect(await screen.findByTestId('task-assignee-select')).toHaveProperty('value', '8');
    const dueInput = document.querySelector('input[type="datetime-local"]') as HTMLInputElement;
    expect(dueInput.value).toMatch(/T09:00$/);
    const dueAt = fromTimeZoneDateTimeInput(dueInput.value, 'Asia/Kamchatka');
    expect(apiMock.createTaskJournalItem).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('task-title-input'), { target: { value: 'Работа на выбранную дату' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Создать задачу' }).at(-1)!);
    await waitFor(() => expect(apiMock.createTaskJournalItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      assigneeUserId: 8, dueAt, title: 'Работа на выбранную дату',
    })));
    expect(screen.getByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', '8');
  });

  it('moves a task to another calendar day by drag and drop', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-03T12:00:00Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'UTC' } : null);
    const original = createTask({ dueAt: '2026-06-03T11:00:00Z' });
    await renderJournal([original], { initialView: 'calendar' });

    fireEvent.click(screen.getByRole('button', { name: 'Неделя' }));
    const task = await screen.findByTestId('task-calendar-task-101');
    const targetDay = screen.getByTestId('task-calendar-day-2026-06-04');
    const dataTransfer = createDataTransfer();

    fireEvent.dragStart(task, { dataTransfer });
    fireEvent.dragOver(targetDay, { dataTransfer });
    fireEvent.drop(targetDay, { dataTransfer });

    await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
    expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({
      clientId: 10,
      title: 'Тестовая задача',
      dueAt: '2026-06-04T11:00:00.000Z',
      completionSnapshot: { wasCompleted: false, result: original.result },
    }));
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
    }), { signal: expect.any(AbortSignal) }));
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
      calendarTimeZoneId: 'Asia/Kamchatka',
    }), { signal: expect.any(AbortSignal) }));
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
    }), { signal: expect.any(AbortSignal) }));
  });

  it('keeps all-day case deadlines on their calendar date while converting timed events', async () => {
    const deadline: CaseCalendarEvent = {
      id: 'procedural-deadline:1', kind: 'procedural-deadline', sourceType: 'motion', title: 'Срок на весь день',
      startAt: '2026-06-04T00:00:00', endAt: '2026-06-05T00:00:00', allDay: true,
      clientCaseId: 100, caseTitle: 'Дело', responsibleUserId: 8, responsibleName: 'Сотрудник',
      status: 'planned', priority: 'normal', isOverdue: false, isWarning: false,
    };
    apiMock.getCaseCalendarEvents.mockImplementation(async ({ responsibleUserId } = {}) => responsibleUserId === 8 ? [
      deadline,
      { ...deadline, id: 'court:2', kind: 'court', title: 'Заседание по времени', allDay: false,
        startAt: '2026-06-04T15:30:00Z', endAt: '2026-06-04T16:30:00Z' },
    ] : []);
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', timeZoneId: 'Europe/Moscow' },
      { id: 8, name: 'Сотрудник', email: 'assignee@example.com', timeZoneId: 'Asia/Kamchatka' },
    ];
    await renderJournal([], { initialView: 'calendar', assignees, waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Сотрудник');
    fireEvent.change(screen.getByLabelText('Перейти к дате календаря'), { target: { value: '2026-06-04' } });
    fireEvent.change(selector, { target: { value: '8' } });
    const allDay = await screen.findByText('Срок на весь день');
    const timed = screen.getByText('Заседание по времени');
    expect(allDay.closest('article')?.textContent).toMatch(/04 июня 2026/);
    expect(timed.closest('article')?.textContent).toMatch(/05 июня 2026.*03:30/);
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
    }), { signal: expect.any(AbortSignal) }));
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
        authorUserId: 9,
        authorName: 'Другой отдел',
        participants: [
          { userId: 9, role: 'assignee', displayName: 'Другой отдел', approvalStatus: 'pending' },
        ],
      }),
    ], {
      initialView: 'calendar',
      assignees: [
        { id: 7, name: 'Секретарь', email: 'secretary@example.com', departmentId: 1, department: 'Офис' },
        { id: 8, name: 'Сотрудник отдела', email: 'team@example.com', departmentId: 1, department: 'Офис' },
        { id: 9, name: 'Другой отдел', email: 'other@example.com', departmentId: 2, department: 'Офис' },
      ],
      waitForTitle: null,
    });

    await waitFor(() => expect(screen.getByTestId('task-calendar-task-101')).toBeTruthy());
    expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
    expect(within(screen.getByLabelText('Календарь сотрудника или отдела')).queryByText('Другой отдел')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledWith(expect.objectContaining({
      responsibleUserId: 8,
    }), { signal: expect.any(AbortSignal) }));

    fireEvent.change(screen.getByLabelText('Календарь сотрудника или отдела'), { target: { value: 'all' } });
    const departmentParams = expect.objectContaining({ responsibleUserId: undefined, responsibleUserIds: [7, 8] });
    const requestOptions = { signal: expect.any(AbortSignal) };
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(departmentParams, requestOptions));
    expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();

    const caseCalendar = within(screen.getByRole('heading', { name: 'Календарь дел' }).closest('section')!);
    const exportButton = caseCalendar.getByRole('button', { name: 'ICS' });
    await waitFor(() => expect(exportButton).toHaveProperty('disabled', false));
    fireEvent.click(exportButton);
    await waitFor(() => expect(apiMock.downloadCaseCalendarIcs).toHaveBeenCalledWith(expect.objectContaining({
      responsibleUserId: undefined, responsibleUserIds: [7, 8], expectedVersion: 'A'.repeat(64),
    }), requestOptions));
  });

  it('waits for the verified department roster before showing and exporting all available calendars', async () => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Секретарь', email: 'secretary@example.com', department: 'Офис' };
    permissionsState.calendarViewScope = 'department';
    const assignees = [
      { id: 7, name: 'Секретарь', email: 'secretary@example.com', department: 'Офис' },
      { id: 8, name: 'Сотрудник отдела', email: 'team@example.com', department: 'Офис' },
    ];
    let rejectRoster!: (reason: Error) => void;
    apiMock.getTaskJournalAssignees.mockReturnValueOnce(new Promise((_, reject) => { rejectRoster = reject; }));
    await renderJournal([createTask({
      id: 101, title: 'Задача отдела', assigneeUserId: 8, assigneeName: 'Сотрудник отдела', dueAt: todayAt(11),
    })], { initialView: 'calendar', assignees, waitForTitle: null });
    await screen.findByText('Проверяем список сотрудников отдела…');
    const csv = screen.getByRole('button', { name: 'CSV' });
    const ics = within(csv.parentElement!).getByRole('button', { name: 'ICS' });
    expect(csv).toHaveProperty('disabled', true);
    expect(ics).toHaveProperty('disabled', true);
    expect(screen.queryByTestId('task-calendar-task-101')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();
    await act(async () => rejectRoster(new Error('HTTP 503')));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку календарей' }));
    expect(await screen.findByTestId('task-calendar-task-101')).toBeTruthy();
    await waitFor(() => expect(csv).toHaveProperty('disabled', false));
    expect(ics).toHaveProperty('disabled', false);
    const departmentParams = expect.objectContaining({ responsibleUserIds: [7, 8] });
    const requestOptions = { signal: expect.any(AbortSignal) };
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledExactlyOnceWith(departmentParams, requestOptions);
  });

  it('lets an administrator select a department or an individual calendar', async () => {
    permissionsState.calendarViewScope = 'own';
    window.localStorage.setItem('pp.task_journal.filters_panel.v1.user:7', 'collapsed');
    let rejectRoster!: (error: Error) => void;
    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise((_, reject) => { rejectRoster = reject; }));
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', department: 'Офис' },
      { id: 9, name: 'Анна', email: 'other-anna@example.com', departmentId: 2, department: 'Юристы' },
    ];
    await renderJournal(assignees.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    })), { initialView: 'calendar', assignees, waitForTitle: null });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    const filtersToggle = screen.getByTestId('task-filters-toggle');
    const picker = screen.getByRole('combobox', {
      name: /^Календарь сотрудника или отдела/,
      description: 'Загружаем список сотрудников и отделов…',
    });
    expect(within(filter).queryByText('Анна (Офис)')).toBeNull();
    await act(async () => rejectRoster(new Error('HTTP 503')));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку календарей' }));
    expect(await within(filter).findByText('Анна (Офис)')).toBeTruthy();
    expect(picker.getAttribute('aria-describedby')).toBeNull();
    expect(within(filter).getByText('Анна (Юристы)')).toBeTruthy();
    expect(within(filter).getAllByText('Офис (отдел)')).toHaveLength(1);
    expect(filtersToggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(filtersToggle.getAttribute('aria-controls')!)?.contains(filter)).toBe(false);
    await screen.findByTestId('task-calendar-task-109');
    fireEvent.change(filter, { target: { value: 'department:1' } });
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(screen.getByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8] }), { signal: expect.any(AbortSignal) }));

    fireEvent.click(screen.getByRole('combobox', { name: /^Календарь сотрудника или отдела/ }));
    const search = await screen.findByPlaceholderText('Имя, отдел, № сотрудника или «отдел №…»');
    fireEvent.change(search, { target: { value: 'Офис Администратор' } });
    expect(screen.getByRole('option', { name: 'Администратор' })).toBeTruthy();
    fireEvent.change(search, { target: { value: '№9' } });
    expect(within(screen.getByRole('listbox', { name: 'Календарь сотрудника или отдела' })).getAllByRole('option'))
      .toHaveLength(1);
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Календарь сотрудника или отдела' })).getByRole('option', { name: 'Анна (Юристы)' }));
    expect(await screen.findByTestId('task-calendar-task-109')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(apiMock.getCaseCalendarEvents.mock.lastCall?.[0]).toEqual(expect.objectContaining({ responsibleUserId: 9 }));
    expect(apiMock.getCaseCalendarEvents.mock.lastCall?.[0]).not.toHaveProperty('responsibleUserIds');
  });

  it('keeps departments with the same name separate from employees without a department ID', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', department: 'Офис' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 2, department: 'Офис' },
    ];
    await renderJournal(assignees.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    })), { initialView: 'calendar', assignees, waitForTitle: null });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(filter).findByText('Офис · №1 (отдел)');
    expect(within(filter).getByText('Офис · №2 (отдел)')).toBeTruthy();
    expect(within(filter).getByText('Офис · без номера отдела (отдел)')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /^Календарь сотрудника или отдела/ }));
    fireEvent.change(await screen.findByPlaceholderText('Имя, отдел, № сотрудника или «отдел №…»'), {
      target: { value: 'отдел №2' },
    });
    const matches = within(screen.getByRole('listbox', { name: 'Календарь сотрудника или отдела' })).getAllByRole('option');
    expect(matches).toHaveLength(1);
    expect(matches[0].textContent).toContain('Офис · №2 (отдел)');
    fireEvent.click(matches[0]);
    expect(await screen.findByTestId('task-calendar-task-109')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-107')).toBeNull();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 9 }), { signal: expect.any(AbortSignal) }));
    fireEvent.change(filter, { target: { value: 'department:name:офис' } });
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8 }), { signal: expect.any(AbortSignal) }));
  });

  it('keeps employees with a department ID in the group even without a stored department name', async () => {
    const staff = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 2, department: '' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 2, department: 'Юристы' },
      { id: 10, name: 'Мария', email: 'maria@example.com', departmentId: 3, department: null },
    ];
    await renderJournal(staff.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    })), { initialView: 'calendar', assignees: staff, waitForTitle: null });
    const picker = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(picker).findByText('Юристы (отдел)');
    expect(within(picker).getByText('Отдел №3 (отдел)')).toBeTruthy();
    fireEvent.change(picker, { target: { value: 'department:2' } });
    expect(await screen.findByText('Сотрудники в календаре (2)')).toBeTruthy();
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.getByTestId('task-calendar-task-109')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-110')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [8, 9] }), { signal: expect.any(AbortSignal) }));

    fireEvent.change(picker, { target: { value: 'department:3' } });
    expect(await screen.findByTestId('task-calendar-task-110')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 10 }), { signal: expect.any(AbortSignal) }));
  });

  it('separates a department name made of digits from a different department with that ID', async () => {
    const storageKey = 'pp.task_journal.filters.v1.user:7';
    const staff = [
      { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 2, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.test', department: '2' },
    ];
    const tasks = staff.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    }));
    window.localStorage.setItem(storageKey, JSON.stringify({
      viewMode: 'calendar', calendarDepartment: { scope: JSON.stringify([7, null, 'all', true, []]), value: '2' },
    }));
    const view = await renderJournal(tasks, { initialView: 'calendar', assignees: staff, waitForTitle: null });
    const picker = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(picker).findByText('2 (отдел)');
    expect(within(picker).getByText('Офис (отдел)')).toBeTruthy();
    expect(await screen.findByText('Прежний выбор отдела неоднозначен. Выберите отдел заново.')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-107')).toBeNull();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();

    fireEvent.change(picker, { target: { value: 'department:2' } });
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 7 }), expect.anything()));
    view.unmount();

    render(<TaskJournal />);
    const reopenedPicker = await screen.findByLabelText('Календарь сотрудника или отдела');
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(reopenedPicker).toHaveProperty('value', 'department:2');
    fireEvent.change(reopenedPicker, { target: { value: 'department:name:2' } });
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-107')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 8 }), expect.anything()));
  });

  it('keeps the selected department and refreshes its members before showing calendar tasks and case events', async () => {
    const admin = { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' };
    const colleague = { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' };
    const assignees = [admin, colleague];
    const rows = assignees.map(assignee => createTask({
      id: 100 + assignee.id, title: assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    }));
    await renderJournal(rows, { initialView: 'calendar', assignees, waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    fireEvent.change(selector, { target: { value: 'department:1' } });
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8] }), expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: 'Сотрудники в календаре (2)' }));
    expect(within(screen.getByRole('list', { name: 'Состав отдела' })).getByRole('button', { name: /Открыть календарь: Анна/ })).toBeTruthy();
    const reads = apiMock.getCaseCalendarEvents.mock.calls.length;

    let resolveRoster!: (items: typeof assignees) => void;
    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
    const refresh = screen.getByRole('button', { name: 'Обновить список календарей' });
    fireEvent.click(refresh);
    expect(refresh).toHaveProperty('disabled', true);
    expect(screen.getByText('Проверяем доступ к выбранному календарю…')).toBeTruthy();
    expect(selector).toHaveProperty('value', 'department:1');
    expect(within(selector).getByText('Выбранный отдел')).toBeTruthy();
    expect(within(selector).queryByText('Офис (отдел)')).toBeNull();
    expect(within(selector).queryByText(/Анна/)).toBeNull();
    const caseCalendar = within(screen.getByRole('region', { name: 'Календарь дел' }));
    expect(caseCalendar.getByText('Сроки и судебные события появятся после проверки выбранного календаря.')).toBeTruthy();
    expect(caseCalendar.queryByText('На выбранный период сроков и судебных событий нет.')).toBeNull();
    expect(caseCalendar.queryByRole('button', { name: 'ICS' })).toBeNull();
    expect(screen.queryByText('Сотрудники в календаре (2)')).toBeNull();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledTimes(reads);
    expect(screen.queryByText('На выбранный период задач нет')).toBeNull();
    expect(screen.queryByTestId('task-calendar-layout')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Нагрузка' }));
    expect(screen.queryByText('На неделе задач нет')).toBeNull();
    expect(screen.queryByTestId('task-timeline-header-grid')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Календарь' }));

    await act(async () => resolveRoster([admin, { ...colleague, departmentId: 2, department: 'Юристы' }]));
    expect(selector).toHaveProperty('value', 'department:1');
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(within(selector).getByText('Юристы (отдел)')).toBeTruthy();
    expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 7 }), expect.anything());
    expect(refresh).toHaveProperty('disabled', false);
    expect(caseCalendar.queryByText('Сроки и судебные события появятся после проверки выбранного календаря.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Сотрудники в календаре (1)' }).getAttribute('aria-expanded')).toBe('true');
    const currentMembers = screen.getByRole('list', { name: 'Состав отдела' });
    expect(within(currentMembers).queryByText('Анна')).toBeNull();
    fireEvent.click(within(currentMembers).getByRole('button', { name: /Открыть календарь: Администратор/ }));
    expect(selector).toHaveProperty('value', '7');
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Календарь сотрудника или отдела/ }));
    expect(screen.queryByText('Сотрудники в календаре (1)')).toBeNull();
    const backToOffice = screen.getByRole('button', { name: 'Вернуться к отделу «Офис»' });
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();

    apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('HTTP 503'));
    fireEvent.click(refresh);
    expect(await screen.findByText('Не удалось загрузить список календарей сотрудников и отделов.')).toBeTruthy();
    expect(selector).toHaveProperty('value', '7');
    expect(within(selector).getByText('Выбранный сотрудник')).toBeTruthy();
    expect(within(selector).queryByText(/Администратор/)).toBeNull();
    expect(within(selector).queryByText('Офис (отдел)')).toBeNull();

    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку календарей' }));
    expect(screen.queryByRole('button', { name: 'Вернуться к отделу «Офис»' })).toBeNull();
    await act(async () => resolveRoster([admin, colleague]));
    expect(backToOffice.isConnected).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуться к отделу «Офис»' }));
    expect(selector).toHaveProperty('value', 'department:1');
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Календарь сотрудника или отдела/ }));
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8] }), expect.anything()));
    expect(screen.getByRole('button', { name: 'Сотрудники в календаре (2)' }).getAttribute('aria-expanded')).toBe('true');
    expect(within(screen.getByRole('list', { name: 'Состав отдела' })).getByRole('button', { name: /Открыть календарь: Анна/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Вернуться к отделу «Офис»' })).toBeNull();
    fireEvent.change(selector, { target: { value: 'all' } });
    fireEvent.change(selector, { target: { value: 'department:1' } });
    expect(screen.getByRole('button', { name: 'Сотрудники в календаре (2)' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Состав отдела' })).toBeNull();
  });

  it('reloads tasks when the roster changes under the same department permission', async () => {
    authState.isAdmin = false;
    authState.user = { ...authState.user, role: { id: 3 }, departmentId: 1, department: 'Офис' };
    permissionsState.calendarViewScope = 'department';
    const actor = { id: 7, name: 'Текущий сотрудник', email: 'current@example.test', departmentId: 1, department: 'Офис' };
    const former = { ...actor, id: 8, name: 'Анна', email: 'anna@example.test' };
    const joined = { ...actor, id: 9, name: 'Мария', email: 'maria@example.test' };
    const formerTask = createTask({ id: 108, title: 'Задача Анны', assigneeUserId: 8, assigneeName: 'Анна', participants: [], dueAt: todayAt(11) });
    const joinedTask = createTask({ ...formerTask, id: 109, title: 'Задача Марии', assigneeUserId: 9, assigneeName: 'Мария' });
    await renderJournal([formerTask], { initialView: 'calendar', periodMode: 'day', assignees: [actor, former], waitForTitle: null });
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();

    const reads = apiMock.getTaskJournalItems.mock.calls.length;
    let finishTaskRead!: () => void;
    apiMock.getTaskJournalItems.mockImplementationOnce(() => new Promise(resolve => {
      finishTaskRead = () => resolve({ items: [joinedTask], total: 1, page: 1, pageSize: 200 });
    }));
    apiMock.getTaskJournalAssignees.mockResolvedValue([actor, joined]);
    const refresh = screen.getByRole('button', { name: 'Обновить список календарей' });
    fireEvent.click(refresh);

    await waitFor(() => expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(reads + 1));
    expect(apiMock.getTaskJournalItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ calendarView: true, page: 1 }), expect.anything());
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    await act(async () => finishTaskRead());
    expect(await screen.findByTestId('task-calendar-task-109')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();

    apiMock.getTaskJournalAssignees.mockResolvedValue([joined, actor]);
    await act(async () => fireEvent.click(refresh));
    expect(apiMock.getTaskJournalItems).toHaveBeenCalledTimes(reads + 1);
    expect(screen.getByTestId('task-calendar-task-109')).toBeTruthy();
  });

  it.each([
    { reason: 'reconnected' },
    { reason: 'user-role-changed' },
    { reason: 'role-permissions-changed' },
    { reason: 'created', notificationType: 'calendarAccessChanged' },
  ])('refreshes the selected department roster after a realtime calendar access event (%j)', async detail => {
    const admin = { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис' };
    const former = { ...admin, id: 8, name: 'Анна', email: 'anna@example.test' };
    const joined = { ...admin, id: 9, name: 'Мария', email: 'maria@example.test' };
    await renderJournal([createTask()], { initialView: 'calendar', assignees: [admin, former], waitForTitle: null });
    const select = await screen.findByLabelText('Календарь сотрудника или отдела');
    await waitFor(() => expect(within(select).getByText('Офис (отдел)')).toBeTruthy());
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Сотрудники в календаре (2)' }));
    expect(within(screen.getByRole('list', { name: 'Состав отдела' })).getByText('Анна')).toBeTruthy();

    const reads = apiMock.getTaskJournalAssignees.mock.calls.length;
    let resolveRoster!: (rows: typeof admin[]) => void;
    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
    act(() => window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT,
      { detail: { source: 'realtime', reason: 'created', notificationType: 'taskCommented' } })));
    expect(apiMock.getTaskJournalAssignees).toHaveBeenCalledTimes(reads);
    act(() => window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', ...detail } })));
    await waitFor(() => expect(apiMock.getTaskJournalAssignees).toHaveBeenCalledTimes(reads + 1));
    expect(screen.queryByRole('list', { name: 'Состав отдела' })).toBeNull();
    expect(select).toHaveProperty('value', 'department:1');

    await act(async () => resolveRoster([admin, joined]));
    const roster = await screen.findByRole('list', { name: 'Состав отдела' });
    expect(within(roster).getByText('Мария')).toBeTruthy();
    expect(within(roster).queryByText('Анна')).toBeNull();
    expect(select).toHaveProperty('value', 'department:1');
  });

  it.each(['roster', 'picker'] as const)('restores the parent department and its expanded roster after reopening the calendar from the %s', async entry => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
    ];
    const options = { initialView: 'calendar', assignees, waitForTitle: null } as const;
    const first = await renderJournal([createTask()], options);
    const label = 'Календарь сотрудника или отдела';
    const select = await screen.findByLabelText(label);
    await waitFor(() => expect(within(select).getByText('Офис (отдел)')).toBeTruthy());
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Сотрудники в календаре (2)' }));
    if (entry === 'picker') fireEvent.change(select, { target: { value: '8' } });
    else fireEvent.click(within(screen.getByRole('list', { name: 'Состав отдела' }))
      .getByRole('button', { name: 'Открыть календарь: Анна' }));
    expect(select).toHaveProperty('value', '8');
    first.unmount();

    await renderJournal([createTask()], options);
    const back = await screen.findByRole('button', { name: 'Вернуться к отделу «Офис»' });
    const reopened = screen.getByLabelText(label);
    expect(reopened).toHaveProperty('value', '8');
    fireEvent.click(back);
    expect(reopened).toHaveProperty('value', 'department:1');
    expect(screen.getByRole('button', { name: 'Сотрудники в календаре (2)', expanded: true })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Состав отдела' })).getByText('Анна')).toBeTruthy();
  });

  it('keeps the return to the department while switching among its employees and clears it when leaving the department', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.test', departmentId: 1, department: 'Офис' },
      { id: 9, name: 'Мария', email: 'maria@example.test', departmentId: 2, department: 'Бухгалтерия' },
    ];
    await renderJournal([createTask()], { initialView: 'calendar', assignees, waitForTitle: null });
    const select = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(select).findByText('Офис (отдел)');
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Сотрудники в календаре (2)' }));
    fireEvent.click(within(screen.getByRole('list', { name: 'Состав отдела' }))
      .getByRole('button', { name: 'Открыть календарь: Анна' }));
    const back = 'Вернуться к отделу «Офис»';
    expect(screen.getByRole('button', { name: back })).toBeTruthy();
    fireEvent.change(select, { target: { value: '7' } });
    expect(select).toHaveProperty('value', '7');
    expect(screen.getByRole('button', { name: back })).toBeTruthy();
    fireEvent.change(select, { target: { value: '9' } });
    expect(select).toHaveProperty('value', '9');
    expect(screen.queryByRole('button', { name: back })).toBeNull();
    fireEvent.change(select, { target: { value: '8' } });
    expect(screen.queryByRole('button', { name: back })).toBeNull();
  });

  it('moves between current department members without changing the selected calendar date', async () => {
    const first = { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис' };
    const second = { ...first, id: 8, name: 'Анна', email: 'anna@example.test' };
    const third = { ...first, id: 9, name: 'Борис', email: 'boris@example.test' };
    const other = { ...first, id: 10, name: 'Мария', departmentId: 2, department: 'Бухгалтерия' };
    await renderJournal([createTask()], { initialView: 'calendar', assignees: [first, second, third, other], waitForTitle: null });
    const select = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(select).findByText('Офис (отдел)');
    const date = screen.getByLabelText('Перейти к дате календаря');
    fireEvent.change(date, { target: { value: '2026-11-21' } });
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.change(select, { target: { value: '8' } });
    const group = () => within(screen.getByRole('group', { name: 'Календари сотрудников отдела' }));
    expect(group().getByRole('button', { name: 'Предыдущий сотрудник: Администратор' })).toBeTruthy();
    fireEvent.click(group().getByRole('button', { name: 'Следующий сотрудник: Борис' }));
    expect(select).toHaveProperty('value', '9');
    expect(date).toHaveProperty('value', '2026-11-21');
    expect(group().getByRole('button', { name: 'Следующий сотрудник' })).toHaveProperty('disabled', true);
    fireEvent.click(group().getByRole('button', { name: 'Предыдущий сотрудник: Анна' }));
    expect(select).toHaveProperty('value', '8');
    apiMock.getTaskJournalAssignees.mockResolvedValueOnce([first, second,
      { ...third, departmentId: 2, department: 'Бухгалтерия' }, other]);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список календарей' }));
    await waitFor(() => expect(group().getByRole('button', { name: 'Следующий сотрудник' })).toHaveProperty('disabled', true));
    expect(group().queryByRole('button', { name: /Борис|Мария/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к отделу «Офис»' }));
    expect(select).toHaveProperty('value', 'department:1');
    expect(date).toHaveProperty('value', '2026-11-21');
  });

  it('keeps the open day in the department when switching to an employee whose local date differs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-20T15:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Europe/Moscow' } : null);
    const moscow = { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис',
      timeZoneId: 'Europe/Moscow' };
    const kamchatka = { ...moscow, id: 8, name: 'Анна', email: 'anna@example.test', timeZoneId: 'Asia/Kamchatka' };
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ viewMode: 'calendar', periodMode: 'day' }));

    await renderJournal([createTask()], { initialView: 'calendar', assignees: [moscow, kamchatka], waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    const date = screen.getByLabelText('Перейти к дате календаря');
    await waitFor(() => expect(date).toHaveProperty('value', '2026-11-20'));
    fireEvent.change(selector, { target: { value: 'department:1' } });
    fireEvent.change(selector, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Следующий сотрудник: Анна' }));

    expect(selector).toHaveProperty('value', '8');
    expect(date).toHaveProperty('value', '2026-11-20');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 8, calendarTimeZoneId: 'Asia/Kamchatka', from: '2026-11-20', to: '2026-11-20',
    }), expect.anything()));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к отделу «Офис»' }));
    expect(selector).toHaveProperty('value', 'department:1');
    expect(date).toHaveProperty('value', '2026-11-20');
  });

  it('opens the current day of the profile after leaving a calendar in a different time zone', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-20T15:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Europe/Moscow' } : null);
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис', timeZoneId: 'Europe/Moscow' },
      { id: 8, name: 'Анна', email: 'anna@example.test', departmentId: 2, department: 'Камчатка', timeZoneId: 'Asia/Kamchatka' },
    ];
    const view = await renderJournal([], { initialView: 'calendar', periodMode: 'day', assignees, waitForTitle: null });
    const employee = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(employee).findByText('Анна');
    fireEvent.change(employee, { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сегодня', exact: true }));
    expect(screen.getByLabelText('Перейти к дате календаря')).toHaveProperty('value', '2026-11-21');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 8, calendarTimeZoneId: 'Asia/Kamchatka', from: '2026-11-21', to: '2026-11-21',
    }), expect.anything()));
    view.unmount();

    window.localStorage.setItem('pp.task_journal.filters.v1.calendar.user:7', JSON.stringify({ viewMode: 'calendar', periodMode: 'day' }));
    render(<TaskJournal initialView="calendar" calendarEntry />);
    expect(await screen.findByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', 'all');
    await waitFor(() => expect(screen.getByLabelText('Перейти к дате календаря')).toHaveProperty('value', '2026-11-20'));
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: undefined, from: '2026-11-20', to: '2026-11-20',
    }), expect.anything()));
  });

  it('keeps the day when switching directly between employees in different time zones and to a department', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-20T15:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Europe/Moscow' } : null);
    const moscow = { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис',
      timeZoneId: 'Europe/Moscow' };
    const kamchatka = { ...moscow, id: 8, name: 'Анна', email: 'anna@example.test', departmentId: 2, department: 'Камчатка',
      timeZoneId: 'Asia/Kamchatka' };
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ viewMode: 'calendar', periodMode: 'day' }));
    await renderJournal([], { initialView: 'calendar', assignees: [moscow, kamchatka], waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Анна');
    const date = screen.getByLabelText('Перейти к дате календаря');
    await waitFor(() => expect(date).toHaveProperty('value', '2026-11-20'));
    fireEvent.change(selector, { target: { value: '7' } });
    fireEvent.change(selector, { target: { value: '8' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 8, calendarTimeZoneId: 'Asia/Kamchatka', from: '2026-11-20', to: '2026-11-20',
    }), expect.anything()));
    expect(date).toHaveProperty('value', '2026-11-20');

    fireEvent.click(screen.getByRole('button', { name: 'Сегодня', exact: true }));
    expect(date).toHaveProperty('value', '2026-11-21');
    fireEvent.change(selector, { target: { value: 'department:1' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 7, from: '2026-11-21', to: '2026-11-21',
    }), expect.anything()));
    expect(date).toHaveProperty('value', '2026-11-21');
  });

  it.each(['refresh', 'retry'] as const)('keeps the open day when an employee time zone changes during roster %s', async scenario => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-11-20T15:30:00.000Z'));
    apiMock.getUserSetting.mockImplementation(async (key: string) => key === 'profile.timeZoneId'
      ? { key, value: 'Europe/Moscow' } : null);
    const first = { id: 7, name: 'Администратор', email: 'admin@example.test', timeZoneId: 'Europe/Moscow' };
    const employee = { ...first, id: 8, name: 'Анна', email: 'anna@example.test' };
    const moved = { ...employee, timeZoneId: 'Asia/Kamchatka' };
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({ viewMode: 'calendar', periodMode: 'day' }));

    await renderJournal([], { initialView: 'calendar', assignees: [first, employee], waitForTitle: null });
    const select = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(select).findByText('Анна');
    const date = screen.getByLabelText('Перейти к дате календаря');
    await waitFor(() => expect(date).toHaveProperty('value', '2026-11-20'));
    fireEvent.change(select, { target: { value: '8' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 8, from: '2026-11-20', to: '2026-11-20',
    }), expect.anything()));

    const refresh = screen.getByRole('button', { name: 'Обновить список календарей' });
    if (scenario === 'retry') {
      apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('Список временно недоступен'));
      fireEvent.click(refresh);
      await screen.findByRole('button', { name: 'Повторить загрузку календарей' });
      expect(date).toHaveProperty('value', '2026-11-20');
    }

    let resolveRoster!: (items: typeof employee[]) => void;
    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
    fireEvent.click(scenario === 'retry'
      ? screen.getByRole('button', { name: 'Повторить загрузку календарей' }) : refresh);
    await waitFor(() => expect(resolveRoster).toBeTypeOf('function'));
    expect(select).toHaveProperty('value', '8');
    expect(date).toHaveProperty('value', '2026-11-20');

    await act(async () => resolveRoster([first, moved]));
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining({
      responsibleUserId: 8, calendarTimeZoneId: 'Asia/Kamchatka', from: '2026-11-20', to: '2026-11-20',
    }), expect.anything()));
    expect(date).toHaveProperty('value', '2026-11-20');
    fireEvent.click(screen.getByRole('button', { name: 'Сегодня', exact: true }));
    expect(date).toHaveProperty('value', '2026-11-21');
  });

  it('clears the return to an old department when the selected employee moves', async () => {
    const admin = { id: 7, name: 'Администратор', email: 'admin@example.test', departmentId: 1, department: 'Офис' };
    const employee = { ...admin, id: 8, name: 'Анна', email: 'anna@example.test' };
    const moved = { ...employee, departmentId: 2, department: 'Бухгалтерия' };
    const key = 'pp.task_journal.filters.v1.user:7';
    const label = 'Календарь сотрудника или отдела';
    const back = 'Вернуться к отделу «Офис»';
    await renderJournal([createTask()], { initialView: 'calendar', assignees: [admin, employee], waitForTitle: null });
    const select = await screen.findByLabelText(label);
    await within(select).findByText('Офис (отдел)');
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.change(select, { target: { value: '8' } });
    expect(screen.getByRole('button', { name: back })).toBeTruthy();

    let resolveRoster!: (items: typeof admin[]) => void;
    apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список календарей' }));
    await waitFor(() => expect(resolveRoster).toBeTypeOf('function'));
    expect(select).toHaveProperty('value', '8');
    expect(screen.queryByRole('button', { name: back })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}').calendarDepartmentReturn).toMatchObject({ value: '1' });

    await act(async () => resolveRoster([admin, moved]));
    await within(select).findByText('Бухгалтерия (отдел)');
    expect(within(select).getByText('Офис (отдел)')).toBeTruthy();
    expect(select).toHaveProperty('value', '8');
    expect(screen.queryByRole('button', { name: back })).toBeNull();
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(key) ?? '{}').calendarDepartmentReturn).toBeNull());

    apiMock.getTaskJournalAssignees.mockResolvedValueOnce([admin, employee]);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список календарей' }));
    await within(select).findByText('Анна');
    expect(within(select).queryByText('Бухгалтерия (отдел)')).toBeNull();
    expect(screen.queryByRole('button', { name: back })).toBeNull();
    fireEvent.change(select, { target: { value: 'department:1' } });
    fireEvent.change(select, { target: { value: '8' } });
    expect(screen.getByRole('button', { name: back })).toBeTruthy();
  });

  it.each(['still-visible', 'lost-access', 'legacy-name'] as const)(
    'revalidates the parent department when rights change in an employee calendar: %s',
    async (scenario) => {
      const legacy = scenario === 'legacy-name';
      const employee = { id: 8, name: 'Анна', email: 'anna@example.test', departmentId: legacy ? null : 2, department: 'Юристы' };
      const colleague = { ...employee, id: 9, name: 'Мария', email: 'maria@example.test' };
      const pickerLabel = 'Календарь сотрудника или отдела';
      const departmentOption = legacy ? 'department:name:юристы' : 'department:2';
      const backLabel = 'Вернуться к отделу «Юристы»';
      const view = await renderJournal([createTask()], {
        initialView: 'calendar', assignees: [employee, colleague], waitForTitle: null,
      });
      const picker = await screen.findByLabelText(pickerLabel);
      await within(picker).findByText('Юристы (отдел)');
      fireEvent.change(picker, { target: { value: departmentOption } });
      fireEvent.click(await screen.findByRole('button', { name: 'Сотрудники в календаре (2)' }));
      fireEvent.click(within(screen.getByRole('list', { name: 'Состав отдела' }))
        .getByRole('button', { name: 'Открыть календарь: Анна' }));
      expect(await screen.findByRole('button', { name: backLabel })).toBeTruthy();

      let resolveRoster!: (items: typeof employee[]) => void;
      apiMock.getTaskJournalAssignees.mockImplementationOnce(() => new Promise(resolve => { resolveRoster = resolve; }));
      authState.isAdmin = false;
      authState.user = { ...authState.user, role: { id: 3 } };
      permissionsState.calendarViewScope = 'specific';
      permissionsState.calendarVisibleUserIds = [8];
      view.rerender(<TaskJournal initialView="calendar" />);
      fireEvent.click(screen.getByTestId('task-view-timeline'));
      expect(picker).toHaveProperty('value', '8');
      expect(screen.queryByRole('button', { name: backLabel })).toBeNull();
      await waitFor(() => expect(resolveRoster).toBeTypeOf('function'));

      await act(async () => resolveRoster(scenario === 'lost-access'
        ? [{ ...employee, departmentId: 3, department: 'Бухгалтерия' }, colleague] : [employee, colleague]));
      await waitFor(() => expect(within(picker).getByText('Анна')).toBeTruthy());
      if (scenario !== 'still-visible') {
        expect(screen.queryByRole('button', { name: backLabel })).toBeNull();
        return;
      }

      fireEvent.click(await screen.findByRole('button', { name: backLabel }));
      expect(picker).toHaveProperty('value', departmentOption);
      const roster = await screen.findByRole('list', { name: 'Состав отдела' });
      expect(within(roster).getByText('Анна')).toBeTruthy();
      expect(within(roster).queryByText('Мария')).toBeNull();
      fireEvent.click(screen.getByTestId('task-view-calendar'));
      expect(screen.getByLabelText(pickerLabel)).toHaveProperty('value', departmentOption);
      expect(await screen.findByRole('button', { name: 'Сотрудники в календаре (1)', expanded: true })).toBeTruthy();
    },
  );

  it('retries court events for the selected calendar and ignores the previous department response', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Юрист', email: 'lawyer@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const event: CaseCalendarEvent = {
      id: 'court:1', kind: 'court', sourceType: 'court', title: 'Заседание юриста',
      startAt: todayAt(9), endAt: todayAt(10), allDay: false, clientCaseId: 100, caseTitle: 'Дело юриста',
      responsibleUserId: 8, responsibleName: 'Юрист', status: 'planned', priority: 'normal', isOverdue: false, isWarning: false,
    };
    let resolveOld!: (events: CaseCalendarEvent[]) => void;
    const old = new Promise<CaseCalendarEvent[]>(resolve => { resolveOld = resolve; });
    const request = apiMock.getCaseCalendarEvents;
    await renderJournal([createTask()], { initialView: 'calendar', assignees, waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    await screen.findByText('На выбранный период сроков и судебных событий нет.');
    request.mockImplementationOnce(() => old).mockRejectedValueOnce(new Error('Ошибка сети')).mockResolvedValueOnce([
      event,
      { ...event, id: 'case-deadline:3', kind: 'case-deadline', title: 'Срок по другому делу', clientCaseId: 101, caseTitle: 'Другое дело' },
      { ...event, id: 'case-deadline:4', kind: 'case-deadline', title: 'Срок без привязки', clientCaseId: 0, caseTitle: 'Без дела' },
      ...Array.from({ length: 10 }, (_, index) => ({ ...event, id: `court:${index + 10}`, title: `Заседание №${index + 10}` })),
    ]);
    fireEvent.change(selector, { target: { value: 'department:1' } });
    const oldSignal = request.mock.lastCall?.[1]?.signal;
    fireEvent.change(selector, { target: { value: '8' } });
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку событий' });
    const events = within(screen.getByRole('region', { name: 'Календарь дел' }));
    const failedParams = request.mock.lastCall?.[0];
    expect(failedParams).toMatchObject({ responsibleUserId: 8 });
    expect(oldSignal?.aborted).toBe(true);
    expect(screen.queryByText('На выбранный период сроков и судебных событий нет.')).toBeNull();
    expect((events.getByRole('button', { name: 'ICS' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolveOld([{ ...event, id: 'court:2', title: 'Заседание отдела' }]));
    expect(screen.queryByText('Заседание отдела')).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText('Заседание юриста')).toBeTruthy();
    const courtCase = within(events.getByText('Заседание юриста').closest('article')!)
      .getByRole('link', { name: 'Открыть дело «Дело юриста» в новой вкладке' });
    expect(courtCase.getAttribute('href')).toBe('/cases/100?ppCaseTab=court');
    expect(courtCase.getAttribute('target')).toBe('_blank');
    expect(events.getByRole('link', { name: 'Открыть дело «Другое дело» в новой вкладке' }).getAttribute('href')).toBe('/cases/101');
    expect(events.queryByRole('link', { name: /Без дела/ })).toBeNull();
    expect(selector).toHaveProperty('value', '8');
    expect(request).toHaveBeenLastCalledWith(failedParams, { signal: expect.any(AbortSignal) });
    expect((events.getByRole('button', { name: 'ICS' }) as HTMLButtonElement).disabled).toBe(false);
    const reads = request.mock.calls.length;
    expect(events.queryByText('Заседание №19')).toBeNull();
    expect(events.getByText('События 1–12 из 13')).toBeTruthy();
    fireEvent.click(events.getByRole('button', { name: 'Следующие события' }));
    expect(events.getByText('Заседание №19')).toBeTruthy();
    expect(events.getByText('Событие 13 из 13')).toBeTruthy();
    expect(events.getByRole('button', { name: 'Следующие события' })).toHaveProperty('disabled', true);
    fireEvent.click(events.getByRole('button', { name: 'Предыдущие события' }));
    expect(events.getByText('Заседание юриста')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(reads);
    fireEvent.click(events.getByRole('button', { name: 'Следующие события' }));
    request.mockResolvedValueOnce([{ ...event, id: 'court:22', title: 'Событие другого календаря',
      responsibleUserId: 7, responsibleName: 'Администратор' }]);
    fireEvent.change(selector, { target: { value: 'department:1' } });
    expect(await events.findByText('Событие другого календаря')).toBeTruthy();
    expect(events.queryByText('Заседание №19')).toBeNull();
  });

  it.each(['other department', 'other period', 'duplicate', 'invalid interval'] as const)('rejects an inconsistent calendar response and verifies the retry: %s', async mismatch => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const court: CaseCalendarEvent = {
      id: 'court:1', kind: 'court', sourceType: 'hearing', title: 'Заседание отдела',
      startAt: todayAt(9), endAt: todayAt(10), allDay: false, clientCaseId: 100, caseTitle: 'Дело отдела',
      responsibleUserId: 7, responsibleName: 'Администратор', status: 'planned', priority: 'normal', isOverdue: false, isWarning: false,
    };
    const deadline = { ...court, id: 'procedural-deadline:2', kind: 'procedural-deadline', title: 'Срок отдела',
      responsibleUserId: 8, responsibleName: 'Анна', isWarning: true };
    await renderJournal([createTask()], { initialView: 'calendar', assignees, waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    await screen.findByText('На выбранный период сроков и судебных событий нет.');
    const read = apiMock.getCaseCalendarEvents;
    const unexpected = {
      'other department': { ...deadline, responsibleUserId: 9, title: 'Срок другого отдела' },
      'other period': {
        ...deadline,
        startAt: '2000-01-01T00:00:00',
        endAt: '2000-01-02T00:00:00',
        allDay: true,
        title: 'Срок другого периода',
      },
      duplicate: { ...deadline, id: court.id, title: 'Повтор события' },
      'invalid interval': { ...deadline, endAt: todayAt(8), title: 'Событие с неверным временем' },
    }[mismatch];
    read.mockResolvedValueOnce([court, unexpected])
      .mockResolvedValueOnce([court, deadline, { ...court, id: 'task:3', kind: 'task', title: 'Дублирующаяся задача' }]);

    fireEvent.change(selector, { target: { value: 'department:1' } });
    const panel = within(screen.getByRole('region', { name: 'Календарь дел' }));
    const retry = await panel.findByRole('button', { name: 'Повторить загрузку событий' });
    expect(panel.queryByText(court.title)).toBeNull();
    expect(panel.queryByText(unexpected.title)).toBeNull();
    expect(panel.queryByText(/\d событий/)).toBeNull();
    expect(panel.getByRole('button', { name: 'ICS' })).toHaveProperty('disabled', true);

    fireEvent.click(retry);
    expect(await panel.findByText(court.title)).toBeTruthy();
    expect(panel.getByText(deadline.title)).toBeTruthy();
    expect(panel.queryByText('Дублирующаяся задача')).toBeNull();
    expect(panel.getByText('2 событий')).toBeTruthy();
    expect(panel.getByText('Судов: 1')).toBeTruthy();
    expect(panel.getByText('Сроков: 1')).toBeTruthy();
    expect(panel.getByText('Близко: 1')).toBeTruthy();
    expect(panel.getByRole('button', { name: 'ICS' })).toHaveProperty('disabled', true);
    read.mockResolvedValueOnce([court, deadline]);
    fireEvent.click(panel.getByRole('button', { name: 'Обновить события' }));
    await panel.findByText(court.title);
    expect(panel.getByRole('button', { name: 'ICS' })).toHaveProperty('disabled', false);
    expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ responsibleUserIds: [7, 8], includeTasks: false }),
      { signal: expect.any(AbortSignal) });
  });

  it('restores a selected department in the same browser and ignores it after losing calendar access', async () => {
    permissionsState.calendarViewScope = 'own';
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const rows = assignees.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      authorUserId: assignee.id, assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    }));
    const options = { initialView: 'calendar' as const, assignees, waitForTitle: null };
    const first = await renderJournal(rows, {
      ...options,
      assignees: assignees.map(assignee => assignee.departmentId === 1 ? { ...assignee, departmentId: undefined } : assignee),
    });
    const filterLabel = 'Календарь сотрудника или отдела';
    const filter = await screen.findByLabelText(filterLabel);
    await within(filter).findByText('Офис (отдел)');
    fireEvent.change(filter, { target: { value: 'department:name:офис' } });
    expect(filter).toHaveProperty('value', 'department:name:офис');
    first.unmount();

    apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('HTTP 503 Service unavailable'));
    apiMock.getCaseCalendarEvents.mockClear();
    const restored = await renderJournal(rows, options);
    expect(await screen.findByText('Не удалось загрузить список календарей сотрудников и отделов.')).toBeTruthy();
    expect(screen.getByLabelText(filterLabel)).toHaveProperty('value', 'department:name:офис');
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку календарей' }));
    await waitFor(() => expect(screen.getByLabelText(filterLabel)).toHaveProperty('value', 'department:1'));
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8] }), { signal: expect.any(AbortSignal) }));
    restored.unmount();

    const renamed = await renderJournal(rows, {
      ...options,
      assignees: assignees.map(assignee => assignee.departmentId === 1
        ? { ...assignee, department: 'Головной офис' }
        : { ...assignee, department: 'Офис' }),
    });
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.getByLabelText(filterLabel)).toHaveProperty('value', 'department:1');
    expect(screen.queryByTestId('task-calendar-task-109')).toBeNull();
    renamed.unmount();

    authState.isAdmin = false;
    await renderJournal(rows, options);
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(screen.getByLabelText(filterLabel)).toHaveProperty('value', 'all');
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserId: 7 }), { signal: expect.any(AbortSignal) }));
  });

  it('discards an ICS download after switching from a department to an employee', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
    ];
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    apiMock.downloadCaseCalendarIcs.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    await renderJournal([], { initialView: 'calendar', assignees, waitForTitle: null });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    await waitFor(() => expect(within(filter).getByText('Офис (отдел)')).toBeTruthy());
    fireEvent.change(filter, { target: { value: 'department:1' } });
    const panel = within(screen.getByRole('heading', { name: 'Календарь дел' }).closest('section')!);
    const icsButton = () => panel.getByRole('button', { name: 'ICS' });
    await waitFor(() => expect(icsButton()).toHaveProperty('disabled', false));
    fireEvent.click(icsButton());
    const [departmentParams, departmentRequest] = apiMock.downloadCaseCalendarIcs.mock.calls[0];
    expect(departmentParams).toEqual(expect.objectContaining({ responsibleUserIds: [7, 8] }));

    fireEvent.change(filter, { target: { value: '8' } });
    expect(departmentRequest.signal.aborted).toBe(true);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.ics' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел');

    await waitFor(() => expect(icsButton()).toHaveProperty('disabled', false));
    fireEvent.click(icsButton());
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел'));
    const [employeeParams] = apiMock.downloadCaseCalendarIcs.mock.calls[1];
    expect(employeeParams).toEqual(expect.objectContaining({ responsibleUserId: 8 }));
    expect(employeeParams).not.toHaveProperty('responsibleUserIds');
  });

  it('cancels an in-flight case calendar export when the reminder preset changes', async () => {
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    const download = apiMock.downloadCaseCalendarIcs;
    download.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    await renderJournal([], { initialView: 'calendar', waitForTitle: null });
    const panel = within(screen.getByRole('region', { name: 'Календарь дел' }));
    const exportButton = panel.getByRole('button', { name: 'ICS' });
    await waitFor(() => expect(exportButton).toHaveProperty('disabled', false));
    const calendarReads = apiMock.getCaseCalendarEvents.mock.calls.length;
    fireEvent.click(exportButton);
    const [originalParams, originalRequest] = download.mock.calls[0];
    expect(originalParams).toMatchObject({ reminderMinutes: [60, 15] });

    fireEvent.change(panel.getByTestId('case-calendar-ics-reminder-preset'), { target: { value: 'day' } });
    expect(originalRequest.signal.aborted).toBe(true);
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledTimes(calendarReads);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.ics' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел');

    await waitFor(() => expect(exportButton).toHaveProperty('disabled', false));
    fireEvent.click(exportButton);
    expect(download).toHaveBeenLastCalledWith({ ...originalParams, reminderMinutes: [1440] },
      { signal: expect.any(AbortSignal) });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел'));
  });

  it('refreshes changed case events after a rejected export and uses the new version only on the next click', async () => {
    const version = 'B'.repeat(64);
    const nextVersion = 'C'.repeat(64);
    const snapshots = apiMock.getCaseCalendarSnapshot;
    const downloads = apiMock.downloadCaseCalendarIcs;
    const event: CaseCalendarEvent = {
      id: 'court:3', kind: 'court', sourceType: 'hearing', title: 'Время заседания обновлено',
      startAt: todayAt(14), endAt: todayAt(15), allDay: false, clientCaseId: 100, caseTitle: 'Дело клиента',
      responsibleUserId: 7, responsibleName: 'Администратор', status: 'planned', priority: 'normal', isOverdue: false, isWarning: false,
    };
    snapshots.mockResolvedValueOnce({ events: [{ ...event, title: 'Первоначальное заседание' }], exportVersion: version })
      .mockResolvedValueOnce({ events: [event], exportVersion: nextVersion });
    await renderJournal([], { initialView: 'timeline', waitForTitle: null });
    const timeline = within(screen.getByRole('region', { name: 'Календарь дел' }));
    await timeline.findByText('Первоначальное заседание');
    downloads.mockRejectedValueOnce(new Error('HTTP 409 Conflict - События календаря изменились.'));
    fireEvent.click(timeline.getByRole('button', { name: 'ICS' }));
    await timeline.findByText(event.title);
    expect(downloads).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedVersion: version }), expect.anything());
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел');
    fireEvent.click(timeline.getByRole('button', { name: 'ICS' }));
    expect(downloads).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: nextVersion }), expect.anything());
  });

  it('checks a saved employee calendar before requesting case events and restores it after retry', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com' },
      { id: 8, name: 'Анна', email: 'anna@example.com' },
    ];
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'day', assigneeFilter: '8',
    }));
    apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('HTTP 503'));
    const rows = assignees.map(assignee => createTask({
      id: 100 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    }));
    const options = { initialView: 'calendar' as const, waitForTitle: null };
    const journal = await renderJournal(rows, { ...options, assignees });
    expect(await screen.findByText('Не удалось загрузить список календарей сотрудников и отделов.')).toBeTruthy();
    const filterLabel = 'Календарь сотрудника или отдела';
    expect(screen.getByLabelText(filterLabel)).toHaveProperty('value', '8');
    expect(screen.getByRole('button', { name: 'CSV' })).toHaveProperty('disabled', true);
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку календарей' }));
    expect(await screen.findByTestId('task-calendar-task-108')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'CSV' })).toHaveProperty('disabled', false);
    const employeeParams = expect.objectContaining({ responsibleUserId: 8 });
    const requestOptions = { signal: expect.any(AbortSignal) };
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledExactlyOnceWith(employeeParams, requestOptions);
    journal.unmount();

    apiMock.getCaseCalendarEvents.mockClear();
    await renderJournal(rows, { ...options, assignees: [assignees[0]] });
    expect(await screen.findByText('Выбранный календарь недоступен. Выберите другой календарь.')).toBeTruthy();
    const filter = screen.getByLabelText(filterLabel);
    expect(filter).toHaveProperty('value', '8');
    expect(screen.queryByTestId('task-calendar-task-108')).toBeNull();
    expect(apiMock.getCaseCalendarEvents).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Показать все доступные календари' }));
    expect(filter).toHaveProperty('value', 'all');
    expect(await screen.findByTestId('task-calendar-task-107')).toBeTruthy();
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ responsibleUserId: undefined }), requestOptions);
  });

  it('keeps the selected department through an invalid roster and reloads its changed membership', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
      { id: 9, name: 'Борис', email: 'boris@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const rows = assignees.map(assignee => createTask({
      id: 120 + assignee.id, title: 'Задача ' + assignee.name, assigneeUserId: assignee.id,
      assigneeName: assignee.name, dueAt: todayAt(11), participants: [],
    }));
    await renderJournal(rows, { initialView: 'calendar', periodMode: 'day', waitForTitle: null, assignees });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    fireEvent.change(selector, { target: { value: 'department:1' } });
    await screen.findByTestId('task-calendar-task-128');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8] }), expect.anything()));
    const readCount = apiMock.getCaseCalendarEvents.mock.calls.length;

    apiMock.getTaskJournalAssignees.mockResolvedValueOnce([
      ...assignees, { ...assignees[1], departmentId: 2, department: 'Юристы' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить список календарей' }));
    expect(await screen.findByText('Не удалось загрузить список календарей сотрудников и отделов.')).toBeTruthy();
    expect(selector).toHaveProperty('value', 'department:1');
    expect(screen.queryByTestId('task-calendar-task-128')).toBeNull();
    expect(screen.getByRole('button', { name: 'CSV' })).toHaveProperty('disabled', true);
    expect(apiMock.getCaseCalendarEvents).toHaveBeenCalledTimes(readCount);

    apiMock.getTaskJournalAssignees.mockResolvedValueOnce([
      assignees[0], { ...assignees[1], departmentId: 2, department: 'Юристы' }, { ...assignees[2], departmentId: 1, department: 'Офис' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку календарей' }));
    expect(await screen.findByTestId('task-calendar-task-129')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-128')).toBeNull();
    expect(selector).toHaveProperty('value', 'department:1');
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 9] }), expect.anything()));
  });

  it('exports the selected task calendar and discards the file after switching employees', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис' },
    ];
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    apiMock.downloadTaskJournalCalendar.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    await renderJournal([], { initialView: 'calendar', assignees, waitForTitle: null });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(filter).findByText('Офис (отдел)');
    fireEvent.change(filter, { target: { value: 'department:1' } });
    const toolbar = within(screen.getByRole('button', { name: 'CSV' }).parentElement!);
    const exportButton = toolbar.getByRole('button', { name: 'ICS' });
    fireEvent.click(exportButton);
    const [departmentParams, request] = apiMock.downloadTaskJournalCalendar.mock.calls[0];
    expect(departmentParams).toEqual(expect.objectContaining({
      calendarView: true, assigneeUserIds: [7, 8], from: expect.any(String), to: expect.any(String),
    }));
    expect(exportButton).toHaveProperty('disabled', true);
    fireEvent.change(filter, { target: { value: '8' } });
    expect(request.signal.aborted).toBe(true);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.ics' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь задач выгружен в ICS.', 'Календарь задач');

    fireEvent.click(exportButton);
    expect(apiMock.downloadTaskJournalCalendar).toHaveBeenLastCalledWith(
      expect.objectContaining({ calendarView: true, assigneeUserIds: [8] }), { signal: expect.any(AbortSignal) });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Календарь задач выгружен в ICS.', 'Календарь задач'));
  });

  it('exports the open monthly task grid for the selected employee, including days from adjacent months', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      viewMode: 'calendar', periodMode: 'month', calendarAnchor: '2026-11-15', calendarEmployee: '8',
    }));
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com' },
      { id: 8, name: 'Анна', email: 'anna@example.com', timeZoneId: 'Asia/Novosibirsk' },
    ];
    const rows = [
      createTask({ id: 101, title: 'Первый день сетки', assigneeUserId: 8, dueAt: '2026-10-25T17:00:00.000Z' }),
      createTask({ id: 102, title: 'Последний день сетки', assigneeUserId: 8, dueAt: '2026-12-06T16:59:59.999Z' }),
      createTask({ id: 103, title: 'До сетки', assigneeUserId: 8, dueAt: '2026-10-25T16:59:59.999Z' }),
      createTask({ id: 104, title: 'После сетки', assigneeUserId: 8, dueAt: '2026-12-06T17:00:00.000Z' }),
      createTask({ id: 105, title: 'Другой сотрудник', assigneeUserId: 7, dueAt: '2026-11-15T12:00:00.000Z' }),
    ];
    await renderJournal(rows, { initialView: 'calendar', waitForTitle: null, assignees });
    expect(await screen.findByLabelText('Календарь сотрудника или отдела')).toHaveProperty('value', '8');
    const csvButton = screen.getByRole('button', { name: 'CSV' });
    await waitFor(() => expect(csvButton).toHaveProperty('disabled', false));

    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:calendar-export');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(csvButton);
      const csv = await (url.mock.lastCall?.[0] as Blob).text();
      expect(csv).toContain('Первый день сетки');
      expect(csv).toContain('Последний день сетки');
      expect(csv.trim().split('\n')).toHaveLength(3);

      fireEvent.click(within(csvButton.parentElement!).getByRole('button', { name: 'ICS' }));
      expect(apiMock.downloadTaskJournalCalendar).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          from: '2026-10-25T17:00:00.000Z', to: '2026-12-06T16:59:59.999Z',
          assigneeUserIds: [8], calendarView: true, taskIds: [101, 102],
        }), { signal: expect.any(AbortSignal) });
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Календарь задач выгружен в ICS.', 'Календарь задач'));
    } finally {
      url.mockRestore();
      click.mockRestore();
    }
  });

  it('recalculates date filters and ICS boundaries when switching employee time zones', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      viewMode: 'calendar', periodMode: 'month', calendarAnchor: '2026-11-15', calendarEmployee: '7',
      dateFrom: '2026-11-15', dateTo: '2026-11-15',
    }));
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', timeZoneId: 'Europe/Moscow' },
      { id: 8, name: 'Анна', email: 'anna@example.com', timeZoneId: 'Asia/Novosibirsk' },
    ];
    await renderJournal([
      createTask({ id: 101, assigneeUserId: 7, dueAt: '2026-11-15T19:00:00.000Z' }),
      createTask({ id: 102, assigneeUserId: 8, dueAt: '2026-11-14T19:00:00.000Z' }),
      createTask({ id: 103, assigneeUserId: 8, dueAt: '2026-11-15T19:00:00.000Z' }),
    ], { initialView: 'calendar', waitForTitle: null, assignees });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    expect(await screen.findByTestId('task-calendar-task-101')).toBeTruthy();
    await within(filter).findByText('Анна');
    fireEvent.change(filter, { target: { value: '8' } });
    expect(await screen.findByTestId('task-calendar-task-102')).toBeTruthy();
    expect(screen.queryByTestId('task-calendar-task-103')).toBeNull();

    const exportButton = within(screen.getByRole('button', { name: 'CSV' }).parentElement!).getByRole('button', { name: 'ICS' });
    const download = apiMock.downloadTaskJournalCalendar;
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    download.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    fireEvent.click(exportButton);
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      from: '2026-11-14T17:00:00.000Z', to: '2026-11-15T16:59:59.999Z', assigneeUserIds: [8], taskIds: [102],
    }), { signal: expect.any(AbortSignal) });
    const request = download.mock.calls[0][1];

    fireEvent.change(screen.getByLabelText('Поиск по контрагенту, делу или наименованию задачи'), { target: { value: 'Нет совпадений' } });
    expect(request.signal.aborted).toBe(true);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.ics' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь задач выгружен в ICS.', 'Календарь задач');
    fireEvent.click(exportButton);
    expect(download).toHaveBeenLastCalledWith(expect.objectContaining({ taskIds: [] }), { signal: expect.any(AbortSignal) });

    fireEvent.change(screen.getByLabelText('Дата исполнения с'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Дата исполнения по'), { target: { value: '2026-10-01' } });
    expect(exportButton).toHaveProperty('disabled', true);
  });

  it('limits case events, summary and ICS to the date filter within the open period', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      viewMode: 'calendar', periodMode: 'month', calendarAnchor: '2026-11-15', calendarEmployee: '8',
      dateFrom: '2026-11-18', dateTo: '2026-11-12',
    }));
    await renderJournal([], { initialView: 'calendar', waitForTitle: null, assignees: [
      { id: 8, name: 'Анна', email: 'anna@example.com', timeZoneId: 'Asia/Kamchatka' },
    ] });
    const panel = within(screen.getByRole('region', { name: 'Календарь дел' }));
    const range = { from: '2026-11-12', to: '2026-11-18', responsibleUserId: 8, calendarTimeZoneId: 'Asia/Kamchatka' };
    const options = { signal: expect.any(AbortSignal) };
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining(range), options));

    const download = apiMock.downloadCaseCalendarIcs;
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    download.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    const ics = await panel.findByRole('button', { name: 'ICS' });
    await waitFor(() => expect(ics).toHaveProperty('disabled', false));
    fireEvent.click(ics);
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(range), options);
    const previousRequest = download.mock.calls[0][1];

    fireEvent.change(screen.getByLabelText('Перейти к дате календаря'), { target: { value: '2026-12-15' } });
    expect(previousRequest.signal.aborted).toBe(true);
    expect(panel.getByRole('status').textContent).toBe('Фильтр дат не пересекается с открытым периодом календаря дел.');
    expect(panel.queryByRole('button', { name: 'ICS' })).toBeNull();
    expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(expect.objectContaining(range), options);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.ics' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Календарь дел выгружен в ICS.', 'Календарь дел');

    fireEvent.change(screen.getByLabelText('Дата исполнения с'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Дата исполнения по'), { target: { value: '' } });
    await waitFor(() => expect(apiMock.getCaseCalendarEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...range, from: '2026-12-01', to: '2026-12-31' }), options));
  });

  it('exports filtered calendar reports and discards an old report when the selection changes', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Анна', email: 'anna@example.com', departmentId: 1, department: 'Офис', timeZoneId: 'Asia/Novosibirsk' },
      { id: 9, name: 'Другой сотрудник', email: 'other@example.com', departmentId: 2, department: 'Юристы' },
    ];
    await renderJournal([
      createTask({ id: 101, title: 'Подготовить отчёт', assigneeUserId: 8, dueAt: todayAt(11) }),
      createTask({ id: 102, title: 'Подготовить отчёт другого отдела', assigneeUserId: 9, dueAt: todayAt(11) }),
      createTask({ id: 103, title: 'Назначить встречу', assigneeUserId: 7, dueAt: todayAt(11) }),
    ], { initialView: 'calendar', waitForTitle: null, assignees });
    const filter = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(filter).findByText('Офис (отдел)');
    fireEvent.change(filter, { target: { value: 'department:1' } });
    fireEvent.change(screen.getByLabelText('Поиск по контрагенту, делу или наименованию задачи'), { target: { value: 'отчёт' } });
    expect(await screen.findByTestId('task-calendar-task-101')).toBeTruthy();
    const toolbar = within(screen.getByRole('button', { name: 'CSV' }).parentElement!);
    const download = apiMock.downloadTaskPlanningReport;
    let finishExport!: (result: { blob: Blob; fileName: string }) => void;
    download.mockReturnValueOnce(new Promise(resolve => { finishExport = resolve; }));
    await waitFor(() => expect(toolbar.getByRole('button', { name: 'PDF' })).toHaveProperty('disabled', false));
    fireEvent.click(toolbar.getByRole('button', { name: 'PDF' }));
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      format: 'pdf', assigneeUserIds: [7, 8], taskIds: [101], from: expect.any(String), to: expect.any(String),
    }), { signal: expect.any(AbortSignal) });
    const request = download.mock.calls[0][1];
    expect(toolbar.getByRole('button', { name: 'HTML' })).toHaveProperty('disabled', true);

    fireEvent.change(filter, { target: { value: '8' } });
    expect(request.signal.aborted).toBe(true);
    await act(async () => { finishExport({ blob: new Blob(['old']), fileName: 'old.pdf' }); });
    expect(toastMock.success).not.toHaveBeenCalledWith('Отчет по задачам выгружен в PDF.', 'Отчет по задачам');
    fireEvent.click(toolbar.getByRole('button', { name: 'Word' }));
    expect(download).toHaveBeenLastCalledWith(expect.objectContaining({
      format: 'word', assigneeUserIds: [8], taskIds: [101], calendarTimeZoneId: 'Asia/Novosibirsk',
    }), { signal: expect.any(AbortSignal) });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Отчет по задачам выгружен в Word.', 'Отчет по задачам'));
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

  it('keeps closed tasks out until their calendar setting is verified independently of the journal settings', async () => {
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'calendar', periodMode: 'week', statusFilter: 'all',
    }));
    let finishJournalSettings!: () => void;
    const settingsDelay = new Promise<void>(resolve => { finishJournalSettings = resolve; });
    apiMock.getCalendarSyncSettings
      .mockRejectedValueOnce(new Error('Временный отказ'))
      .mockResolvedValueOnce({ completedTaskCalendarAction: 'color' })
      .mockRejectedValueOnce(new Error('Временный отказ после сохранения'))
      .mockResolvedValueOnce({ completedTaskCalendarAction: 'hide' });

    try {
      await renderJournal([
        createTask({ id: 102, status: 'cancelled', dueAt: todayAt(12) }),
        createTask({ id: 103, status: 'new', dueAt: todayAt(13) }),
      ], { initialView: 'calendar', waitForTitle: null, settingsDelay });

      await screen.findByTestId('task-calendar-task-103');
      const retry = await screen.findByRole('button', { name: 'Проверить настройку показа задач' });
      expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
      fireEvent.click(retry);
      await screen.findByTestId('task-calendar-task-102');
      expect(apiMock.getCalendarSyncSettings).toHaveBeenLastCalledWith({ signal: expect.any(AbortSignal), cache: 'no-store' });
      fireEvent(window, new Event(TASK_CALENDAR_VISIBILITY_SETTINGS_CHANGED));
      fireEvent.click(await screen.findByRole('button', { name: 'Проверить настройку показа задач' }));
      await waitFor(() => expect(apiMock.getCalendarSyncSettings).toHaveBeenCalledTimes(4));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Проверить настройку показа задач' })).toBeNull());
      expect(screen.queryByTestId('task-calendar-task-102')).toBeNull();
      expect(screen.getByTestId('task-calendar-task-103')).toBeTruthy();
    } finally {
      await act(async () => { finishJournalSettings(); });
    }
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
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:calendar-csv');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
      const csv = await (url.mock.lastCall?.[0] as Blob).text();
      expect(csv).toContain(createTask({ id: 103 }).title);
      expect(csv.trim().split('\n')).toHaveLength(2);
      expect(click).toHaveBeenCalledOnce();
    } finally {
      url.mockRestore();
      click.mockRestore();
    }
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

  it.each([
    { scenario: 'blocked extension', policy: 'block', delta: 15, start: '2026-06-04T11:00', busy: '2026-06-04T12:00', duration: null },
    { scenario: 'allowed extension with warning', policy: 'warn', delta: 15, start: '2026-06-04T11:00', busy: '2026-06-04T12:00', duration: 75 },
    { scenario: 'shortening during an existing overlap', policy: 'block', delta: -15, start: '2026-06-04T11:00', busy: '2026-06-04T11:30', duration: 45 },
    { scenario: 'extension after an existing overlap ends', policy: 'block', delta: 15, start: '2026-06-04T11:00', busy: '2026-06-04T11:30', duration: 75 },
    { scenario: 'blocked extension over midnight', policy: 'block', delta: 15, start: '2026-06-04T23:00', busy: '2026-06-05T00:00', duration: null },
  ])('applies the calendar conflict policy to $scenario', async ({ policy, delta, start, busy, duration }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T08:00:00.000Z'));
    const zone = 'Asia/Kamchatka';
    apiMock.getUserSetting.mockImplementation(async (key: string) => (
      key === 'profile.timeZoneId' ? { key, value: zone } : null
    ));
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      viewMode: 'calendar', periodMode: 'day', calendarConflictPolicy: policy,
    }));
    const dueAt = fromTimeZoneDateTimeInput(start, zone);
    await renderJournal([
      createTask({ dueAt, plannedDurationMinutes: 60, assigneeUserId: 7 }),
      createTask({ id: 102, title: 'Занятый слот', dueAt: fromTimeZoneDateTimeInput(busy, zone),
        plannedDurationMinutes: 30, assigneeUserId: 7 }),
    ], { initialView: 'calendar', periodMode: 'day' });
    const task = screen.getAllByRole('article').find(article => within(article).queryByRole('button', { name: /Тестовая задача/ }));
    expect(task).toBeDefined();
    fireEvent.click(within(task!).getByRole('button', { name: delta === 15 ? '+15 мин' : '−15 мин' }));

    if (duration === null) {
      expect(toastMock.error).toHaveBeenCalledWith(
        'Длительность не изменена. Дополнительное время пересекается с задачей «Занятый слот».', 'Календарь задач',
      );
      expect(apiMock.updateTaskJournalItem).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(apiMock.updateTaskJournalItem).toHaveBeenCalledTimes(1));
      expect(apiMock.updateTaskJournalItem).toHaveBeenCalledWith(101, expect.objectContaining({ dueAt, plannedDurationMinutes: duration }));
      expect(toastMock.success).toHaveBeenCalledWith(policy === 'warn'
        ? 'Длительность обновлена. Дополнительное время пересекается с задачей «Занятый слот».'
        : 'Длительность задачи обновлена.', 'Календарь задач');
    }
  });

  it('counts daily workload by employee and shows only overlaps within the selected department', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-06-04T04:00:00.000Z'));
    const assignees = [
      { id: 7, name: 'Иван Иванов', email: 'first@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Иван Иванов', email: 'second@example.com', departmentId: 1, department: 'Офис' },
      { id: 9, name: 'Анна', email: 'third@example.com', departmentId: 2, department: 'Юристы' },
    ];
    const coAssignee = { userId: 9, role: 'assignee' as const, displayName: 'Анна', approvalStatus: 'pending' as const };
    await renderJournal([
      createTask({ id: 101, title: 'Первая совместная задача', assigneeUserId: 7, assigneeName: 'Иван Иванов',
        dueAt: todayAt(11), plannedDurationMinutes: 60, participants: [coAssignee, { ...coAssignee, userId: 7, displayName: 'Иван Иванов' }] }),
      createTask({ id: 102, title: 'Вторая совместная задача', assigneeUserId: 8, assigneeName: 'Иван Иванов',
        dueAt: todayAt(11, 30), plannedDurationMinutes: 60, participants: [coAssignee] }),
    ], { initialView: 'calendar', periodMode: 'day', assignees, waitForTitle: null });

    const picker = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(picker).findByText('Офис (отдел)');
    fireEvent.change(picker, { target: { value: 'department:1' } });
    expect(await screen.findByText(/Иван Иванов \(№7\): 1/)).toBeTruthy();
    expect(screen.getByText(/Иван Иванов \(№8\): 1/)).toBeTruthy();
    expect(screen.queryByText(/Анна: 2/)).toBeNull();
    expect(screen.queryByText(/Есть риск конфликта/i)).toBeNull();
    expect(screen.getByTestId('task-calendar-task-101').className).not.toContain('border-rose-200');
    expect(screen.getByTestId('task-calendar-task-102')).toBeTruthy();

    fireEvent.change(picker, { target: { value: '9' } });
    expect(await screen.findByText(/Анна: 2/)).toBeTruthy();
    expect(screen.queryByText(/Иван Иванов \(№[78]\):/)).toBeNull();
    expect(screen.getByText(/Есть риск конфликта/i)).toBeTruthy();
    expect(screen.getByTestId('task-calendar-task-101').className).toContain('border-rose-200');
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

  it('counts shared tasks once for each selected assignee and limits workload to the selected calendar', async () => {
    const assignees = [
      { id: 7, name: 'Администратор', email: 'admin@example.com', departmentId: 1, department: 'Офис' },
      { id: 8, name: 'Юрист', email: 'lawyer@example.com', departmentId: 2, department: 'Юристы' },
      { id: 9, name: 'Сотрудник без задач', email: 'office@example.com', departmentId: 1, department: 'Офис' },
      { id: 10, name: 'Помощник', email: 'assistant@example.com', departmentId: 1, department: 'Офис' },
    ];
    const secondary = { userId: 8, role: 'assignee' as const, displayName: 'Юрист', approvalStatus: 'pending' as const };
    await renderJournal([
      createTask({ id: 101, title: 'Совместная задача', assigneeUserId: 7, assigneeName: 'Администратор',
        dueAt: todayAt(10), plannedDurationMinutes: 60, participants: [secondary] }),
      createTask({ id: 102, title: 'Вторая совместная задача', assigneeUserId: 7, assigneeName: 'Администратор',
        dueAt: todayAt(11), plannedDurationMinutes: 60, participants: [secondary, { ...secondary, userId: 7, displayName: 'Администратор' }] }),
      createTask({ id: 103, title: 'Старая задача с текстовым именем', assigneeUserId: null, assigneeName: '8',
        dueAt: todayAt(12), plannedDurationMinutes: 60, participants: [] }),
      createTask({ id: 104, title: 'Задача с номером соисполнителя', assigneeUserId: 7, assigneeName: 'Администратор',
        dueAt: todayAt(13), plannedDurationMinutes: 60, participants: [{ ...secondary, userId: 10, displayName: '' }] }),
    ], { initialView: 'timeline', assignees, waitForTitle: null });
    const selector = await screen.findByLabelText('Календарь сотрудника или отдела');
    await within(selector).findByText('Офис (отдел)');
    expect(await screen.findByText(/Администратор: активных 3/)).toBeTruthy();
    expect(screen.getByText(/Юрист: активных 2/)).toBeTruthy();
    expect(screen.getByTestId('task-timeline-task-103')).toBeTruthy();
    fireEvent.change(selector, { target: { value: 'department:1' } });
    expect(await screen.findByText(/Администратор: активных 3/)).toBeTruthy();
    expect(screen.getByText(/Сотрудник без задач: активных 0/)).toBeTruthy();
    expect(screen.getByText(/Помощник: активных 1/)).toBeTruthy();
    expect(screen.queryByText(/Юрист: активных/)).toBeNull();
    expect(screen.getByTestId('task-timeline-task-101')).toBeTruthy();
    fireEvent.change(selector, { target: { value: '8' } });
    expect(await screen.findByText(/Юрист: активных 2/)).toBeTruthy();
    expect(screen.queryByText(/Администратор: активных/)).toBeNull();
    expect(screen.getByTestId('task-timeline-task-101')).toBeTruthy();
    expect(screen.getByTestId('task-timeline-task-102')).toBeTruthy();
    expect(screen.queryByTestId('task-timeline-task-103')).toBeNull();
    expect(screen.queryByText(/Сотрудник без задач: активных/)).toBeNull();
    fireEvent.change(selector, { target: { value: '9' } });
    expect(await screen.findByText(/Сотрудник без задач: активных 0/)).toBeTruthy();
    expect(screen.queryByText(/Помощник: активных/)).toBeNull();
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
