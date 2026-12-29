import { documentCopyTestSession } from '../../test/documentCopySession';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
let sharedTimezoneTestSession: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { sharedTimezoneTestSession = documentCopyTestSession(); });
afterEach(() => sharedTimezoneTestSession.restore());


import { CalendarSyncProviderSettings } from './CalendarSyncProviderSettings';
import type { CalendarSyncQueueEntryDto, CalendarSyncQueuePageDto } from '../../services/api';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';

const apiMock = vi.hoisted(() => ({
  getCalendarSyncProviders: vi.fn(),
  getCalendarSyncReadiness: vi.fn(),
  getCalendarSyncSettings: vi.fn(),
  getCalendarSyncLogs: vi.fn(),
  getCalendarSyncQueue: vi.fn(),
  retryCalendarSyncRequest: vi.fn(),
  updateCalendarSyncSettings: vi.fn(),
  getUserSetting: vi.fn(),
}));

const authMock = vi.hoisted(() => ({
  getUsers: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  apiService: apiMock,
}));

vi.mock('../../services/authService', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/authService')>(),
  authService: authMock,
}));

describe('CalendarSyncProviderSettings', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    vi.clearAllMocks();
    apiMock.getUserSetting.mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    apiMock.getCalendarSyncProviders.mockResolvedValue([
      {
        key: 'ics-export',
        label: 'ICS-файлы',
        kind: 'ics',
        status: 'active',
        isAvailable: true,
        featureFlagEnabled: true,
        requiresOAuth: false,
        supportsManualExport: true,
        supportsBackgroundSync: false,
        supportsTwoWaySync: false,
        supportedTargets: ['Календарь задач', 'Календарь дел'],
        message: 'ICS доступен.',
      },
      {
        key: 'google-calendar',
        label: 'Google Calendar',
        kind: 'google',
        status: 'requires-setup',
        isAvailable: false,
        featureFlagEnabled: true,
        requiresOAuth: true,
        supportsManualExport: false,
        supportsBackgroundSync: true,
        supportsTwoWaySync: true,
        supportedTargets: ['Календарь задач'],
        message: 'Нужна настройка OAuth.',
      },
    ]);
    apiMock.getCalendarSyncReadiness.mockResolvedValue({
      generatedAt: '2026-05-26T16:00:00Z',
      externalCalendarSyncEnabled: true,
      googleCalendarSyncEnabled: true,
      yandexCalendarSyncEnabled: false,
      readyToConnect: false,
      items: [
        {
          key: 'ics-fallback',
          label: 'ICS-выгрузка',
          status: 'ready',
          isReady: true,
          isRequired: false,
          severity: 'success',
          message: 'ICS остается доступен.',
        },
        {
          key: 'feature-flag',
          label: 'Google Calendar в админке',
          status: 'ready',
          isReady: true,
          isRequired: true,
          severity: 'success',
          message: 'Включено.',
        },
        {
          key: 'conflict-policy',
          label: 'Правила конфликтов',
          status: 'pending',
          isReady: false,
          isRequired: true,
          severity: 'warning',
          message: 'Нужно утвердить модель конфликтов.',
        },
      ],
    });
    apiMock.getCalendarSyncSettings.mockResolvedValue({
      externalCalendarSyncEnabled: false,
      googleCalendarSyncEnabled: false,
      yandexCalendarSyncEnabled: false,
      googleSyncIntervalMinutes: 10,
      yandexSyncIntervalMinutes: 10,
      manualFullSyncCooldownMinutes: 10,
      completedTaskCalendarAction: 'color',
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
    authMock.getUsers.mockResolvedValue([
      {
        id: 5,
        email: 'test@example.com',
        fullName: 'Тестовый пользователь',
        isEmployee: true,
        role: { id: 1, name: 'admin' },
        isActive: true,
        isApproved: true,
        createdAt: '2026-05-26T10:00:00Z',
      },
    ]);
    apiMock.getCalendarSyncLogs.mockResolvedValue({
      items: [
        {
          provider: 'google-calendar',
          providerLabel: 'Google Calendar',
          id: 1,
          connectionId: 10,
          userId: 5,
          userName: 'Тестовый пользователь',
          userEmail: 'test@example.com',
          taskJournalItemId: 42,
          calendarOwnerUserId: 5,
          taskAssigneeUserId: 5,
          taskTitle: 'Проверить документы',
          taskObjectName: 'Дело клиента',
          taskAssigneeName: 'Иван Исполнитель',
          calendarName: 'PayPlanner - Тестовый пользователь',
          calendarOwnerName: 'Тестовый пользователь',
          calendarOwnerEmail: 'owner@example.com',
          targetType: 'task',
          targetLabel: 'Задача: Проверить документы',
          direction: 'crm-to-google',
          directionLabel: 'CRM → Google Calendar',
          operation: 'create-event',
          operationLabel: 'Создание события',
          status: 'success',
          statusLabel: 'Успешно',
          message: 'Событие создано.',
          details: 'Синхронизация выполнена для тестового пользователя.',
          changeSummary: '',
          actorLabel: 'Тестовый пользователь (test@example.com)',
          calendarRoleLabel: 'Календарь исполнителя: Тестовый пользователь (owner@example.com)',
          createdAt: '2026-05-26T17:20:00Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    apiMock.updateCalendarSyncSettings.mockImplementation(async (payload) => ({
      externalCalendarSyncEnabled: payload.googleCalendarSyncEnabled || payload.yandexCalendarSyncEnabled,
      googleCalendarSyncEnabled: payload.googleCalendarSyncEnabled,
      yandexCalendarSyncEnabled: payload.yandexCalendarSyncEnabled,
      googleSyncIntervalMinutes: payload.googleSyncIntervalMinutes,
      yandexSyncIntervalMinutes: payload.yandexSyncIntervalMinutes,
      manualFullSyncCooldownMinutes: payload.manualFullSyncCooldownMinutes,
      completedTaskCalendarAction: payload.completedTaskCalendarAction,
      completedTaskGoogleColorId: payload.completedTaskGoogleColorId,
      syncMode: payload.syncMode,
      conflictResolutionMode: payload.conflictResolutionMode,
      userControlMode: payload.userControlMode,
      defaultSyncFromDate: payload.defaultSyncFromDate,
      inactiveUserAction: payload.inactiveUserAction,
      requireManualConfirmation: payload.requireManualConfirmation,
      dryRunConfirmed: payload.dryRunConfirmed,
      notes: payload.notes,
      updatedAt: '2026-05-26T17:10:00Z',
    }));
  });

  it('focuses the shared visibility setting only after its data loads and never saves on navigation', async () => {
    window.history.replaceState(null, '', '/?ppTab=settings#completed-task-calendar');
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Выполненные и отменённые задачи в календарях');
    const section = document.getElementById('completed-task-calendar');
    await waitFor(() => expect(document.activeElement).toBe(section));
    expect(screen.getByText(/Общая настройка для всех сотрудников/)).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue('Выделять цветом'), { target: { value: 'hide' } });
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(section);
  });

  it('preserves normal focus when calendar settings are opened without an anchor', async () => {
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Выполненные и отменённые задачи в календарях');
    expect(document.activeElement).not.toBe(document.getElementById('completed-task-calendar'));
  });

  it('shows provider diagnostics and readiness checklist', async () => {
    render(<CalendarSyncProviderSettings />);
    expect(await screen.findByText('26.05.2026, 21:20:00')).toBeTruthy();

    expect(await screen.findByText('Провайдеры календарной синхронизации')).toBeTruthy();
    expect(screen.getByText('ICS-файлы')).toBeTruthy();
    expect(screen.getAllByText('Google Calendar').length).toBeGreaterThan(0);
    expect(screen.getByText('Модель синхронизации и конфликты')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Показать готовность к подключению календарей' }));
    expect(screen.getByText('Готовность к подключению Google/Яндекс')).toBeTruthy();
    expect(screen.getByText('Выполнено обязательных шагов: 1 из 2. Пока все обязательные пункты не закрыты, внешняя синхронизация остается подготовительным контуром.')).toBeTruthy();
    expect(screen.getByText('Правила конфликтов')).toBeTruthy();
    expect(screen.getByText('Нужна подготовка')).toBeTruthy();
    expect(screen.getByText('Задача: Проверить документы')).toBeTruthy();
    expect(screen.getAllByText('Исполнитель задачи: Иван Исполнитель').length).toBeGreaterThan(0);
    expect(screen.getByText('Календарь исполнителя: Тестовый пользователь (owner@example.com)')).toBeTruthy();
    expect(screen.getByText('Дело клиента')).toBeTruthy();
  });

  it('applies calendar sync log datetime filters in the profile time zone', async () => {
    const { container } = render(<CalendarSyncProviderSettings />);

    await screen.findByText('26.05.2026, 21:20:00');
    apiMock.getCalendarSyncLogs.mockClear();

    const [createdFromInput, createdToInput] = Array.from(container.querySelectorAll('input[type="datetime-local"]')) as HTMLInputElement[];
    fireEvent.change(createdFromInput, { target: { value: '2026-05-26T08:30' } });
    fireEvent.change(createdToInput, { target: { value: '2026-05-26T22:45' } });
    fireEvent.click(screen.getByRole('button', { name: /Применить фильтры/i }));

    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenCalledWith(expect.objectContaining({
      createdFrom: '2026-05-26T04:30:00.000Z',
      createdTo: '2026-05-26T18:45:00.000Z',
      page: 1,
      pageSize: 25,
    })));
  });

  it('saves calendar sync conflict settings', async () => {
    render(<CalendarSyncProviderSettings />);

    await screen.findByText('Модель синхронизации и конфликты');
    fireEvent.click(screen.getAllByLabelText(/Включить Google Calendar/i)[0]);
    const syncModeSelect = Array.from(document.querySelectorAll('select'))
      .find((element) => element.value === 'notConfigured');
    expect(syncModeSelect).toBeTruthy();
    fireEvent.change(syncModeSelect!, { target: { value: 'hybrid' } });
    fireEvent.click(screen.getAllByLabelText(/Dry-run на копии базы выполнен/i)[0]);
    fireEvent.change(screen.getByPlaceholderText(/Например: модель согласована/i), { target: { value: 'Согласовано с руководителем.' } });
    fireEvent.click(screen.getByRole('button', { name: /Сохранить/i }));

    await waitFor(() => expect(apiMock.updateCalendarSyncSettings).toHaveBeenCalledWith({
      googleCalendarSyncEnabled: true,
      yandexCalendarSyncEnabled: false,
      googleSyncIntervalMinutes: 10,
      yandexSyncIntervalMinutes: 10,
      manualFullSyncCooldownMinutes: 10,
      completedTaskCalendarAction: 'color',
      completedTaskGoogleColorId: '8',
      syncMode: 'hybrid',
      conflictResolutionMode: 'manualConfirmation',
      userControlMode: 'userManaged',
      defaultSyncFromDate: null,
      inactiveUserAction: 'cleanupExternalData',
      requireManualConfirmation: true,
      dryRunConfirmed: true,
      notes: 'Согласовано с руководителем.',
    }));
    await waitFor(() => expect(apiMock.getCalendarSyncProviders).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Настройки внешних календарей сохранены.')).toBeTruthy();
  });

  it('opens calendar sync settings explanation modal', async () => {
    render(<CalendarSyncProviderSettings />);

    await screen.findByText('Модель синхронизации и конфликты');
    fireEvent.click(screen.getByRole('button', { name: 'Что делает настройка «Главный источник событий»' }));

    expect(screen.getByText('Пояснение настройки')).toBeTruthy();
    expect(screen.getAllByText('Главный источник событий').length).toBeGreaterThan(1);
    expect(screen.getByText('Определяет, что считать основным источником при обмене данными: CRM, внешний календарь или гибридную модель.')).toBeTruthy();
  });

  it('opens Google Calendar setup instruction from provider help', async () => {
    render(<CalendarSyncProviderSettings />);

    await screen.findByText('Модель синхронизации и конфликты');
    fireEvent.click(screen.getByRole('button', { name: 'Что делает настройка «Включить Google Calendar»' }));

    expect(screen.getByText('Как настроить')).toBeTruthy();
    expect(screen.getByText('Google Cloud Console: Credentials')).toBeTruthy();
    expect(screen.getByText('Redirect URI для кабинета провайдера')).toBeTruthy();
    expect(screen.getByText('https://api.elitpravo.com/api/google-calendar/auth/callback')).toBeTruthy();
    expect(screen.getByText(/Redirect URI должен совпадать полностью/i)).toBeTruthy();
  });

  it('shows Yandex Calendar redirect URI in provider help', async () => {
    render(<CalendarSyncProviderSettings />);

    await screen.findByText('Модель синхронизации и конфликты');
    fireEvent.click(screen.getByRole('button', { name: 'Что делает настройка «Включить Яндекс Календарь»' }));

    expect(screen.getByText('Redirect URI для кабинета провайдера')).toBeTruthy();
    expect(screen.getByText('https://api.elitpravo.com/api/yandex-calendar/auth/callback')).toBeTruthy();
    expect(screen.getByText('Яндекс OAuth: управление приложениями')).toBeTruthy();
  });

  it('loads another page of calendar sync logs', async () => {
    apiMock.getCalendarSyncLogs.mockImplementation(async ({ page, pageSize }) => ({
      items: [
        {
          provider: 'google-calendar',
          providerLabel: 'Google Calendar',
          id: page,
          connectionId: 10,
          userId: 5,
          userName: 'Тестовый пользователь',
          userEmail: 'test@example.com',
          taskJournalItemId: 42,
          calendarOwnerUserId: 5,
          taskAssigneeUserId: 5,
          taskTitle: page === 2 ? 'Вторая страница' : 'Первая страница',
          taskObjectName: 'Дело клиента',
          taskAssigneeName: 'Тестовый пользователь',
          calendarName: 'PayPlanner - Тестовый пользователь',
          calendarOwnerName: 'Тестовый пользователь',
          calendarOwnerEmail: 'owner@example.com',
          targetType: 'task',
          targetLabel: page === 2 ? 'Задача: Вторая страница' : 'Задача: Первая страница',
          direction: 'crm-to-google',
          directionLabel: 'CRM → Google Calendar',
          operation: 'update-event',
          operationLabel: 'Обновление события',
          status: 'success',
          statusLabel: 'Успешно',
          message: 'Событие обновлено.',
          details: '',
          changeSummary: '',
          actorLabel: 'Тестовый пользователь (test@example.com)',
          calendarRoleLabel: 'Календарь исполнителя: Тестовый пользователь (owner@example.com)',
          createdAt: '2026-05-26T17:20:00Z',
        },
      ],
      total: 26,
      page,
      pageSize,
    }));

    render(<CalendarSyncProviderSettings />);

    expect(await screen.findByText('Задача: Первая страница')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Вперёд/i }));

    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenLastCalledWith({ page: 2, pageSize: 25 }));
    expect(await screen.findByText('Задача: Вторая страница')).toBeTruthy();
  });

  it('uses the matching journal label when a row arrives without a server caption', async () => {
    const page = await apiMock.getCalendarSyncLogs();
    const items = [
      ['oauth-connected', ''],
      ['upsert', ''],
      ['future-operation', ''],
      ['sync-now', 'Название от сервера'],
    ].map(([operation, operationLabel], index) => ({
      ...page.items[0], id: index + 1, operation, operationLabel,
      status: operation === 'upsert' ? 'error' : 'success',
      statusLabel: operation === 'upsert' ? 'Ошибка' : 'Успешно',
    }));
    apiMock.getCalendarSyncLogs.mockResolvedValue({ ...page, items, total: items.length });
    render(<CalendarSyncProviderSettings />);
    expect(await screen.findByText('Календарь подключен', { selector: 'td div' })).toBeTruthy();
    expect(screen.getByText('Создание или обновление события', { selector: 'td div' })).toBeTruthy();
    expect(screen.getByText('future-operation')).toBeTruthy();
    expect(screen.getByText('Название от сервера')).toBeTruthy();
  });

  it.each(['google-calendar', 'yandex-calendar'])('distinguishes write failures from successful events for %s', async provider => {
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Событие создано.');
    const action = screen.getByLabelText('Действие');
    fireEvent.change(screen.getByLabelText('Провайдер'), { target: { value: provider } });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'success' } });
    fireEvent.change(action, { target: { value: 'upsert' } });
    expect(action.querySelector('option:checked')?.textContent).toBe('Ошибка создания или обновления события');
    expect(screen.getByText(/Для успешных операций выберите «Создание события» или «Обновление события»/)).toBeTruthy();
    for (const operation of ['create-event', 'update-event']) {
      fireEvent.change(action, { target: { value: operation } });
      expect(screen.queryByText(/Для успешных операций выберите/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Применить фильтры' }));
      await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenLastCalledWith(expect.objectContaining({
        provider, operation, status: 'success', page: 1,
      })));
      await screen.findByText('Событие создано.');
    }
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['ensure-calendars', 'Подготовка подключения', 'error'],
    ['connection-recovered', 'Синхронизация восстановлена', 'success'],
    ['upsert', 'Ошибка создания или обновления события', 'error'],
    ['delete-calendar-missing', 'Календарь уже отсутствует', 'success'],
    ['cleanup-user-calendars', 'Очистка календарей сотрудника', 'error'],
    ['disable-sync', 'Синхронизация отключена', 'success'],
  ])('filters Yandex diagnostics by %s and resets without changing sync settings', async (operation, label, status) => {
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Событие создано.');
    const action = screen.getByLabelText('Действие');
    fireEvent.change(screen.getByLabelText('Провайдер'), { target: { value: 'yandex-calendar' } });
    fireEvent.change(action, { target: { value: operation } });
    expect(action.querySelector('option:checked')?.textContent).toBe(label);
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: status } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить фильтры' }));
    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenLastCalledWith(expect.objectContaining({
      provider: 'yandex-calendar', operation, status, page: 1, pageSize: 25,
    })));
    await screen.findByText('Событие создано.');
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenLastCalledWith({ page: 1, pageSize: 25 }));
    expect(action).toHaveProperty('value', '');
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
  });

  it('loads calendar sync logs with selected filters', async () => {
    render(<CalendarSyncProviderSettings />);

    await screen.findByText('Фильтры журнала');
    fireEvent.change(screen.getByLabelText('Провайдер'), { target: { value: 'google-calendar' } });
    fireEvent.change(screen.getByLabelText('Сотрудник'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Действие'), { target: { value: 'update-task' } });
    fireEvent.change(screen.getByLabelText('Статус'), { target: { value: 'success' } });
    fireEvent.change(screen.getByLabelText('С даты и времени'), { target: { value: '2026-05-26T10:00' } });
    fireEvent.change(screen.getByLabelText('По дату и время'), { target: { value: '2026-05-26T18:00' } });
    fireEvent.change(screen.getByLabelText('Поиск'), { target: { value: 'документы' } });
    fireEvent.click(screen.getByRole('button', { name: 'Применить фильтры' }));

    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenLastCalledWith(expect.objectContaining({
      provider: 'google-calendar',
      status: 'success',
      operation: 'update-task',
      userId: 5,
      search: 'документы',
      page: 1,
      pageSize: 25,
    })));
  });

  it.each(['Применить фильтры', 'Сбросить', 'Обновить журнал', 'Обновить'])(
    'hides entries, parameters and pagination when access is denied through %s', async name => {
      render(<CalendarSyncProviderSettings />);
      await screen.findByText('Событие создано.');
      expect(screen.getByText(/Параметры: Синхронизация/)).toBeTruthy();
      apiMock.getCalendarSyncLogs.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
      fireEvent.click(screen.getByRole('button', { name }));
      expect(await screen.findByText('Нет доступа к журналу синхронизации.')).toBeTruthy();
      expect(screen.queryByText('Событие создано.')).toBeNull();
      expect(screen.queryByText(/Параметры: Синхронизация/)).toBeNull();
      expect(screen.queryByText('Событий синхронизации не найдено.')).toBeNull();
      expect(screen.queryByText('Событий на странице')).toBeNull();
    },
  );

  it('keeps a reopened journal denied if the closed screen later receives a success', async () => {
    const first = render(<CalendarSyncProviderSettings />);
    await screen.findByText('Событие создано.');
    const previous = await apiMock.getCalendarSyncLogs.mock.results.at(-1)?.value;
    const calls = apiMock.getCalendarSyncLogs.mock.calls.length;
    let finish!: (value: unknown) => void;
    apiMock.getCalendarSyncLogs.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить фильтры' }));
    await waitFor(() => expect(apiMock.getCalendarSyncLogs).toHaveBeenCalledTimes(calls + 1));
    first.unmount();
    apiMock.getCalendarSyncLogs.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Нет доступа к журналу синхронизации.');
    await act(async () => finish(previous));
    expect(screen.queryByText('Событие создано.')).toBeNull();
    expect(screen.queryByText(/Параметры: Синхронизация/)).toBeNull();
    expect(screen.queryByText('Событий на странице')).toBeNull();
    expect(screen.getByText('Нет доступа к журналу синхронизации.')).toBeTruthy();
    expect(apiMock.getCalendarSyncLogs).toHaveBeenCalledTimes(calls + 2);
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
  });

  it('discards a late journal success after a refusal on the general reload', async () => {
    render(<CalendarSyncProviderSettings />);
    await screen.findByText('Событие создано.');
    const previous = await apiMock.getCalendarSyncLogs.mock.results.at(-1)?.value;
    let finish!: (value: unknown) => void;
    apiMock.getCalendarSyncLogs.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить фильтры' }));
    expect(screen.queryByText('Событие создано.')).toBeNull();
    apiMock.getCalendarSyncSettings.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await screen.findByText('Нет доступа к журналу синхронизации.');
    await act(async () => finish(previous));
    expect(screen.queryByText('Событие создано.')).toBeNull();
    expect(screen.getByText('Нет доступа к журналу синхронизации.')).toBeTruthy();
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
  });

  it('distinguishes a failed journal read from an empty page and retries without saving', async () => {
    apiMock.getCalendarSyncLogs.mockRejectedValueOnce(new Error('offline'));
    render(<CalendarSyncProviderSettings />);
    await screen.findByText(/Не удалось загрузить журнал синхронизации/);
    expect(screen.queryByText('Событий синхронизации не найдено.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить журнал' }));
    await screen.findByText('Событие создано.');
    expect(screen.queryByText(/Не удалось загрузить журнал синхронизации/)).toBeNull();
    expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
  });

  it('shows a readable loading error', async () => {
    apiMock.getCalendarSyncProviders.mockRejectedValue(new Error('calendar api down'));

    render(<CalendarSyncProviderSettings />);

    expect(await screen.findByText(/calendar api down/i)).toBeTruthy();
  });

  describe('CAL-03 очередь синхронизации', () => {
    const failed: CalendarSyncQueueEntryDto = {
      id: '9223372036854775806', taskId: 51, provider: 'google-calendar', status: 'failed',
      attemptCount: 3, updatedAt: '2026-05-26T17:20:00Z', canRetry: true,
      message: 'Календарь отклонил операцию. Проверьте подключение и права перед повтором.',
    };
    const firstPage: CalendarSyncQueuePageDto = { pending: 3, nextBeforeId: null, items: [failed] };
    const region = () => within(screen.getByRole('region', { name: 'Очередь синхронизации' }));
    const retry = () => region().getByRole('button', { name: /Повторить синхронизацию задачи №51/ });
    const confirm = () => within(screen.getByRole('dialog', { name: 'Повторить синхронизацию?' }))
      .getByRole('button', { name: 'Поставить в очередь' });
    const open = async () => {
      render(<CalendarSyncProviderSettings />);
      fireEvent.click(await screen.findByRole('button', { name: 'Показать очередь' }));
      await region().findByText(failed.message);
    };

    beforeEach(() => {
      apiMock.getCalendarSyncQueue.mockReset().mockResolvedValue(firstPage);
      apiMock.retryCalendarSyncRequest.mockReset().mockResolvedValue(undefined);
    });

    it('loads a bounded page on demand, keeps the cursor exact and never links to a task', async () => {
      apiMock.getCalendarSyncQueue.mockResolvedValueOnce({
        pending: 4, nextBeforeId: failed.id,
        items: [
          { ...failed, id: '9223372036854775807', taskId: 52, provider: 'yandex-calendar',
            status: 'unknown-outcome', message: 'Сначала сверьте событие с задачей.' },
          failed,
        ],
      }).mockResolvedValueOnce({
        pending: 2, nextBeforeId: null, items: [
          { ...failed, id: '34', taskId: 53, provider: null, message: 'Проверьте подключение.' },
          { ...failed, id: '33', taskId: 54, canRetry: false, message: 'Повтор пока недоступен.' },
        ],
      });
      render(<CalendarSyncProviderSettings />);
      const show = await screen.findByRole('button', { name: 'Показать очередь' });
      expect(apiMock.getCalendarSyncQueue).not.toHaveBeenCalled();
      fireEvent.click(show);
      await region().findByText('В ожидании или в работе — 4');
      expect(region().getByText('Задача №52 · Яндекс Календарь')).toBeTruthy();
      expect(region().getByText('Результат не подтверждён')).toBeTruthy();
      expect(region().getAllByRole('button', { name: /Повторить синхронизацию/ })).toEqual([retry()]);
      expect(region().queryByRole('link')).toBeNull();
      fireEvent.click(region().getByRole('button', { name: 'Показать ещё' }));
      await region().findByText('Повтор пока недоступен.');
      expect(apiMock.getCalendarSyncQueue).toHaveBeenLastCalledWith(failed.id);
      expect(region().queryByText(failed.message)).toBeNull();
      expect(region().queryByRole('button', { name: /Повторить|Показать ещё/ })).toBeNull();
      expect(apiMock.retryCalendarSyncRequest).not.toHaveBeenCalled();
    });

    it.each(['google-calendar', 'yandex-calendar'] as const)('confirms a single retry for %s and reads the queue again', async provider => {
      apiMock.getCalendarSyncQueue.mockResolvedValueOnce({ ...firstPage, items: [{ ...failed, provider }] })
        .mockResolvedValueOnce({ pending: 4, nextBeforeId: null, items: [] });
      let finish!: () => void;
      apiMock.retryCalendarSyncRequest.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
      await open();
      fireEvent.click(retry());
      const prompt = within(screen.getByRole('dialog'));
      expect(prompt.getByText(/Актуальное состояние задачи №51/).textContent).toContain(
        provider === 'google-calendar' ? 'только в Google Calendar для доступных подключений'
          : 'только в Яндекс Календарь для доступных подключений',
      );
      fireEvent.click(prompt.getByRole('button', { name: 'Отмена' }));
      expect(apiMock.retryCalendarSyncRequest).not.toHaveBeenCalled();
      fireEvent.click(retry());
      const submit = confirm();
      act(() => { fireEvent.click(submit); fireEvent.click(submit); });
      expect(apiMock.retryCalendarSyncRequest).toHaveBeenCalledTimes(1);
      expect(apiMock.retryCalendarSyncRequest).toHaveBeenCalledWith(failed.id);
      expect(region().queryByText(/Повтор поставлен/)).toBeNull();
      expect(apiMock.getCalendarSyncQueue).toHaveBeenCalledTimes(1);
      await act(async () => { finish(); });
      await region().findByText('В ожидании или в работе — 4');
      expect(region().getByText(/Повтор поставлен в очередь/)).toBeTruthy();
      expect(region().getByText('Остановленных попыток нет.')).toBeTruthy();
      expect(apiMock.getCalendarSyncQueue).toHaveBeenCalledTimes(2);
      expect(apiMock.updateCalendarSyncSettings).not.toHaveBeenCalled();
    });

    it.each(['journal', 'queue', 'retry'])('clears sensitive content when %s is forbidden', async boundary => {
      await open();
      const denied = Object.assign(new Error('private-provider-response'), { status: 403 });
      if (boundary === 'retry') {
        apiMock.retryCalendarSyncRequest.mockRejectedValueOnce(denied);
        fireEvent.click(retry());
        fireEvent.click(confirm());
      } else if (boundary === 'queue') {
        apiMock.getCalendarSyncQueue.mockRejectedValueOnce(denied);
        fireEvent.click(region().getByRole('button', { name: 'Обновить очередь' }));
      } else {
        apiMock.getCalendarSyncLogs.mockRejectedValueOnce(new Error('HTTP 403 Forbidden private-provider-response'));
        fireEvent.click(screen.getByRole('button', { name: 'Обновить журнал' }));
      }
      await screen.findByText(/Нет доступа к .*журнал/);
      expect(screen.queryByRole('region', { name: 'Очередь синхронизации' })).toBeNull();
      expect(screen.queryByText('Событие создано.')).toBeNull();
      expect(screen.queryByText(/private-provider-response|Повтор поставлен/)).toBeNull();
    });

    it.each([409, 503])('stops a retry after HTTP %i and shows no raw error or success', async status => {
      apiMock.retryCalendarSyncRequest.mockRejectedValueOnce(new Error(`HTTP ${status} private-provider-response`));
      await open();
      fireEvent.click(retry());
      fireEvent.click(confirm());
      const alert = await region().findByRole('alert');
      expect(alert.textContent).toContain(status === 409 ? 'Запись изменилась' : 'не подтверждена');
      expect(region().queryByText(/private-provider-response|Повтор поставлен/)).toBeNull();
      expect(region().queryByRole('button', { name: /Повторить синхронизацию/ })).toBeNull();
      expect(apiMock.getCalendarSyncQueue).toHaveBeenCalledTimes(1);
    });

    it('does not submit the retry again when the follow-up read fails', async () => {
      await open();
      apiMock.getCalendarSyncQueue.mockRejectedValueOnce(new Error('private-provider-response'));
      fireEvent.click(retry());
      fireEvent.click(confirm());
      await region().findByText('Не удалось загрузить очередь. Повторите загрузку.');
      expect(region().getByText(/Повтор поставлен в очередь/)).toBeTruthy();
      expect(region().queryByText(/private-provider-response/)).toBeNull();
      fireEvent.click(region().getByRole('button', { name: 'Обновить очередь' }));
      await region().findByText(failed.message);
      expect(region().queryByText(/Повтор поставлен/)).toBeNull();
      expect(apiMock.retryCalendarSyncRequest).toHaveBeenCalledTimes(1);
    });

    it('discards a completed retry if the journal was refreshed while it was in flight', async () => {
      let finish!: () => void;
      apiMock.retryCalendarSyncRequest.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
      await open();
      fireEvent.click(retry());
      fireEvent.click(confirm());
      fireEvent.click(screen.getByRole('button', { name: 'Обновить журнал' }));
      await screen.findByRole('button', { name: 'Показать очередь' });
      await act(async () => { finish(); });
      expect(region().queryByText(/Повтор поставлен/)).toBeNull();
      expect(apiMock.getCalendarSyncQueue).toHaveBeenCalledTimes(1);
    });

    it('discards pending queue results and closes the confirmation when a role changes', async () => {
      await open();
      fireEvent.click(retry());
      const submit = confirm();
      act(() => {
        window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, {
          detail: { reason: 'user-role-changed', source: 'realtime' },
        }));
      });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText(failed.message)).toBeNull();
      fireEvent.click(submit);
      expect(apiMock.retryCalendarSyncRequest).not.toHaveBeenCalled();
    });

    it('drops a late queue page after the session changes', async () => {
      let finish!: (value: CalendarSyncQueuePageDto) => void;
      apiMock.getCalendarSyncQueue.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      render(<CalendarSyncProviderSettings />);
      fireEvent.click(await screen.findByRole('button', { name: 'Показать очередь' }));
      sharedTimezoneTestSession.replace('actor');
      await act(async () => { finish(firstPage); });
      expect(screen.queryByText(failed.message)).toBeNull();
      expect(apiMock.retryCalendarSyncRequest).not.toHaveBeenCalled();
    });
  });
});
