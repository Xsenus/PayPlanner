import { documentCopyTestSession } from '../../test/documentCopySession';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, afterEach, onTestFinished } from 'vitest';
let sharedTimezoneTestSession: ReturnType<typeof documentCopyTestSession>;
beforeEach(() => { sharedTimezoneTestSession = documentCopyTestSession(); });
afterEach(() => sharedTimezoneTestSession.restore());

import { YandexDisk } from './YandexDisk';
import type { YandexDiskListResponseDto, YandexDiskResourceDto } from '../../services/api';

const mocks = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  confirmMock: vi.fn(),
  getYandexDiskConnectionsMock: vi.fn(),
  upsertYandexDiskConnectionMock: vi.fn(),
  startYandexDiskAuthMock: vi.fn(),
  getYandexDiskAuthStatusMock: vi.fn(),
  deleteYandexDiskConnectionMock: vi.fn(),
  testYandexDiskConnectionByIdMock: vi.fn(),
  listYandexDiskResourcesMock: vi.fn(),
  getYandexDiskCapacityMock: vi.fn(),
  createYandexDiskFolderMock: vi.fn(),
  copyYandexDiskResourceMock: vi.fn(),
  moveYandexDiskResourceMock: vi.fn(),
  deleteYandexDiskResourceMock: vi.fn(),
  uploadYandexDiskFileMock: vi.fn(),
  downloadYandexDiskFileMock: vi.fn(),
  getYandexDiskTextFileMock: vi.fn(),
  saveYandexDiskTextFileMock: vi.fn(),
  getYandexDiskCrmSyncSettingsMock: vi.fn(),
  getYandexDiskCrmSyncPreviewMock: vi.fn(),
  getYandexDiskCrmSyncStatusMock: vi.fn(),
  updateYandexDiskCrmSyncSettingsMock: vi.fn(),
  getUserSettingMock: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 1, role: { id: 1, name: 'admin' } },
  }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => ({
    yandexDisk: {
      canView: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      viewScope: 'all',
    },
  }),
}));

vi.mock('../../hooks/useToast', () => ({
  useToast: () => ({
    success: mocks.toastSuccessMock,
    error: mocks.toastErrorMock,
  }),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: mocks.confirmMock,
    alert: vi.fn(),
  }),
}));

vi.mock('../../services/api', () => ({
  apiService: {
    getYandexDiskConnections: mocks.getYandexDiskConnectionsMock,
    upsertYandexDiskConnection: mocks.upsertYandexDiskConnectionMock,
    startYandexDiskAuth: mocks.startYandexDiskAuthMock,
    getYandexDiskAuthStatus: mocks.getYandexDiskAuthStatusMock,
    deleteYandexDiskConnection: mocks.deleteYandexDiskConnectionMock,
    testYandexDiskConnectionById: mocks.testYandexDiskConnectionByIdMock,
    listYandexDiskResources: mocks.listYandexDiskResourcesMock,
    getYandexDiskCapacity: mocks.getYandexDiskCapacityMock,
    createYandexDiskFolder: mocks.createYandexDiskFolderMock,
    copyYandexDiskResource: mocks.copyYandexDiskResourceMock,
    moveYandexDiskResource: mocks.moveYandexDiskResourceMock,
    deleteYandexDiskResource: mocks.deleteYandexDiskResourceMock,
    uploadYandexDiskFile: mocks.uploadYandexDiskFileMock,
    downloadYandexDiskFile: mocks.downloadYandexDiskFileMock,
    getYandexDiskTextFile: mocks.getYandexDiskTextFileMock,
    saveYandexDiskTextFile: mocks.saveYandexDiskTextFileMock,
    getYandexDiskCrmSyncSettings: mocks.getYandexDiskCrmSyncSettingsMock,
    getYandexDiskCrmSyncPreview: mocks.getYandexDiskCrmSyncPreviewMock,
    getYandexDiskCrmSyncStatus: mocks.getYandexDiskCrmSyncStatusMock,
    updateYandexDiskCrmSyncSettings: mocks.updateYandexDiskCrmSyncSettingsMock,
    getUserSetting: mocks.getUserSettingMock,
  },
}));

function buildConnection(overrides = {}) {
  return {
    id: 'ya-main',
    name: 'Я.Диск основной',
    isEnabled: true,
    isConfigured: true,
    requiresReconnect: false,
    rootPath: 'disk:/PayPlanner',
    tokenPreview: 'ya-t...1234',
    updatedAt: '2026-06-01T11:00:00+07:00',
    ...overrides,
  };
}

function buildSyncSettings() {
  return {
    enabled: false,
    syncInvoices: true,
    syncActs: true,
    syncContracts: true,
    syncCaseDocuments: true,
    syncTaskFiles: false,
    overwriteExisting: false,
    conflictResolutionMode: 'yandexDiskMaster',
    conflictResolutionModeText: 'Я.Диск главный',
    folderTemplate: 'CRM/{clientName}/{caseNumber}/{documentType}',
    fileNameTemplate: '{documentDate}-{documentNumber}-{documentTitle}',
    updatedAt: '2026-06-01T11:00:00+07:00',
    availableTokens: ['clientName', 'caseNumber'],
  };
}

function resource(name: string, path = `/${name}`, type: YandexDiskResourceDto['type'] = 'file') {
  return { name, path, fullPath: `disk:/PayPlanner${path}`, type };
}

function filePage(path: string, items: YandexDiskResourceDto[], offset = 0, total = items.length): YandexDiskListResponseDto {
  return { current: resource('Папка', path, 'dir'), items, limit: 100, offset, total };
}

