import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiHttpFailure } from '../../services/api';
import { documentCopyTestSession } from '../../test/documentCopySession';
import { GoogleCalendarPanel } from './GoogleCalendarPanel';
import { YandexCalendarPanel } from './YandexCalendarPanel';

const apiMock = vi.hoisted(() => ({
  getGoogleCalendarStatus: vi.fn(),
  getYandexCalendarStatus: vi.fn(),
  startGoogleCalendarAuth: vi.fn(),
  startYandexCalendarAuth: vi.fn(),
  updateGoogleCalendarSettings: vi.fn(),
  updateYandexCalendarSettings: vi.fn(),
  syncGoogleCalendarNow: vi.fn(),
  syncYandexCalendarNow: vi.fn(),
  disconnectGoogleCalendar: vi.fn(),
  disconnectYandexCalendar: vi.fn(),
  resolveGoogleCalendarChange: vi.fn(),
  resolveYandexCalendarChange: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
}));
const dialogMock = vi.hoisted(() => ({
  confirm: vi.fn(),
}));

vi.mock('../../services/api', async (loadActual) => ({
  ...await loadActual<typeof import('../../services/api')>(),
  apiService: apiMock,
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => toastMock,
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => dialogMock,
}));

describe('calendar profile panels', () => {
  const access = { scope: 'user:7', canView: true, canEdit: true };
  let session: ReturnType<typeof documentCopyTestSession>;
  beforeEach(() => {
    vi.clearAllMocks();
    for (const method of Object.values(apiMock)) method.mockReset();
    dialogMock.confirm.mockReset();
    session = documentCopyTestSession();
  });
  afterEach(() => session.restore());

  it.each([
    ['Google', 0],
    ['Google', 1],
    ['Yandex', 0],
    ['Yandex', 1],
  ] as const)('shows the correct outcome for %s sync with %s errors', async (provider, errorCount) => {
    const status = {
      isAvailable: true,
      googleOAuthReady: true,
      yandexOAuthReady: true,
      callbackUrl: 'https://crm.example.local/api/calendar/auth/callback',
      connection: {
        id: 1,
        googleEmail: 'user@example.local',
        yandexEmail: 'user@example.local',
        displayName: 'Synthetic user',
        isEnabled: true,
        syncEnabled: true,
        calendarMode: 'personal',
        conflictResolutionMode: 'latestWins',
        manualFullSyncCooldownMinutes: 10,
        manualFullSyncAvailableAt: null,
        createdAt: '2026-10-01T09:00:00Z',
        updatedAt: '2026-10-01T09:00:00Z',
        calendars: [],
      },
      recentLogs: [],
    };
    const message = errorCount > 0 ? 'Синхронизация завершена с ошибками.' : 'Синхронизация выполнена.';
    const getStatus = provider === 'Google' ? apiMock.getGoogleCalendarStatus : apiMock.getYandexCalendarStatus;
    const syncNow = provider === 'Google' ? apiMock.syncGoogleCalendarNow : apiMock.syncYandexCalendarNow;
    getStatus.mockResolvedValue(status);
    syncNow.mockResolvedValue({ status, message, processedTasks: errorCount > 0 ? 0 : 1, importedEvents: 0, errorCount });
    const Panel = provider === 'Google' ? GoogleCalendarPanel : YandexCalendarPanel;
    render(<Panel {...access} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Синхронизировать сейчас' }));

    await waitFor(() => expect(syncNow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(errorCount > 0 ? toastMock.error : toastMock.success).toHaveBeenCalledWith(message));
    expect(errorCount > 0 ? toastMock.success : toastMock.error).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Синхронизировать сейчас' }) as HTMLButtonElement).disabled).toBe(false);
  });

  describe.each([
    ['Google', GoogleCalendarPanel, apiMock.getGoogleCalendarStatus, apiMock.syncGoogleCalendarNow, apiMock.disconnectGoogleCalendar],
    ['Яндекс', YandexCalendarPanel, apiMock.getYandexCalendarStatus, apiMock.syncYandexCalendarNow, apiMock.disconnectYandexCalendar],
  ] as const)('CAL-03 · %s', (_, Panel, getStatus, syncNow, disconnect) => {
    const technical = 'ProviderException https://calendar.example.test/?code=synthetic-private';
    const connection = {
      id: 1, displayName: 'Рабочая учётная запись', isEnabled: true, syncEnabled: true, calendars: [],
      calendarMode: 'personal', conflictResolutionMode: 'latestWins',
    };
    const status = { isAvailable: true, googleOAuthReady: true, yandexOAuthReady: true, connection, recentLogs: [] };

    it('shows only a confirmed success and hides raw connection, calendar and log errors', async () => {
      const recentLogs = [
        ['success', 'connection-recovered'], ['error', 'upsert'], ['skip', 'deadline-request'],
        ['skipped', 'import'], ['success', 'skip'], ['warning', 'ensure-calendars'],
        ['unknown-outcome', 'delete-event'], [technical, technical],
      ].map(([state, operation], id) => ({
        id, createdAt: '2026-10-01T09:00:00Z', status: state, operation, message: technical,
      }));
      getStatus.mockResolvedValueOnce({
        ...status, recentLogs, connection: {
          ...connection, lastError: technical, calendars: [{ id: 1, name: 'Личный календарь', lastError: technical }],
        },
      });
      render(<Panel {...access} />);

      expect(await screen.findByText('Восстановление синхронизации')).toBeTruthy();
      expect(screen.getAllByText('Успешно')).toHaveLength(1);
      expect(screen.getAllByText('Пропущено')).toHaveLength(3);
      expect(screen.getByText('Ошибка')).toBeTruthy();
      expect(screen.getByText('Внимание')).toBeTruthy();
      expect(screen.getByText('Статус неизвестен')).toBeTruthy();
      expect(screen.getByText('Результат не подтверждён')).toBeTruthy();
      expect(screen.getByText('Создание или обновление события')).toBeTruthy();
      expect(screen.getByText('Не удалось выполнить операцию. Проверьте доступ к календарю.')).toBeTruthy();
      expect(screen.getByText('Ошибка синхронизации. Проверьте доступ к этому календарю.')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('Проверьте подключение и доступ к календарю.');
      expect(document.body.innerHTML).not.toContain('synthetic-private');
    });

    it('keeps review statuses distinct from a successful sync', async () => {
      const recentLogs = ['pending', 'superseded', 'accepted', 'rejected'].map((state, id) => ({
        id, createdAt: '2026-10-01T09:00:00Z', status: state, operation: 'review-external-change', message: technical,
      }));
      getStatus.mockResolvedValueOnce({ ...status, recentLogs });
      render(<Panel {...access} />);

      expect(await screen.findByText('На подтверждении')).toBeTruthy();
      expect(screen.getByText('Обновлено')).toBeTruthy();
      expect(screen.getByText('Подтверждено')).toBeTruthy();
      expect(screen.getByText('Отклонено')).toBeTruthy();
      expect(screen.queryByText('Успешно')).toBeNull();
    });

    it('distinguishes failed status reads from a disconnected account and retries only the read', async () => {
      getStatus.mockRejectedValueOnce(new Error(technical)).mockResolvedValueOnce(status)
        .mockRejectedValueOnce(new ApiHttpFailure(403, technical));
      render(<Panel {...access} />);

      expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить статус');
      expect(screen.queryByText(/Календарь не подключ[её]н/)).toBeNull();
      expect(screen.queryByText(/OAuth/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Обновить статус/ }));
      expect(await screen.findByText(connection.displayName)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Недостаточно прав');
      expect(screen.queryByText(connection.displayName)).toBeNull();
      expect(document.body.innerHTML).not.toContain('synthetic-private');
      expect(getStatus).toHaveBeenCalledTimes(3);
      expect(syncNow).not.toHaveBeenCalled();
      expect(disconnect).not.toHaveBeenCalled();
    });

    it('does not report successful sync for a failed or disabled connection despite a zero error counter', async () => {
      getStatus.mockResolvedValueOnce(status);
      syncNow.mockResolvedValueOnce({
        status: { ...status, connection: { ...connection, lastError: technical } }, errorCount: 0, message: technical,
      }).mockResolvedValueOnce({
        status: { ...status, connection: { ...connection, syncEnabled: false } }, errorCount: 0, message: technical,
      });
      render(<Panel {...access} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Синхронизировать сейчас' }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Синхронизация завершена с ошибками.'));
      fireEvent.click(screen.getByRole('button', { name: 'Синхронизировать сейчас' }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Синхронизация отключена. Проверьте настройки подключения.'));
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(JSON.stringify(toastMock.error.mock.calls)).not.toContain('synthetic-private');
    });

    it('offers safe recovery advice for sync throttling and unsuccessful disconnect', async () => {
      getStatus.mockResolvedValueOnce(status);
      syncNow.mockRejectedValueOnce(new ApiHttpFailure(429, technical));
      disconnect.mockRejectedValueOnce(new ApiHttpFailure(409, technical));
      dialogMock.confirm.mockResolvedValueOnce(true);
      render(<Panel {...access} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Синхронизировать сейчас' }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('повторите попытку позже')));
      fireEvent.click(screen.getByRole('button', { name: /^Отключить / }));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Не удалось отключить')));
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(JSON.stringify(toastMock.error.mock.calls)).not.toContain('synthetic-private');
      expect(screen.getByText(connection.displayName)).toBeTruthy();
    });
  });

  it.each(['lost', 'pending', 'unavailable', 'forbidden', 'conflict', 'offline', 'gateway', 'timeout',
    'offlineKeep', 'offlineRestore', 'offlineDelete'] as const)(
    'checks Yandex state once without replaying a decision after %s',
    async (mode) => {
      const offline = mode.startsWith('offline');
      const deleted = mode === 'offlineDelete' || mode === 'offlineRestore';
      const chooseExternal = mode !== 'offlineKeep' && mode !== 'offlineRestore';
      const externalLabel = deleted ? 'Подтвердить удаление события' : 'Принять изменения';
      const crmLabel = deleted ? 'Восстановить событие' : 'Оставить версию CRM';
      if (deleted && chooseExternal) dialogMock.confirm.mockResolvedValueOnce(true);
      const crmVersion = '2026-12-03T13:42:21.123456Z';
      const status = {
        isAvailable: true, yandexOAuthReady: true, recentLogs: [],
        connection: { isEnabled: true, syncEnabled: true, calendars: [] },
        pendingChanges: [{ id: 41, taskId: 17, crmTitle: 'Версия до правки', title: 'Версия после правки',
          deleted, crmVersion, crmStartAt: crmVersion, crmDurationMinutes: 60,
          descriptionChanged: !deleted, crmDescription: 'Старое описание', description: 'Новое описание' }],
      };
      const error = mode === 'forbidden' ? new ApiHttpFailure(403, 'Нет прав')
        : mode === 'conflict' ? new ApiHttpFailure(409, 'Версия изменилась')
        : mode === 'unavailable' ? new ApiHttpFailure(503, 'Проверка временно недоступна', 'YandexCalendarReviewUnavailable')
        : mode === 'gateway' ? new ApiHttpFailure(503, 'Прокси недоступен')
        : mode === 'timeout' ? new ApiHttpFailure(408, 'Истекло время ожидания')
        : new TypeError('Failed to fetch');
      apiMock.getYandexCalendarStatus.mockResolvedValueOnce(status);
      if (offline) apiMock.getYandexCalendarStatus.mockRejectedValueOnce(new Error('no response'));
      else apiMock.getYandexCalendarStatus.mockResolvedValue(mode === 'pending' || mode === 'unavailable'
        ? status : { ...status, pendingChanges: [] });
      apiMock.resolveYandexCalendarChange.mockRejectedValueOnce(error);
      render(<YandexCalendarPanel {...access} />);
      const refresh = await screen.findByRole('button', { name: 'Обновить статус' }) as HTMLButtonElement;
      if (offline) {
        fireEvent.click(await screen.findByRole('combobox', { name: /Синхронизация/ }));
        fireEvent.click(await screen.findByRole('option', { name: 'Остановлена' }));
      }
      fireEvent.click(await screen.findByRole('button', { name: chooseExternal ? externalLabel : crmLabel }));
      expect(refresh.disabled).toBe(true);
      fireEvent.click(refresh);
      if (mode === 'conflict' || mode === 'forbidden' || mode === 'unavailable') {
        await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
      } else {
        await waitFor(() => expect(toastMock.info).toHaveBeenCalledTimes(1));
        expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('подтвердить'));
        expect(toastMock.error).not.toHaveBeenCalled();
      }
      if (mode === 'forbidden') {
        expect(await screen.findByRole('alert')).toBeTruthy();
      } else {
        await waitFor(() => expect((screen.getByRole('button', { name: 'Обновить статус' }) as HTMLButtonElement).disabled).toBe(false));
      }
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledTimes(1);
      expect(apiMock.getYandexCalendarStatus).toHaveBeenCalledTimes(mode === 'forbidden' ? 1 : 2);
      expect(toastMock.success).not.toHaveBeenCalled();
      const pending = screen.queryByRole('region', { name: 'Изменения на подтверждение' });
      if (['lost', 'gateway', 'timeout', 'conflict', 'forbidden'].includes(mode)) expect(pending).toBeNull();
      else expect(pending).toBeTruthy();
      if (offline) {
        const accept = screen.getByRole('button', { name: externalLabel }) as HTMLButtonElement;
        const keep = screen.getByRole('button', { name: crmLabel }) as HTMLButtonElement;
        expect(accept.disabled).toBe(true);
        expect(keep.disabled).toBe(true);
        expect(screen.getByRole('status').textContent).toContain('Обновите статус');
        fireEvent.click(keep);
        apiMock.getYandexCalendarStatus.mockRejectedValueOnce(new Error('offline'));
        fireEvent.click(refresh);
        await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1));
        expect(accept.disabled).toBe(true);
        const freshVersion = '2026-12-03T13:42:22.654321Z';
        apiMock.getYandexCalendarStatus.mockResolvedValueOnce({
          ...status, pendingChanges: [{ ...status.pendingChanges[0], crmVersion: freshVersion }],
        });
        fireEvent.click(refresh);
        expect(refresh.disabled).toBe(true);
        fireEvent.click(accept);
        await waitFor(() => expect(accept.disabled).toBe(false));
        expect(screen.queryByRole('status')).toBeNull();
        expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledTimes(1);
        expect(apiMock.getYandexCalendarStatus).toHaveBeenCalledTimes(4);
        expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledWith(41, chooseExternal, crmVersion);
        expect(screen.getByRole('combobox', { name: /Синхронизация/ }).textContent).toContain('Остановлена');

        apiMock.resolveYandexCalendarChange.mockResolvedValueOnce({ ...status, pendingChanges: [] });
        fireEvent.click(keep);
        await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1));
        expect(apiMock.resolveYandexCalendarChange.mock.calls).toEqual([
          [41, chooseExternal, crmVersion], [41, false, freshVersion],
        ]);
        expect(screen.queryByRole('region', { name: 'Изменения на подтверждение' })).toBeNull();
      }
    },
  );

  describe('CAL-07', () => {
    const connection = {
      id: 1, displayName: 'Календарь сотрудника', isEnabled: true, syncEnabled: true,
      calendarMode: 'personal', conflictResolutionMode: 'latestWins', calendars: [],
    };
    const status = { isAvailable: true, googleOAuthReady: true, yandexOAuthReady: true, connection, recentLogs: [] };
    const crmVersion = '2026-12-03T13:42:21.123456Z';
    const proposal = {
      id: 41, taskId: 17, crmTitle: 'Старая версия CRM', title: 'Правка из календаря', deleted: false,
      crmVersion, crmStartAt: crmVersion, crmDurationMinutes: 60,
      descriptionChanged: true, crmDescription: 'Описание из CRM', description: 'Предложенное описание',
    };
    const review = { ...status, pendingChanges: [proposal] };
    const deletion = { ...status, pendingChanges: [{ ...proposal, deleted: true }] };
    const googleChange = {
      ...proposal, crmStatus: 'inProgress', status: 'waiting', calendarName: 'Мой календарь',
      startAt: '2026-12-04T13:42:21Z', durationMinutes: 45,
    };
    const googleReview = { ...status, pendingChanges: [googleChange] };
    const googleDeletion = { ...status, pendingChanges: [{ ...googleChange, deleted: true, status: null }] };
    const noPending = { ...status, pendingChanges: [] };
    const google = { Panel: GoogleCalendarPanel, getStatus: apiMock.getGoogleCalendarStatus, disconnect: apiMock.disconnectGoogleCalendar };
    const yandex = { Panel: YandexCalendarPanel, getStatus: apiMock.getYandexCalendarStatus, disconnect: apiMock.disconnectYandexCalendar };

    function expectNoMutation() {
      for (const method of [
        apiMock.disconnectGoogleCalendar, apiMock.disconnectYandexCalendar,
        apiMock.resolveGoogleCalendarChange, apiMock.resolveYandexCalendarChange,
        apiMock.syncGoogleCalendarNow, apiMock.syncYandexCalendarNow, apiMock.updateGoogleCalendarSettings,
        apiMock.updateYandexCalendarSettings, apiMock.startGoogleCalendarAuth, apiMock.startYandexCalendarAuth,
      ]) expect(method).not.toHaveBeenCalled();
    }

    describe.each([
      { provider: 'Google', ...google },
      { provider: 'Yandex', ...yandex },
    ])('$provider', ({ provider, Panel, getStatus, disconnect }) => {
      it.each(['view revoked', 'logout'])('renders nothing and never reads the status on %s', mode => {
        if (mode === 'logout') session.replace('logout');
        const { container } = render(<Panel {...access} canView={mode !== 'view revoked'} />);
        expect(container.childElementCount).toBe(0);
        expect(getStatus).not.toHaveBeenCalled();
        expectNoMutation();
      });

      it('permits only status reads when calendar editing is forbidden', async () => {
        getStatus.mockResolvedValueOnce(provider === 'Google' ? googleReview : review)
          .mockResolvedValueOnce({ ...status, connection: null });
        render(<Panel {...access} canEdit={false} />);
        expect(await screen.findByText(connection.displayName)).toBeTruthy();
        expect(screen.getByText(/Только просмотр. Для изменений нужны права редактирования календаря/)).toBeTruthy();
        const actions = [/^Отключить /, /^Синхронизировать сейчас$/, /^Сохранить настройки$/,
          /^Принять изменения$/, /^Оставить версию CRM$/];
        if (provider === 'Yandex') expect(screen.getByText(proposal.description)).toBeTruthy();
        else expect(screen.queryByText(proposal.description)).toBeNull();
        for (const name of actions) {
          const button = screen.getByRole('button', { name });
          expect(button).toHaveProperty('disabled', true);
          fireEvent.click(button);
        }
        fireEvent.click(screen.getByRole('button', { name: 'Обновить статус' }));
        const connect = await screen.findByRole('button', { name: 'Подключить' });
        expect(connect).toHaveProperty('disabled', true);
        fireEvent.click(connect);
        expect(getStatus).toHaveBeenCalledTimes(2);
        expect(dialogMock.confirm).not.toHaveBeenCalled();
        expectNoMutation();
      });

      it('ignores the previous status when a new owner has already loaded', async () => {
        let finish!: (value: typeof status) => void;
        getStatus.mockReturnValueOnce(new Promise<typeof status>(resolve => { finish = resolve; }))
          .mockResolvedValueOnce({ ...status, connection: { ...connection, displayName: 'Новый сотрудник' } });
        const { rerender } = render(<Panel {...access} />);
        expect(getStatus).toHaveBeenCalledTimes(1);
        rerender(<Panel {...access} scope="user:8" />);
        await screen.findByText('Новый сотрудник');
        await act(async () => finish(status));
        expect(screen.queryByText(connection.displayName)).toBeNull();
        expect(screen.getByText('Новый сотрудник')).toBeTruthy();
        expectNoMutation();
      });

      it('disconnects once after approval and keeps the connection after cancellation', async () => {
        getStatus.mockResolvedValueOnce(status);
        dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        disconnect.mockResolvedValueOnce({ ...status, connection: null });
        render(<Panel {...access} />);
        const button = await screen.findByRole('button', { name: /^Отключить / });
        fireEvent.click(button);
        await waitFor(() => expect(button).toHaveProperty('disabled', false));
        expectNoMutation();
        fireEvent.click(button);
        await screen.findByRole('button', { name: 'Подключить' });
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(toastMock.success).toHaveBeenCalledTimes(1);
      });
    });

    describe.each([
      { action: 'Google disconnect', ...google, button: /^Отключить /, initial: status },
      { action: 'Yandex disconnect', ...yandex, button: /^Отключить /, initial: status },
      { action: 'Google event deletion', ...google, button: /^Подтвердить удаление события$/, initial: googleDeletion },
      { action: 'Yandex event deletion', ...yandex, button: /^Подтвердить удаление события$/, initial: deletion },
    ])('$action', ({ Panel, getStatus, button, initial }) => {
      it.each(['unmount', 'login', 'scope', 'edit revoked'])('drops an outstanding confirmation after %s', async mode => {
        let approve!: (value: boolean) => void;
        dialogMock.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => { approve = resolve; }));
        getStatus.mockResolvedValue(initial);
        const view = render(<Panel {...access} />);
        fireEvent.click(await screen.findByRole('button', { name: button }));
        expect(dialogMock.confirm).toHaveBeenCalledTimes(1);
        const signal = dialogMock.confirm.mock.calls[0][0].signal as AbortSignal;
        expect(signal.aborted).toBe(false);
        for (const name of [button, /^Синхронизировать сейчас$/, /^Обновить статус$/]) {
          expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);
        }
        if (mode === 'unmount') view.unmount();
        else if (mode === 'login') session.replace();
        else if (mode === 'scope') view.rerender(<Panel {...access} scope="user:8" />);
        else view.rerender(<Panel {...access} canEdit={false} />);
        if (mode !== 'login') expect(signal.aborted).toBe(true);

        // Resolve even an aborted dialog to model a confirmation already queued in the browser.
        await act(async () => approve(true));
        expectNoMutation();
        expect(toastMock.success).not.toHaveBeenCalled();
        expect(toastMock.error).not.toHaveBeenCalled();
      });
    });

    it('saves manual confirmation for Google only after explicit selection and explains deletion', async () => {
      google.getStatus.mockResolvedValueOnce(status);
      const manual = { ...connection, conflictResolutionMode: 'manualConfirmation' };
      apiMock.updateGoogleCalendarSettings.mockResolvedValueOnce({ ...status, connection: manual });
      render(<GoogleCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('combobox', { name: /^Правило конфликтов Google Calendar/ }));
      fireEvent.click(await screen.findByRole('option', { name: 'Подтверждать изменения вручную' }));
      expect(screen.getByText(/синхронизация события отключится, а задача останется в CRM/)).toBeTruthy();
      expectNoMutation();
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
      await waitFor(() => expect(apiMock.updateGoogleCalendarSettings).toHaveBeenCalledExactlyOnceWith({
        isEnabled: true, syncEnabled: true, calendarMode: 'personal', syncFromDate: null, conflictResolutionMode: 'manualConfirmation',
      }));
      expect(apiMock.updateYandexCalendarSettings).not.toHaveBeenCalled();
      expect(apiMock.syncGoogleCalendarNow).not.toHaveBeenCalled();
      expect(apiMock.resolveGoogleCalendarChange).not.toHaveBeenCalled();
    });

    it('keeps the effective Google conflict mode when the server requires manual confirmation', async () => {
      google.getStatus.mockResolvedValueOnce(status);
      apiMock.updateGoogleCalendarSettings.mockResolvedValueOnce({
        ...status, connection: { ...connection, conflictResolutionMode: 'manualConfirmation' },
      });
      render(<GoogleCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Сохранить настройки' }));
      await screen.findByRole('combobox', { name: /Правило конфликтов Google Calendar.*Подтверждать изменения вручную/ });
      expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('действующее правило'));
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it.each([null, 'inProgress'])('omits an unchanged Google status (%s) from the comparison', async nextStatus => {
      google.getStatus.mockResolvedValueOnce({ ...status, pendingChanges: [{ ...googleChange, status: nextStatus }] });
      render(<GoogleCalendarPanel {...access} />);
      await screen.findByText('Версия Google Calendar');
      expect(screen.queryByText('В работе')).toBeNull();
      expectNoMutation();
    });

    it('hides Google proposals while sync is disabled even when a stale response contains them', async () => {
      google.getStatus.mockResolvedValueOnce({ ...googleReview, connection: { ...connection, syncEnabled: false } });
      render(<GoogleCalendarPanel {...access} />);
      await screen.findByText(connection.displayName);
      expect(screen.queryByText(proposal.title)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Принять изменения' })).toBeNull();
      expectNoMutation();
    });

    it.each([true, false])('reviews a pending Google edit even after switching modes (accept: %s)', async accept => {
      google.getStatus.mockResolvedValueOnce(googleReview);
      apiMock.resolveGoogleCalendarChange.mockResolvedValueOnce(noPending);
      render(<GoogleCalendarPanel {...access} />);
      expect(await screen.findByText('Версия Google Calendar')).toBeTruthy();
      for (const text of ['Google Calendar · Мой календарь', proposal.title, 'В работе', 'Ожидает', /· 45 мин/]) {
        expect(screen.getByText(text)).toBeTruthy();
      }
      for (const text of [proposal.description, proposal.crmDescription, 'inProgress', 'waiting', 'Версия Яндекс.Календаря']) {
        expect(screen.queryByText(text)).toBeNull();
      }
      expectNoMutation();
      fireEvent.click(screen.getByRole('button', { name: accept ? 'Принять изменения' : 'Оставить версию CRM' }));
      await waitFor(() => expect(screen.queryByText(proposal.title)).toBeNull());
      expect(apiMock.resolveGoogleCalendarChange).toHaveBeenCalledExactlyOnceWith(41, accept, crmVersion);
      expect(apiMock.resolveYandexCalendarChange).not.toHaveBeenCalled();
      expect(dialogMock.confirm).not.toHaveBeenCalled();
    });

    it.each([true, false])('confirms only acceptance of Google event deletion (accept: %s)', async accept => {
      google.getStatus.mockResolvedValueOnce(googleDeletion);
      apiMock.resolveGoogleCalendarChange.mockResolvedValueOnce(noPending);
      dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      render(<GoogleCalendarPanel {...access} />);
      expect(await screen.findByText(/Событие удалено в Google Calendar.*Задача останется в CRM/)).toBeTruthy();
      const button = screen.getByRole('button', { name: accept ? 'Подтвердить удаление события' : 'Восстановить событие' });
      if (accept) {
        fireEvent.click(button);
        await waitFor(() => expect(button).toHaveProperty('disabled', false));
        expectNoMutation();
      }
      fireEvent.click(button);
      await waitFor(() => expect(apiMock.resolveGoogleCalendarChange).toHaveBeenCalledExactlyOnceWith(41, accept, crmVersion));
      expect(dialogMock.confirm).toHaveBeenCalledTimes(accept ? 2 : 0);
      expect(apiMock.resolveYandexCalendarChange).not.toHaveBeenCalled();
    });

    it('explains a workflow refusal without replaying the decision or showing private details', async () => {
      google.getStatus.mockResolvedValueOnce(googleReview).mockResolvedValueOnce(googleReview);
      apiMock.resolveGoogleCalendarChange.mockRejectedValueOnce(
        new ApiHttpFailure(409, 'synthetic-private', { code: 'calendarTaskPolicy' }),
      );
      render(<GoogleCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      await waitFor(() => expect(google.getStatus).toHaveBeenCalledTimes(2));
      expect(toastMock.error).toHaveBeenCalledExactlyOnceWith(
        'Изменение не применено. Проверьте срок, статус и согласование в карточке задачи.',
      );
      expect(apiMock.resolveGoogleCalendarChange).toHaveBeenCalledTimes(1);
    });

    it.each([401, 403, 404, 409])('retires a refused Google proposal after HTTP %s without replay', async code => {
      google.getStatus.mockResolvedValueOnce(googleReview);
      if (code === 404 || code === 409) google.getStatus.mockResolvedValueOnce(noPending);
      apiMock.resolveGoogleCalendarChange.mockRejectedValueOnce(new ApiHttpFailure(code, 'synthetic-private'));
      render(<GoogleCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      if (code === 401 || code === 403) await screen.findByRole('alert');
      else await waitFor(() => expect(google.getStatus).toHaveBeenCalledTimes(2));
      expect(google.getStatus).toHaveBeenCalledTimes(code === 401 || code === 403 ? 1 : 2);
      expect(screen.queryByText(proposal.title)).toBeNull();
      expect(document.body.textContent).not.toContain('synthetic-private');
      expect(JSON.stringify(toastMock.error.mock.calls)).not.toContain('synthetic-private');
      expect(apiMock.resolveGoogleCalendarChange).toHaveBeenCalledTimes(1);
      expect(apiMock.resolveYandexCalendarChange).not.toHaveBeenCalled();
      expect(toastMock.success).not.toHaveBeenCalled();
    });

    it('does not display an older decision response or report success after replacing the profile', async () => {
      let finish!: (value: typeof review) => void;
      yandex.getStatus.mockResolvedValueOnce(review)
        .mockResolvedValueOnce({ ...noPending, connection: { ...connection, displayName: 'Новый профиль' } });
      apiMock.resolveYandexCalendarChange.mockReturnValueOnce(new Promise<typeof review>(resolve => { finish = resolve; }));
      const { rerender } = render(<YandexCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledExactlyOnceWith(41, true, crmVersion);
      expect(screen.getByRole('button', { name: 'Оставить версию CRM' })).toHaveProperty('disabled', true);
      rerender(<YandexCalendarPanel {...access} scope="user:8" />);
      await screen.findByText('Новый профиль');
      await act(async () => finish(review));
      expect(screen.getByText('Новый профиль')).toBeTruthy();
      expect(screen.queryByText(proposal.description)).toBeNull();
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(yandex.getStatus).toHaveBeenCalledTimes(2);
    });

    const expectProposalCleared = () => {
      expect(screen.queryByRole('region', { name: 'Изменения на подтверждение' })).toBeNull();
      for (const text of [proposal.crmTitle, proposal.title, proposal.crmDescription, proposal.description, 'synthetic-private']) {
        expect(document.body.textContent).not.toContain(text);
      }
      expect(screen.queryByRole('button', { name: 'Принять изменения' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Оставить версию CRM' })).toBeNull();
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledExactlyOnceWith(41, true, crmVersion);
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(JSON.stringify(toastMock.error.mock.calls)).not.toContain('synthetic-private');
    };

    it.each([401, 403])('retires a Yandex proposal after HTTP %s and retries only the status on request', async code => {
      yandex.getStatus.mockResolvedValueOnce(review).mockResolvedValueOnce(noPending);
      apiMock.resolveYandexCalendarChange.mockRejectedValueOnce(new ApiHttpFailure(code, 'synthetic-private'));
      render(<YandexCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(code === 401 ? 'Сессия истекла' : 'Недостаточно прав');
      expect(screen.queryByText(connection.displayName)).toBeNull();
      expect(yandex.getStatus).toHaveBeenCalledTimes(1);
      expectProposalCleared();
      fireEvent.click(screen.getByRole('button', { name: /Обновить статус/ }));
      await screen.findByText(connection.displayName);
      expect(yandex.getStatus).toHaveBeenCalledTimes(2);
      expectProposalCleared();
    });

    it.each([404, 409])('hides a stale Yandex proposal throughout a failed refresh after HTTP %s', async code => {
      let failRefresh!: (error: Error) => void;
      yandex.getStatus.mockResolvedValueOnce(review)
        .mockReturnValueOnce(new Promise((_, reject) => { failRefresh = reject; }))
        .mockResolvedValueOnce(noPending);
      apiMock.resolveYandexCalendarChange.mockRejectedValueOnce(new ApiHttpFailure(code, 'synthetic-private'));
      render(<YandexCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      await waitFor(() => expect(yandex.getStatus).toHaveBeenCalledTimes(2));
      expectProposalCleared();
      await act(async () => failRefresh(new Error('synthetic-private')));
      await screen.findByRole('alert');
      expectProposalCleared();
      fireEvent.click(screen.getByRole('button', { name: /Обновить статус/ }));
      await screen.findByText(connection.displayName);
      expect(yandex.getStatus).toHaveBeenCalledTimes(3);
      expectProposalCleared();
    });

    it('requires a new decision for the refreshed Yandex proposal and uses its exact version', async () => {
      const nextVersion = '2026-12-03T13:42:21.123457Z';
      const next = { ...proposal, id: 42, crmVersion: nextVersion, description: 'Новое предложение' };
      yandex.getStatus.mockResolvedValueOnce(review).mockResolvedValueOnce({ ...status, pendingChanges: [next] });
      apiMock.resolveYandexCalendarChange.mockRejectedValueOnce(new ApiHttpFailure(409, 'synthetic-private'))
        .mockResolvedValueOnce(noPending);
      render(<YandexCalendarPanel {...access} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Принять изменения' }));
      await screen.findByText(next.description);
      expect(screen.queryByText(proposal.description)).toBeNull();
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledExactlyOnceWith(41, true, crmVersion);
      fireEvent.click(screen.getByRole('button', { name: 'Оставить версию CRM' }));
      await waitFor(() => expect(screen.queryByText(next.description)).toBeNull());
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledTimes(2);
      expect(apiMock.resolveYandexCalendarChange).toHaveBeenLastCalledWith(42, false, nextVersion);
      expect(toastMock.success).toHaveBeenCalledTimes(1);
    });
  });

  it('explains why Google Calendar is unavailable when disabled by admin', async () => {
    apiMock.getGoogleCalendarStatus.mockResolvedValue({
      isAvailable: false,
      googleOAuthReady: true,
      callbackUrl: 'https://crm.example.com/api/google-calendar/auth/callback',
      connection: null,
      recentLogs: [],
    });

    render(<GoogleCalendarPanel {...access} />);

    await waitFor(() => expect(apiMock.getGoogleCalendarStatus).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Интеграция отключена администратором и сейчас недоступна для подключения.')).toBeTruthy();
    expect(screen.getByText('Google Calendar')).toBeTruthy();
  });

  it.each([false, true])('submits an explicit Yandex decision (deletion: %s)', async (deleted) => {
    const crmVersion = '2026-12-03T13:42:21.123456Z';
    const status = {
      isAvailable: true, yandexOAuthReady: true, recentLogs: [],
      connection: { isEnabled: true, syncEnabled: true, calendars: [] },
      pendingChanges: [{ id: 41, taskId: 17, crmTitle: 'Версия до правки', title: 'Версия после правки',
        deleted, crmVersion, crmStartAt: crmVersion, crmDurationMinutes: 60,
        descriptionChanged: !deleted, crmDescription: 'Старое описание', description: 'Новое описание' }],
    };
    apiMock.getYandexCalendarStatus.mockResolvedValue(status);
    apiMock.resolveYandexCalendarChange.mockResolvedValue({ ...status, pendingChanges: [] });
    dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<YandexCalendarPanel {...access} />);

    const button = await screen.findByRole('button', { name: deleted ? 'Подтвердить удаление события' : 'Принять изменения' });
    if (deleted) {
      fireEvent.click(button);
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      expect(apiMock.resolveYandexCalendarChange).not.toHaveBeenCalled();
    } else {
      expect(screen.getByText('Новое описание')).toBeTruthy();
    }
    fireEvent.click(button);
    await waitFor(() => expect(apiMock.resolveYandexCalendarChange).toHaveBeenCalledWith(41, true, crmVersion));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Изменения на подтверждение' })).toBeNull());
  });

  it('explains why Yandex Calendar is unavailable when disabled by admin', async () => {
    apiMock.getYandexCalendarStatus.mockResolvedValue({
      isAvailable: false,
      yandexOAuthReady: true,
      callbackUrl: 'https://crm.example.com/api/yandex-calendar/auth/callback',
      connection: null,
      recentLogs: [],
    });

    render(<YandexCalendarPanel {...access} />);

    await waitFor(() => expect(apiMock.getYandexCalendarStatus).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Интеграция отключена администратором и сейчас недоступна для подключения.')).toBeTruthy();
    expect(screen.getByText('Яндекс.Календарь')).toBeTruthy();
  });

  it('disables Google manual sync button while full sync cooldown is active', async () => {
    apiMock.getGoogleCalendarStatus.mockResolvedValue({
      isAvailable: true,
      googleOAuthReady: true,
      callbackUrl: 'https://crm.example.com/api/google-calendar/auth/callback',
      connection: {
        id: 1,
        googleEmail: 'user@example.com',
        displayName: 'User',
        isEnabled: true,
        syncEnabled: true,
        calendarMode: 'personal',
        conflictResolutionMode: 'latestWins',
        lastFullSyncAt: '2999-01-01T10:00:00Z',
        lastIncrementalSyncAt: '2999-01-01T10:00:00Z',
        manualFullSyncCooldownMinutes: 10,
        manualFullSyncAvailableAt: '2999-01-01T10:10:00Z',
        createdAt: '2999-01-01T09:00:00Z',
        updatedAt: '2999-01-01T10:00:00Z',
        calendars: [],
      },
      recentLogs: [],
    });

    render(<GoogleCalendarPanel {...access} />);

    const syncButton = await screen.findByRole('button', { name: /Повторную полную синхронизацию можно запустить после/i });

    expect((syncButton as HTMLButtonElement).disabled).toBe(true);
  });
});