describe('YandexDisk', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirmMock.mockResolvedValue(true);
    mocks.getUserSettingMock.mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    mocks.getYandexDiskConnectionsMock.mockResolvedValue({
      connections: [
        buildConnection(),
        buildConnection({
          id: 'ya-archive',
          name: 'Я.Диск архив',
          rootPath: 'disk:/Archive',
          tokenPreview: 'arch...5678',
        }),
      ],
    });
    mocks.upsertYandexDiskConnectionMock.mockResolvedValue(buildConnection({ id: 'ya-new', name: 'Я.Диск новый' }));
    mocks.startYandexDiskAuthMock.mockResolvedValue({
      state: 'oauth-state',
      authUrl: 'https://oauth.yandex.ru/authorize?state=oauth-state',
      pollIntervalMs: 2000,
    });
    mocks.getYandexDiskAuthStatusMock.mockResolvedValue({ state: 'oauth-state', status: 'pending', completed: false });
    mocks.deleteYandexDiskConnectionMock.mockResolvedValue(undefined);
    mocks.testYandexDiskConnectionByIdMock.mockResolvedValue({
      success: true,
      rootPath: 'disk:/PayPlanner',
      testFolderPath: '/_payplanner-test',
      checkedAt: '2026-06-01T12:00:00+07:00',
      steps: [
        { key: 'list', name: 'Проверка доступа', success: true, message: 'Диск доступен.' },
        { key: 'upload', name: 'Проверка загрузки', success: true, message: 'Файл загружен.' },
      ],
    });
    mocks.listYandexDiskResourcesMock.mockImplementation(() => Promise.resolve({
      current: { name: 'PayPlanner', path: '/', fullPath: 'disk:/PayPlanner', type: 'dir' },
      items: [
        { name: 'docs', path: '/docs', fullPath: 'disk:/PayPlanner/docs', type: 'dir' },
        { name: 'readme.txt', path: '/readme.txt', fullPath: 'disk:/PayPlanner/readme.txt', type: 'file', size: 12, modified: '2026-06-01T12:00:00+07:00' },
      ],
      limit: 100,
      offset: 0,
      total: 2,
    }));
    mocks.getYandexDiskCapacityMock.mockResolvedValue({
      totalBytes: 1024, availableBytes: 0, checkedAt: '2026-06-01T12:00:00+07:00',
    });
    mocks.createYandexDiskFolderMock.mockResolvedValue({ success: true, path: '/new-folder', fullPath: 'disk:/PayPlanner/new-folder' });
    mocks.copyYandexDiskResourceMock.mockResolvedValue({ success: true, path: '/copy-readme.txt', fullPath: 'disk:/PayPlanner/copy-readme.txt' });
    mocks.moveYandexDiskResourceMock.mockResolvedValue({ success: true, path: '/moved.txt', fullPath: 'disk:/PayPlanner/moved.txt' });
    mocks.deleteYandexDiskResourceMock.mockResolvedValue({ success: true, path: '/readme.txt', fullPath: 'disk:/PayPlanner/readme.txt' });
    mocks.uploadYandexDiskFileMock.mockResolvedValue({ success: true, path: '/file.txt', fullPath: 'disk:/PayPlanner/file.txt' });
    mocks.downloadYandexDiskFileMock.mockResolvedValue({ blob: new Blob(['hello'], { type: 'text/plain' }), fileName: 'readme.txt' });
    mocks.getYandexDiskTextFileMock.mockResolvedValue({ path: '/readme.txt', content: 'hello' });
    mocks.saveYandexDiskTextFileMock.mockResolvedValue({ success: true, path: '/readme.txt', fullPath: 'disk:/PayPlanner/readme.txt' });
    mocks.getYandexDiskCrmSyncSettingsMock.mockResolvedValue(buildSyncSettings());
    mocks.getYandexDiskCrmSyncPreviewMock.mockResolvedValue({
      syncEnabled: false,
      overwriteExisting: false,
      conflictResolutionMode: 'yandexDiskMaster',
      rootPath: 'disk:/PayPlanner',
      items: [],
    });
    mocks.getYandexDiskCrmSyncStatusMock.mockResolvedValue({
      enabled: false,
      totalItems: 0,
      successCount: 0,
      failedCount: 0,
      pendingCount: 0,
      recentItems: [],
    });
    mocks.updateYandexDiskCrmSyncSettingsMock.mockResolvedValue(buildSyncSettings());
  });

  it('renders several connection cards and main tabs', async () => {
    render(<YandexDisk />);

    expect(await screen.findByText('Я.Диск основной')).toBeTruthy();
    expect(screen.getByText('Я.Диск архив')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Подключения/i })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Файлы/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Синхронизация/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Логи/i })).toBeTruthy();

    const card = screen.getByText('Я.Диск основной').closest('article')!;
    const filesButton = within(card).getByRole('button', { name: /Открыть файлы/i });
    const editButton = within(card).getByRole('button', { name: /Изменить/i });
    expect(filesButton.textContent?.trim()).toBe('');
    expect(editButton.textContent?.trim()).toBe('');
    expect(await screen.findAllByText(/01\.06\.2026, 08:00/)).toHaveLength(2);
    expect(filesButton.getAttribute('title')).toBe('Открыть файлы');
  });

  it('retries timed-out sync reads and enables saving only after the settings load', async () => {
    const preview = mocks.getYandexDiskCrmSyncPreviewMock;
    preview.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    render(<YandexDisk />);
    fireEvent.click(screen.getByRole('button', { name: /^Синхронизация$/ }));
    const save = screen.getByRole('button', { name: /^Сохранить$/ });
    expect(save).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Шаблон папки').matches(':disabled')).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByRole('alert').textContent).toContain('Загрузка данных синхронизации Я.Диска заняла слишком много времени');
    expect(preview.mock.calls[0][0]).toHaveProperty('aborted', true);
    fireEvent.click(save);
    expect(mocks.updateYandexDiskCrmSyncSettingsMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Обновить данные синхронизации' }));
    });
    expect(preview).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /^Сохранить$/ })).toHaveProperty('disabled', false);
    expect(screen.getByLabelText('Шаблон папки')).toHaveProperty('value', buildSyncSettings().folderTemplate);
  });

  it('preserves a confirmed save when refreshing the preview times out', async () => {
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: /^Синхронизация$/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Сохранить$/ })).toHaveProperty('disabled', false));
    const folder = screen.getByLabelText('Шаблон папки');
    const preview = mocks.getYandexDiskCrmSyncPreviewMock;
    preview.mockImplementationOnce(() => new Promise(() => {}));
    mocks.updateYandexDiskCrmSyncSettingsMock.mockResolvedValueOnce({ ...buildSyncSettings(), folderTemplate: 'Новый шаблон' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.change(folder, { target: { value: 'Новый шаблон' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/ })); });
    expect(mocks.toastSuccessMock).toHaveBeenCalledWith('Правила синхронизации сохранены.', 'Я.Диск');

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(preview.mock.calls[1][0]).toHaveProperty('aborted', true);
    expect(screen.getByRole('alert').textContent).toContain('Загрузка данных синхронизации Я.Диска заняла слишком много времени');
    fireEvent.change(folder, { target: { value: 'Несохранённый шаблон' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Обновить данные синхронизации' })); });
    expect(preview).toHaveBeenCalledTimes(3);
    expect(mocks.getYandexDiskCrmSyncSettingsMock).toHaveBeenCalledTimes(1);
    expect(mocks.updateYandexDiskCrmSyncSettingsMock).toHaveBeenCalledTimes(1);
    expect(folder).toHaveProperty('value', 'Несохранённый шаблон');
  });

  it('shows a recoverable reconnect state when the protected token is unavailable', async () => {
    mocks.getYandexDiskConnectionsMock.mockResolvedValue({
      connections: [buildConnection({
        isConfigured: false,
        requiresReconnect: true,
        tokenPreview: null,
      })],
    });

    render(<YandexDisk />);

    const card = (await screen.findByText('Я.Диск основной')).closest('article')!;
    expect(within(card).getByText('Нужно переподключить')).toBeTruthy();
    expect(within(card).getByText('Токен недоступен — подключите Я.Диск заново')).toBeTruthy();
    expect((within(card).getByRole('button', { name: /Открыть файлы/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(card).getByRole('button', { name: /Проверить/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens connection editing on a separate page and protects OAuth field from autofill', async () => {
    render(<YandexDisk />);

    const card = (await screen.findByText('Я.Диск основной')).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: /Изменить/i }));

    expect(await screen.findByText('Редактирование подключения')).toBeTruthy();
    expect(screen.getByDisplayValue('Я.Диск основной')).toBeTruthy();
    expect(screen.getByDisplayValue('disk:/PayPlanner')).toBeTruthy();

    const tokenInput = screen.getByLabelText('OAuth-токен') as HTMLInputElement;
    expect(tokenInput.closest('form')?.getAttribute('autocomplete')).toBe('off');
    expect(tokenInput.getAttribute('autocomplete')).toBe('new-password');
    expect(tokenInput.getAttribute('data-lpignore')).toBe('true');
    expect(tokenInput.getAttribute('data-1p-ignore')).toBe('true');
  });

  it('saves a new connection and keeps root path optional through default value', async () => {
    render(<YandexDisk />);

    fireEvent.click(await screen.findByRole('button', { name: /^Новое$/i }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Я.Диск новый' } });
    fireEvent.change(screen.getByLabelText('Рабочая папка'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('OAuth-токен'), { target: { value: 'ya-new-token' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Архивный диск (только чтение)' }));
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/i }));

    await waitFor(() => expect(mocks.upsertYandexDiskConnectionMock).toHaveBeenCalled());
    expect(mocks.upsertYandexDiskConnectionMock).toHaveBeenCalledWith(expect.objectContaining({
      id: null,
      name: 'Я.Диск новый',
      rootPath: 'disk:/PayPlanner',
      oAuthToken: 'ya-new-token',
      isEnabled: true,
      isReadOnly: true,
    }));
  });

  it('starts simple Yandex ID authorization for a new shared disk connection', async () => {
    const popup = { closed: false, close: vi.fn() } as unknown as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(popup);
    const { unmount } = render(<YandexDisk />);

    fireEvent.click(await screen.findByRole('button', { name: /^Новое$/i }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Рабочий диск' } });
    fireEvent.click(screen.getByRole('button', { name: /^Подключить Яндекс\.Диск$/i }));

    await waitFor(() => expect(mocks.startYandexDiskAuthMock).toHaveBeenCalledWith({
      connectionId: null,
      name: 'Рабочий диск',
      rootPath: 'disk:/PayPlanner',
      isEnabled: true,
      isReadOnly: false,
      returnUrl: '/?ppTab=settings&settingsSection=yandex-disk',
    }, expect.any(AbortSignal)));
    expect(openSpy).toHaveBeenCalledWith(
      'https://oauth.yandex.ru/authorize?state=oauth-state',
      'pp-yandex-disk-link',
      'popup=yes,width=560,height=720',
    );

    unmount();
    expect(popup.close).toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('loads files by selected connection and opens a normal copy dialog', async () => {
    render(<YandexDisk />);

    const card = (await screen.findByText('Я.Диск основной')).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: /Открыть файлы/i }));

    expect(await screen.findByText('readme.txt')).toBeTruthy();
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenCalledWith('/', 'ya-main', 100, 0, expect.any(AbortSignal)));

    const row = screen.getByText('readme.txt').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /Копировать/i }));

    expect(await screen.findByText('Копировать объект Я.Диска')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Новый путь копии'), { target: { value: '/copy-readme.txt' } });
    const copyForm = screen.getByText('Копировать объект Я.Диска').closest('form')!;
    fireEvent.click(within(copyForm).getByRole('button', { name: /^Копировать$/i }));

    await waitFor(() => expect(mocks.copyYandexDiskResourceMock).toHaveBeenCalledWith('/readme.txt', '/copy-readme.txt', false, 'ya-main'));
  });

  it('retries the connection list after timeout and renders only the confirmed result', async () => {
    const connections = mocks.getYandexDiskConnectionsMock;
    let finishLate!: (value: { connections: ReturnType<typeof buildConnection>[] }) => void;
    connections.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    render(<YandexDisk />);
    expect(screen.getByText('Загружаем подключения...')).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByRole('alert').textContent).toContain('Загрузка подключений Я.Диска заняла слишком много времени');
    expect(screen.queryByText(/Подключений пока нет/)).toBeNull();
    expect((connections.mock.calls[0][0] as AbortSignal).aborted).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Обновить$/ })); });
    await act(async () => { finishLate({ connections: [buildConnection({ name: 'Устаревшее подключение' })] }); });

    expect(connections).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Я.Диск основной')).toBeTruthy();
    expect(screen.queryByText('Устаревшее подключение')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels the previous overview when refresh is requested again', async () => {
    const connections = mocks.getYandexDiskConnectionsMock;
    let finishLate!: (value: { connections: ReturnType<typeof buildConnection>[] }) => void;
    connections.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    const view = render(<YandexDisk />);
    fireEvent.click(screen.getByRole('button', { name: /^Обновить$/ }));
    expect((connections.mock.calls[0][0] as AbortSignal).aborted).toBe(true);
    await screen.findByText('Я.Диск основной');
    await act(async () => { finishLate({ connections: [] }); });
    expect(screen.getByText('Я.Диск основной')).toBeTruthy();

    connections.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /^Обновить$/ }));
    view.unmount();
    expect((connections.mock.calls[2][0] as AbortSignal).aborted).toBe(true);
  });

  it('clears the previous connection and file list when a new session opens', async () => {
    const view = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');

    mocks.getYandexDiskConnectionsMock.mockResolvedValueOnce({
      connections: [buildConnection({ name: 'Повторно загруженное подключение' })],
    });
    mocks.listYandexDiskResourcesMock.mockResolvedValueOnce(filePage('/', [resource('fresh.txt')]));
    sharedTimezoneTestSession.replace();
    view.rerender(<YandexDisk />);

    expect(screen.queryByText('readme.txt')).toBeNull();
    await screen.findByText('Повторно загруженное подключение');
    fireEvent.click(screen.getByRole('button', { name: 'Файлы' }));
    await screen.findByText('fresh.txt');
    expect(mocks.getYandexDiskConnectionsMock).toHaveBeenCalledTimes(2);
    expect(mocks.listYandexDiskResourcesMock.mock.calls.map(args => args.slice(0, 4))).toEqual([
      ['/', 'ya-main', 100, 0],
      ['/', 'ya-main', 100, 0],
    ]);
  });

  it('discards a file list that finishes after its session ends', async () => {
    let resolve!: (listing: YandexDiskListResponseDto) => void;
    mocks.listYandexDiskResourcesMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenCalledTimes(1));

    sharedTimezoneTestSession.replace();
    view.rerender(<YandexDisk />);
    expect(mocks.listYandexDiskResourcesMock.mock.calls[0][4]).toHaveProperty('aborted', true);
    await act(async () => resolve(filePage('/', [resource('previous-session.txt')])));

    expect(screen.queryByText('previous-session.txt')).toBeNull();
    await screen.findByText('Я.Диск основной');
    fireEvent.click(screen.getByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
  });

  it('ignores a connection deletion confirmation from a previous session', async () => {
    let approve!: (result: boolean) => void;
    mocks.confirmMock.mockReturnValueOnce(new Promise(done => { approve = done; }));
    const view = render(<YandexDisk />);
    const card = (await screen.findByText('Я.Диск основной')).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: /Удалить/i }));
    expect(mocks.confirmMock).toHaveBeenCalledTimes(1);

    sharedTimezoneTestSession.replace();
    view.rerender(<YandexDisk />);
    await act(async () => approve(true));

    expect(mocks.deleteYandexDiskConnectionMock).not.toHaveBeenCalled();
    await screen.findByText('Я.Диск основной');
  });

  it('does not open the Yandex sign-in window after the initiating session ends', async () => {
    let resolve!: (result: { state: string; authUrl: string; pollIntervalMs: number }) => void;
    mocks.startYandexDiskAuthMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      const view = render(<YandexDisk />);
      fireEvent.click(await screen.findByRole('button', { name: 'Новое' }));
      fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Тестовый диск' } });
      fireEvent.click(screen.getByRole('button', { name: /^Подключить Яндекс\.Диск$/i }));
      expect(mocks.startYandexDiskAuthMock).toHaveBeenCalledTimes(1);

      sharedTimezoneTestSession.replace();
      view.rerender(<YandexDisk />);
      await act(async () => resolve({
        state: 'expired', authUrl: 'https://oauth.yandex.ru/authorize?state=expired', pollIntervalMs: 2000,
      }));

      expect(open).not.toHaveBeenCalled();
      expect(mocks.getYandexDiskAuthStatusMock).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  it('checks the same Yandex authorization after a stalled read without overlapping requests', async () => {
    const close = vi.fn();
    const popup = { closed: false, close } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(popup);
    const view = render(<YandexDisk />);
    await screen.findByRole('button', { name: 'Новое' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); open.mockRestore(); });
    let replyLate!: (value: unknown) => void;
    mocks.getYandexDiskAuthStatusMock
      .mockImplementationOnce(() => new Promise(resolve => { replyLate = resolve; }))
      .mockResolvedValueOnce({ state: 'oauth-state', status: 'completed', completed: true, connectionId: 'ya-main' });
    fireEvent.click(screen.getByRole('button', { name: 'Новое' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Рабочий диск' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подключить Яндекс.Диск' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
    expect(mocks.getYandexDiskAuthStatusMock).toHaveBeenCalledExactlyOnceWith('oauth-state', expect.any(AbortSignal));
    const stalled = mocks.getYandexDiskAuthStatusMock.mock.calls[0][1] as AbortSignal;
    expect(stalled.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(stalled.aborted).toBe(true);
    expect(screen.getByText('Яндекс долго не отвечает. Повторяем проверку подключения.')).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(mocks.getYandexDiskAuthStatusMock).toHaveBeenCalledTimes(2);
    expect(mocks.getYandexDiskAuthStatusMock).toHaveBeenLastCalledWith('oauth-state', expect.any(AbortSignal));
    expect(mocks.startYandexDiskAuthMock).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByText('Я.Диск основной')).toBeTruthy();
    await act(async () => { replyLate({ state: 'oauth-state', status: 'failed', completed: true, detail: 'Запоздавший ответ' }); });
    expect(screen.queryByText('Запоздавший ответ')).toBeNull();
    view.unmount();
  });

  it('cancels the active authorization check when returning to the connections list', async () => {
    const close = vi.fn();
    const popup = { closed: false, close } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(popup);
    render(<YandexDisk />);
    await screen.findByRole('button', { name: 'Новое' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); open.mockRestore(); });
    mocks.getYandexDiskAuthStatusMock.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Новое' }));
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Рабочий диск' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подключить Яндекс.Диск' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    const stalled = mocks.getYandexDiskAuthStatusMock.mock.calls[0][1] as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: 'К подключениям' }));
    expect(stalled.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.getYandexDiskAuthStatusMock).toHaveBeenCalledOnce();
    expect(screen.getByText('Я.Диск основной')).toBeTruthy();
  });

  it('checks space on demand, reports zero available space, and replaces an error on retry', async () => {
    mocks.getYandexDiskCapacityMock.mockRejectedValueOnce(new Error('Сервис временно недоступен'));
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    expect(mocks.getYandexDiskCapacityMock).not.toHaveBeenCalled();

    const button = screen.getByRole('button', { name: 'Проверить место' });
    fireEvent.click(button);
    await screen.findByText('Сервис временно недоступен');
    expect(screen.queryByText(/Свободно/)).toBeNull();

    fireEvent.click(button);
    await screen.findByText(/Свободно 0 Б из 1 КБ/);
    expect(screen.getByText(/Проверено 01\.06\.2026, 09:00/)).toBeTruthy();
    expect(screen.queryByText('Сервис временно недоступен')).toBeNull();
    expect(mocks.getYandexDiskCapacityMock.mock.calls).toEqual([
      ['ya-main', expect.any(AbortSignal)],
      ['ya-main', expect.any(AbortSignal)],
    ]);
  });

  it('aborts a hung capacity check and allows a fresh check on the same disk', async () => {
    let resolve!: (data: { totalBytes: number; availableBytes: number; checkedAt: string }) => void;
    mocks.getYandexDiskCapacityMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    const button = screen.getByRole('button', { name: 'Проверить место' }) as HTMLButtonElement;

    vi.useFakeTimers();
    try {
      fireEvent.click(button);
      const signal = mocks.getYandexDiskCapacityMock.mock.calls[0][1] as AbortSignal;
      expect(button.disabled).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(signal.aborted).toBe(true);
      expect(screen.getByText('Яндекс.Диск долго не отвечает. Повторите проверку свободного места.')).toBeTruthy();
      expect(button.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    fireEvent.click(button);
    await screen.findByText(/Свободно 0 Б из 1 КБ/);
    await act(async () => resolve({ totalBytes: 4096, availableBytes: 2048, checkedAt: '2026-06-01T12:00:00Z' }));
    expect(screen.getByText(/Свободно 0 Б из 1 КБ/)).toBeTruthy();
    expect(screen.queryByText(/Свободно 2 КБ/)).toBeNull();
  });

  it('discards a delayed capacity result after switching disks', async () => {
    let resolve!: (data: { totalBytes: number; availableBytes: number; checkedAt: string }) => void;
    mocks.getYandexDiskCapacityMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить место' }));
    expect(screen.getByText('Проверяем свободное место…')).toBeTruthy();

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    expect(mocks.getYandexDiskCapacityMock.mock.calls[0][1].aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить место' }));
    await screen.findByText(/Свободно 0 Б из 1 КБ/);
    await act(async () => resolve({
      totalBytes: 4096, availableBytes: 2048, checkedAt: '2026-06-01T12:00:00+07:00',
    }));

    expect(mocks.getYandexDiskCapacityMock.mock.calls).toEqual([
      ['ya-main', expect.any(AbortSignal)],
      ['ya-archive', expect.any(AbortSignal)],
    ]);
    expect(screen.getByText(/Свободно 0 Б из 1 КБ/)).toBeTruthy();
    expect(screen.queryByText(/Свободно 2 КБ/)).toBeNull();
  });

  it('discards an old capacity result after a new login in the same component', async () => {
    let resolve!: (data: { totalBytes: number; availableBytes: number; checkedAt: string }) => void;
    mocks.getYandexDiskCapacityMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const view = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить место' }));

    sharedTimezoneTestSession.replace();
    view.rerender(<YandexDisk />);
    expect(mocks.getYandexDiskCapacityMock.mock.calls[0][1].aborted).toBe(true);
    await act(async () => resolve({
      totalBytes: 4096, availableBytes: 2048, checkedAt: '2026-06-01T12:00:00+07:00',
    }));

    expect(screen.queryByText(/Свободно 2 КБ/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить место' }));
    await screen.findByText(/Свободно 0 Б из 1 КБ/);
    expect(mocks.getYandexDiskCapacityMock).toHaveBeenCalledTimes(2);
  });

  it('leaves archive downloads enabled and disables all file mutations for an administrator', async () => {
    mocks.getYandexDiskConnectionsMock.mockResolvedValue({
      connections: [
        buildConnection(),
        buildConnection({ id: 'ya-archive', name: 'Я.Диск архив', isReadOnly: true }),
      ],
    });
    render(<YandexDisk />);

    fireEvent.click(await screen.findByRole('button', { name: /^Файлы$/ }));
    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await screen.findByText('Архивный диск доступен только для чтения.');
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-archive', 100, 0, expect.any(AbortSignal)));
    const row = (await screen.findByText('readme.txt')).closest('tr')!;
    expect(within(row).getByRole('button', { name: 'Скачать' })).toHaveProperty('disabled', false);
    for (const name of ['Редактировать', 'Копировать', 'Переместить', 'Удалить']) {
      expect(within(row).getByRole('button', { name })).toHaveProperty('disabled', true);
    }
    expect(screen.getByTitle('Создать папку')).toHaveProperty('disabled', true);
    expect(screen.getByTitle('Загрузить файл')).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск основной' }));
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-main', 100, 0, expect.any(AbortSignal)));
    expect(screen.getByTitle('Создать папку')).toHaveProperty('disabled', false);
    expect(screen.getByTitle('Загрузить файл')).toHaveProperty('disabled', false);
  });

  it('discards a late editor response from the previous disk and saves a fresh editor on the working disk', async () => {
    let resolve!: (file: { path: string; content: string }) => void;
    mocks.getYandexDiskTextFileMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    mocks.listYandexDiskResourcesMock.mockImplementation((path: string, connectionId: string) =>
      Promise.resolve(filePage(path, [resource(connectionId === 'ya-main' ? 'main.txt' : 'archive.txt')])));
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    const main = (await screen.findByText('main.txt')).closest('tr')!;
    fireEvent.click(within(main).getByRole('button', { name: 'Редактировать' }));
    expect(mocks.getYandexDiskTextFileMock).toHaveBeenCalledWith('/main.txt', 'ya-main', expect.any(AbortSignal));

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await screen.findByText('archive.txt');
    expect(mocks.getYandexDiskTextFileMock.mock.calls[0][2]).toHaveProperty('aborted', true);
    await act(async () => resolve({ path: '/main.txt', content: 'Старое подключение' }));
    expect(screen.queryByText('Редактирование файла')).toBeNull();
    expect(screen.queryByDisplayValue('Старое подключение')).toBeNull();

    expect(mocks.saveYandexDiskTextFileMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск основной' }));
    const working = (await screen.findByText('main.txt')).closest('tr')!;
    mocks.getYandexDiskTextFileMock.mockResolvedValueOnce({ path: '/main.txt', content: 'Текущий файл' });
    fireEvent.click(within(working).getByRole('button', { name: 'Редактировать' }));
    fireEvent.change(await screen.findByDisplayValue('Текущий файл'), { target: { value: 'Обновлённый текст' } });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/ }));
    await waitFor(() => expect(mocks.saveYandexDiskTextFileMock).toHaveBeenCalledExactlyOnceWith(
      '/main.txt', 'Обновлённый текст', true, 'ya-main',
    ));
  });

  it('allows retrying the same download after timeout and discards late bytes', async () => {
    const download = mocks.downloadYandexDiskFileMock;
    let completeLate!: (file: { blob: Blob; fileName: string }) => void;
    const freshBlob = new Blob(['fresh']);
    download.mockImplementationOnce(() => new Promise(resolve => { completeLate = resolve; }))
      .mockResolvedValueOnce({ blob: freshBlob, fileName: 'readme.txt' });
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => { vi.useRealTimers(); createUrl.mockRestore(); click.mockRestore(); });

    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    const row = (await screen.findByText('readme.txt')).closest('tr')!;
    const button = within(row).getByRole('button', { name: 'Скачать' });
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });

    expect(screen.getByText(/Скачивание файла Я.Диска заняло слишком много времени/)).toBeTruthy();
    expect(download.mock.calls[0][2]).toHaveProperty('aborted', true);
    await act(async () => { completeLate({ blob: new Blob(['old']), fileName: 'readme.txt' }); });
    expect(click).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button); });
    expect(download.mock.calls.map(args => args.slice(0, 2))).toEqual([
      ['/readme.txt', 'ya-main'], ['/readme.txt', 'ya-main'],
    ]);
    expect(createUrl).toHaveBeenCalledExactlyOnceWith(freshBlob);
    expect(click).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Скачивание файла Я.Диска заняло слишком много времени/)).toBeNull();
  });

  it('unlocks opening the text editor after timeout and preserves the selected file', async () => {
    const readText = mocks.getYandexDiskTextFileMock;
    readText.mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ path: '/readme.txt', content: 'Текст после повтора' });
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    const row = (await screen.findByText('readme.txt')).closest('tr')!;
    const button = within(row).getByRole('button', { name: 'Редактировать' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

    expect(screen.getByText(/Открытие файла Я.Диска заняло слишком много времени/)).toBeTruthy();
    expect(readText.mock.calls[0][2]).toHaveProperty('aborted', true);
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByDisplayValue('Текст после повтора')).toBeTruthy();
    expect(readText.mock.calls.map(args => args.slice(0, 2))).toEqual([
      ['/readme.txt', 'ya-main'], ['/readme.txt', 'ya-main'],
    ]);
    expect(mocks.saveYandexDiskTextFileMock).not.toHaveBeenCalled();
  });

  it('does not download a delayed result after switching disks', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:previous-disk');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      let resolve!: (result: { blob: Blob; fileName: string }) => void;
      mocks.downloadYandexDiskFileMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
      render(<YandexDisk />);
      fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
      const row = (await screen.findByText('readme.txt')).closest('tr')!;
      fireEvent.click(within(row).getByRole('button', { name: 'Скачать' }));
      expect(mocks.downloadYandexDiskFileMock).toHaveBeenCalledWith('/readme.txt', 'ya-main', expect.any(AbortSignal));
      fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
      await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-archive', 100, 0, expect.any(AbortSignal)));
      expect(mocks.downloadYandexDiskFileMock.mock.calls[0][2]).toHaveProperty('aborted', true);
      await act(async () => resolve({ blob: new Blob(['старый файл']), fileName: 'readme.txt' }));
      expect(createUrl).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    } finally {
      createUrl.mockRestore();
      click.mockRestore();
    }
  });

  it.each([
    ['Копировать', 'Копировать объект Я.Диска', mocks.copyYandexDiskResourceMock],
    ['Переместить', 'Переместить объект Я.Диска', mocks.moveYandexDiskResourceMock],
  ] as const)('discards the %s dialog after switching disks', async (action, title, request) => {
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    const row = (await screen.findByText('readme.txt')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: action }));
    await screen.findByText(title);

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-archive', 100, 0, expect.any(AbortSignal)));
    const obsolete = screen.queryByText(title)?.closest('form');
    if (obsolete) fireEvent.click(within(obsolete).getByRole('button', { name: new RegExp(`^${action}$`) }));

    expect(request).not.toHaveBeenCalled();
    expect(screen.queryByText(title)).toBeNull();
  });

  it('does not delete after the user confirms a dialog belonging to the previous disk', async () => {
    let approve!: (confirmed: boolean) => void;
    mocks.confirmMock.mockReturnValueOnce(new Promise(done => { approve = done; }));
    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    const row = (await screen.findByText('readme.txt')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Удалить' }));
    expect(mocks.confirmMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-archive', 100, 0, expect.any(AbortSignal)));
    await act(async () => approve(true));

    expect(mocks.deleteYandexDiskResourceMock).not.toHaveBeenCalled();
  });

  it('uploads to the folder that opened the file picker and refreshes its listing', async () => {
    mocks.listYandexDiskResourcesMock.mockImplementation((path: string) =>
      Promise.resolve(filePage(path, [resource('docs', '/docs', 'dir')])));
    const { container } = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
    await waitFor(() => {
      expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/docs', 'ya-main', 100, 0, expect.any(AbortSignal));
      expect((screen.getByRole('button', { name: 'Загрузить' }) as HTMLButtonElement).disabled).toBe(false);
    });
    mocks.listYandexDiskResourcesMock.mockClear();
    const file = new File(['тест'], 'example.txt');

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }));
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });

    await waitFor(() => {
      expect(mocks.uploadYandexDiskFileMock).toHaveBeenCalledExactlyOnceWith('/docs/example.txt', file, true, 'ya-main');
      expect(mocks.toastSuccessMock).toHaveBeenCalledWith('Файл загружен.', 'Я.Диск');
      expect(mocks.listYandexDiskResourcesMock).toHaveBeenCalledExactlyOnceWith('/docs', 'ya-main', 100, 0, expect.any(AbortSignal));
    });
  });

  it('does not upload a file selected after switching away from the disk that opened the picker', async () => {
    const { container } = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }));

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await screen.findByText('readme.txt');
    fireEvent.change(container.querySelector('input[type=file]')!, {
      target: { files: [new File(['тест'], 'example.txt')] },
    });

    expect(mocks.uploadYandexDiskFileMock).not.toHaveBeenCalled();
  });

  it.each([true, false])('discards a late upload result after switching disks (success: %s)', async (succeeds) => {
    const result = { success: true, path: '/example.txt', fullPath: 'disk:/PayPlanner/example.txt' };
    let completeUpload!: () => void;
    mocks.uploadYandexDiskFileMock.mockReturnValueOnce(new Promise((resolve, reject) => {
      completeUpload = () => succeeds ? resolve(result) : reject(new Error('Ошибка прежнего диска'));
    }));
    const { container } = render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('readme.txt');
    const file = new File(['тест'], 'example.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }));
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
    expect(mocks.uploadYandexDiskFileMock).toHaveBeenCalledExactlyOnceWith('/example.txt', file, true, 'ya-main');

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    await screen.findByText('readme.txt');
    mocks.listYandexDiskResourcesMock.mockClear();
    await act(async () => completeUpload());

    expect(mocks.toastSuccessMock).not.toHaveBeenCalled();
    expect(mocks.toastErrorMock).not.toHaveBeenCalled();
    expect(mocks.listYandexDiskResourcesMock).not.toHaveBeenCalled();
  });

  it('loads one page at a time and resets the offset when entering a folder', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => resource(`file-${index + 1}.txt`));
    mocks.listYandexDiskResourcesMock.mockImplementation((path: string, _connectionId: string, _limit: number, offset: number) => {
      if (path === '/docs') return Promise.resolve(filePage(path, [resource('note.txt', '/docs/note.txt')]));
      return Promise.resolve(filePage(path, offset ? [resource('docs', '/docs', 'dir')] : firstPage, offset, 101));
    });

    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    expect(await screen.findByText('file-100.txt')).toBeTruthy();
    expect(screen.getByText('1 / 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Предыдущая страница' })).toHaveProperty('disabled', true);
    expect(mocks.listYandexDiskResourcesMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    expect(await screen.findByRole('button', { name: 'docs' })).toBeTruthy();
    expect(screen.queryByText('file-100.txt')).toBeNull();
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Следующая страница' })).toHaveProperty('disabled', true);
    expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-main', 100, 100, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole('button', { name: 'Предыдущая страница' }));
    expect(await screen.findByText('file-100.txt')).toBeTruthy();
    expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-main', 100, 0, expect.any(AbortSignal));

    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
    expect(await screen.findByText('note.txt')).toBeTruthy();
    expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/docs', 'ya-main', 100, 0, expect.any(AbortSignal));
  });

  it('retries a timed-out file page at the same offset without showing the late response', async () => {
    const listing = mocks.listYandexDiskResourcesMock;
    let finishLate!: (value: YandexDiskListResponseDto) => void;
    listing
      .mockResolvedValueOnce(filePage('/', [resource('first.txt')], 0, 101))
      .mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }))
      .mockResolvedValueOnce(filePage('/', [resource('second.txt')], 100, 101));

    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('first.txt');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    expect(screen.getByText('Загружаем файлы…')).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/Загрузка файлов Я.Диска заняла слишком много времени/)).toBeTruthy();
    expect(listing.mock.calls[1][4]).toHaveProperty('aborted', true);
    const files = screen.getByText('Файлы Я.Диска').closest('section')!;
    await act(async () => { fireEvent.click(within(files).getByRole('button', { name: 'Обновить' })); });
    await act(async () => { finishLate(filePage('/', [resource('late.txt')], 100, 101)); });

    expect(screen.getByText('second.txt')).toBeTruthy();
    expect(screen.getByText('2 / 2')).toBeTruthy();
    expect(screen.queryByText('late.txt')).toBeNull();
    expect(listing.mock.calls.map(args => args.slice(0, 4))).toEqual([
      ['/', 'ya-main', 100, 0],
      ['/', 'ya-main', 100, 100],
      ['/', 'ya-main', 100, 100],
    ]);
  });

  it.each(['success', 'error'])('ignores a replaced connection’s late page %s', async (outcome) => {
    let finishOldPage: (data: YandexDiskListResponseDto) => void;
    let failOldPage: (error: Error) => void;
    const pendingOldPage = new Promise<YandexDiskListResponseDto>((resolve, reject) => {
      finishOldPage = resolve;
      failOldPage = reject;
    });
    mocks.listYandexDiskResourcesMock.mockImplementation((path: string, connectionId: string, _limit: number, offset: number) => {
      if (connectionId === 'ya-archive') return Promise.resolve(filePage(path, [resource('archive.txt')]));
      if (offset) return pendingOldPage;
      return Promise.resolve(filePage(path, [resource('main.txt')], 0, 101));
    });

    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    await screen.findByText('main.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }));
    await waitFor(() => expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-main', 100, 100, expect.any(AbortSignal)));

    fireEvent.click(screen.getByRole('combobox', { name: /Подключение Я.Диска/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Я.Диск архив' }));
    expect(await screen.findByText('archive.txt')).toBeTruthy();
    expect(mocks.listYandexDiskResourcesMock).toHaveBeenLastCalledWith('/', 'ya-archive', 100, 0, expect.any(AbortSignal));
    expect(mocks.listYandexDiskResourcesMock.mock.calls[1][4]).toHaveProperty('aborted', true);
    await act(async () => {
      if (outcome === 'success') finishOldPage(filePage('/', [resource('late.txt')], 100, 101));
      else failOldPage(new Error('Поздняя ошибка предыдущего подключения'));
    });

    expect(screen.getByText('archive.txt')).toBeTruthy();
    expect(screen.queryByText('late.txt')).toBeNull();
    expect(mocks.toastErrorMock).not.toHaveBeenCalled();
  });

  it('refreshes the current offset after deletion and returns to the last remaining page', async () => {
    mocks.listYandexDiskResourcesMock
      .mockResolvedValueOnce(filePage('/', [resource('first.txt')], 0, 101))
      .mockResolvedValueOnce(filePage('/', [resource('last.txt')], 100, 101))
      .mockResolvedValueOnce(filePage('/', [], 100, 100))
      .mockResolvedValueOnce(filePage('/', [resource('first.txt')], 0, 100));

    render(<YandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Файлы' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Следующая страница' }));
    const lastRow = (await screen.findByText('last.txt')).closest('tr')!;
    fireEvent.click(within(lastRow).getByRole('button', { name: 'Удалить' }));

    expect(await screen.findByText('first.txt')).toBeTruthy();
    expect(mocks.listYandexDiskResourcesMock.mock.calls.map(args => args.slice(0, 4))).toEqual([
      ['/', 'ya-main', 100, 0],
      ['/', 'ya-main', 100, 100],
      ['/', 'ya-main', 100, 100],
      ['/', 'ya-main', 100, 0],
    ]);
    expect(screen.queryByRole('button', { name: 'Следующая страница' })).toBeNull();
  });
});
