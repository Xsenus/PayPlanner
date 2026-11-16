import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiHttpFailure, apiService } from '../../services/api';
import { CaseDiskFolder, type CaseDiskBindingStatus } from './CaseDiskFolder';
import { CaseDiskFolderPicker } from './CaseDiskFolderPicker';
import type { ClientCaseDocument } from '../../types';
import { downloadBlob } from '../../utils/downloadBlob';

vi.mock('../../utils/downloadBlob', () => ({ downloadBlob: vi.fn() }));
vi.mock('../../services/api', () => ({
  ApiHttpFailure: class extends Error {
    constructor(public readonly status: number, message: string, public readonly details?: unknown) { super(message); }
  },
  apiService: {
    getCaseDiskFolder: vi.fn(),
    getYandexDiskConnections: vi.fn(),
    listCaseDiskFolder: vi.fn(),
    downloadCaseDiskFile: vi.fn(),
    listCaseDiskFolderChoices: vi.fn(),
    setCaseDiskFolder: vi.fn(),
    unbindCaseDiskFolder: vi.fn(),
    uploadCaseDocumentToBoundDiskFolder: vi.fn(),
    verifyCaseDocumentOnBoundDisk: vi.fn(),
  },
}));

const owner = {
  scope: 'case-42',
  busy: false,
  capture: () => ({ isCurrent: () => true }),
  begin: (kind: string) => ({ kind, isCurrent: () => true, finish: () => undefined }),
};

beforeEach(() => vi.resetAllMocks());

function StaffDiskFolder({ revision = 0, bindingRevision = 0, administrator = false, documents = [], timeZoneId }: {
  revision?: number; bindingRevision?: number; administrator?: boolean; documents?: ClientCaseDocument[]; timeZoneId?: string;
}) {
  const [status, setStatus] = useState<CaseDiskBindingStatus>({ kind: 'loading' });
  return <CaseDiskFolder caseId={42} timeZoneId={timeZoneId} canConfigure={administrator} canEdit={documents.length > 0} documents={documents}
    owner={owner} revision={revision} bindingRevision={bindingRevision}
    bindingStatus={status} onBindingStatus={setStatus} />;
}

it('lets staff browse the bound folder without loading the shared connection catalog', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  vi.mocked(apiService.listCaseDiskFolder)
    .mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [
      { name: 'Решение.pdf', isDirectory: false, size: 321, modified: '2026-11-13T22:45:00Z' },
      { name: 'Вложение.pdf', isDirectory: false, size: null, modified: 'неизвестно' },
    ], nextOffset: null, pageSize: 100 });
  render(<StaffDiskFolder timeZoneId="Asia/Novosibirsk" />);

  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  expect(await screen.findByText('Суд')).toBeTruthy();
  expect(apiService.getYandexDiskConnections).not.toHaveBeenCalled();
  expect(apiService.listCaseDiskFolderChoices).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Привязать' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Открыть' }));
  const file = within((await screen.findByText('Решение.pdf')).closest('li')!);
  expect(file.getByText('321 Б')).toBeTruthy();
  const updated = file.getByText('14.11.2026, 05:45');
  expect(updated.getAttribute('datetime')).toBe('2026-11-13T22:45:00Z');
  const incomplete = (await screen.findByText('Вложение.pdf')).closest('li')!;
  expect(incomplete.querySelector('time')).toBeNull();
  expect(within(incomplete).queryByText('0 Б')).toBeNull();
  expect(apiService.listCaseDiskFolder).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal));
});

it('lets an administrator browse pages, select an existing folder and bind it explicitly', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: false, connectionId: null, path: null, version: '"none"' });
  vi.mocked(apiService.getYandexDiskConnections).mockResolvedValue({
    connections: [{ id: 'work', name: 'Рабочий', isEnabled: true, isConfigured: true, requiresReconnect: false, rootPath: '/' }],
  });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
  const choices = vi.mocked(apiService.listCaseDiskFolderChoices);
  choices.mockImplementation(async (_caseId, _connection, path, offset) => {
    if (!path) return offset === 0 ? { folders: [], nextOffset: 100 } : { folders: ['Клиент'], nextOffset: null };
    return { folders: path === 'Клиент' ? ['Дело'] : [], nextOffset: null };
  });
  const bind = vi.mocked(apiService.setCaseDiskFolder);
  bind.mockResolvedValue({ linked: true, connectionId: 'work', path: 'Клиент/Дело', version: '"bound"' });
  render(<StaffDiskFolder administrator />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  await screen.findByRole('option', { name: 'Рабочий' });
  fireEvent.change(screen.getByLabelText('Подключение'), { target: { value: 'work' } });
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать папку' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Следующая страница папок' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Клиент' }));
  await screen.findByRole('button', { name: 'Дело' });
  fireEvent.click(screen.getByRole('button', { name: 'Корень подключения' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Клиент' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Дело' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Выбрать эту папку' }));

  expect((screen.getByLabelText('Путь внутри подключения') as HTMLInputElement).value).toBe('Клиент/Дело');
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать папку' }));
  const selectFolder = await screen.findByRole('button', { name: 'Выбрать эту папку' });
  const enteredPath = screen.getByLabelText('Открыть папку по пути');
  fireEvent.change(enteredPath, { target: { value: 'Клиент/Другое дело' } });
  expect(selectFolder).toHaveProperty('disabled', true);
  fireEvent.click(selectFolder);
  expect(screen.getByRole('button', { name: 'Закрыть выбор папки' })).toBeTruthy();
  expect(choices).toHaveBeenLastCalledWith(42, 'work', 'Клиент/Дело', 0, expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть выбор папки' }));
  expect(bind).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Привязать' }));
  expect(await screen.findByText('Папка привязана к делу.')).toBeTruthy();
  expect(bind).toHaveBeenCalledWith(42, 'work', 'Клиент/Дело', '"none"');
  expect(choices.mock.calls.map(call => call.slice(0, 4))).toEqual([
    [42, 'work', '', 0], [42, 'work', '', 100], [42, 'work', 'Клиент', 0],
    [42, 'work', '', 100], [42, 'work', 'Клиент', 0],
    [42, 'work', 'Клиент/Дело', 0], [42, 'work', 'Клиент/Дело', 0],
  ]);
});

it('lets an administrator check a new path after a folder moves before saving the binding', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({
    linked: true, connectionId: 'work', path: 'Клиент/Старая папка', version: '"old"',
  });
  vi.mocked(apiService.getYandexDiskConnections).mockResolvedValue({
    connections: [{ id: 'work', name: 'Рабочий', isEnabled: true, isConfigured: true, requiresReconnect: false, rootPath: '/' }],
  });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
  const choices = vi.mocked(apiService.listCaseDiskFolderChoices);
  choices.mockRejectedValueOnce(new ApiHttpFailure(404, 'Папка недоступна.'))
    .mockResolvedValueOnce({ folders: [], nextOffset: null });
  const bind = vi.mocked(apiService.setCaseDiskFolder);
  bind.mockResolvedValue({ linked: true, connectionId: 'work', path: 'Клиент/Новая папка', version: '"new"' });

  render(<StaffDiskFolder administrator />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  await screen.findByRole('option', { name: 'Рабочий' });
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать папку' }));
  await screen.findByText('Папка недоступна.');
  expect(screen.queryByRole('button', { name: 'Выбрать эту папку' })).toBeNull();
  const path = screen.getByLabelText('Открыть папку по пути');
  fireEvent.change(path, { target: { value: 'Клиент/../Другая папка' } });
  fireEvent.click(screen.getByRole('button', { name: 'Перейти к папке' }));
  expect(path.getAttribute('aria-invalid')).toBe('true');
  expect(choices).toHaveBeenCalledOnce();
  fireEvent.change(path, { target: { value: '/Клиент/Новая папка/' } });
  fireEvent.keyDown(path, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Выбрать эту папку' }));
  expect(choices.mock.calls.map(call => call.slice(0, 4))).toEqual([
    [42, 'work', 'Клиент/Старая папка', 0], [42, 'work', 'Клиент/Новая папка', 0],
  ]);
  expect(screen.getByLabelText('Путь внутри подключения')).toHaveProperty('value', 'Клиент/Новая папка');
  expect(bind).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Привязать' }));
  expect(await screen.findByText('Папка привязана к делу.')).toBeTruthy();
  expect(bind).toHaveBeenCalledExactlyOnceWith(42, 'work', 'Клиент/Новая папка', '"old"');
});

it('retries the connection catalog independently and preserves the draft until the connection returns', async () => {
  const work = { id: 'work', name: 'Рабочий', isEnabled: true, isConfigured: true, requiresReconnect: false, rootPath: '/' };
  const other = { ...work, id: 'other', name: 'Другой диск' };
  const read = vi.mocked(apiService.getYandexDiskConnections);
  read.mockRejectedValueOnce(new Error('Список подключений временно недоступен'))
    .mockResolvedValueOnce({ connections: [work] });
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({
    linked: true, connectionId: 'work', path: 'Клиент/Старая папка', version: '"old"',
  });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValue({ items: [{ name: 'Решение.pdf', isDirectory: false, size: 42, modified: null }],
    nextOffset: null, pageSize: 100 });
  const save = vi.mocked(apiService.setCaseDiskFolder);
  save.mockResolvedValue({ linked: true, connectionId: 'work', path: 'Клиент/Новая папка', version: '"new"' });
  render(<StaffDiskFolder administrator />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));

  expect(await screen.findByText('Список подключений временно недоступен')).toBeTruthy();
  expect(await screen.findByText('Решение.pdf')).toBeTruthy();
  const bind = screen.getByRole('button', { name: 'Привязать' });
  expect(bind).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: 'Снять привязку' })).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку подключений' }));
  await screen.findByRole('option', { name: 'Рабочий' });
  const path = screen.getByLabelText('Путь внутри подключения');
  fireEvent.change(path, { target: { value: 'Клиент/Новая папка' } });
  expect(bind).toHaveProperty('disabled', false);

  let finishRead!: () => void;
  read.mockImplementationOnce(() => new Promise(resolve => {
    finishRead = () => resolve({ connections: [{ ...work, requiresReconnect: true }, other] });
  })).mockResolvedValue({ connections: [work, other] });
  fireEvent.click(screen.getByRole('button', { name: 'Обновить подключения' }));
  expect(screen.queryByRole('option', { name: 'Рабочий' })).toBeNull();
  expect(bind).toHaveProperty('disabled', true);
  expect(path).toHaveProperty('value', 'Клиент/Новая папка');
  expect(screen.getByText('Решение.pdf')).toBeTruthy();
  await waitFor(() => expect(finishRead).toBeDefined());
  await act(async () => finishRead());
  await screen.findByText(/Выбранное подключение недоступно/);
  expect(bind).toHaveProperty('disabled', true);
  expect(list).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Обновить подключения' }));
  await screen.findByRole('option', { name: 'Рабочий' });
  expect(path).toHaveProperty('value', 'Клиент/Новая папка');
  fireEvent.click(bind);
  expect(await screen.findByText('Папка привязана к делу.')).toBeTruthy();
  expect(save).toHaveBeenCalledExactlyOnceWith(42, 'work', 'Клиент/Новая папка', '"old"');
});

it.each(['bind confirmed', 'unbind confirmed', 'wrong path', 'lost bind response', 'stale unbind'] as const)(
  'checks the saved folder before applying the binding result (%s)', async scenario => {
    const initial = { linked: true, connectionId: 'work', path: 'Старая', version: '"old"' };
    const bound = { linked: true, connectionId: 'work', path: 'Клиент/Дело', version: '"new"' };
    const unbound = { linked: false, connectionId: null, path: null, version: '"removed"' };
    const removing = scenario === 'unbind confirmed' || scenario === 'stale unbind';
    const read = vi.mocked(apiService.getCaseDiskFolder).mockResolvedValueOnce(initial)
      .mockResolvedValue(removing ? unbound : bound);
    vi.mocked(apiService.getYandexDiskConnections).mockResolvedValue({
      connections: [{ id: 'work', name: 'Рабочий', isEnabled: true, isConfigured: true, requiresReconnect: false, rootPath: '/' }],
    });
    const list = vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
    const bind = vi.mocked(apiService.setCaseDiskFolder).mockResolvedValue(
      scenario === 'wrong path' ? { ...bound, path: 'Другая папка' } : bound);
    if (scenario === 'lost bind response') bind.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const unbind = vi.mocked(apiService.unbindCaseDiskFolder).mockResolvedValue(
      scenario === 'stale unbind' ? { ...unbound, version: initial.version } : unbound);

    render(<StaffDiskFolder administrator />);
    fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
    await screen.findByRole('option', { name: 'Рабочий' });
    const message = removing ? 'Привязка снята. Файлы остались на Диске.' : 'Папка привязана к делу.';
    if (removing) {
      fireEvent.click(screen.getByRole('button', { name: 'Снять привязку' }));
    } else {
      fireEvent.change(screen.getByLabelText('Путь внутри подключения'), { target: { value: ' /Клиент/Дело/ ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Привязать' }));
    }
    if (scenario === 'bind confirmed' || scenario === 'unbind confirmed') {
      expect(await screen.findByText(message)).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(1);
    } else {
      await screen.findByText('Не удалось подтвердить изменение привязки. Проверьте, какая папка сейчас связана с делом.');
      expect(screen.queryByText(message)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Привязать' })).toBeNull();
      expect(list.mock.calls.every(call => call[3] === initial.version)).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку привязки' }));
      expect(await screen.findByLabelText('Путь внутри подключения')).toHaveProperty('value', removing ? '' : bound.path);
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(message)).toBeNull();
    }
    if (removing) {
      expect(unbind).toHaveBeenCalledExactlyOnceWith(42, initial.version);
      expect(bind).not.toHaveBeenCalled();
    } else {
      expect(bind).toHaveBeenCalledExactlyOnceWith(42, 'work', ' /Клиент/Дело/ ', initial.version);
      expect(unbind).not.toHaveBeenCalled();
    }
  },
);

it('requires a fresh binding after a conflict and never resends the stale update', async () => {
  const read = vi.mocked(apiService.getCaseDiskFolder);
  read.mockResolvedValueOnce({ linked: true, connectionId: 'work', path: 'Старая', version: '"old"' })
    .mockResolvedValueOnce({ linked: true, connectionId: 'work', path: 'Текущая', version: '"current"' });
  vi.mocked(apiService.getYandexDiskConnections).mockResolvedValue({
    connections: [{ id: 'work', name: 'Рабочий', isEnabled: true, isConfigured: true, requiresReconnect: false, rootPath: '/' }],
  });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
  const bind = vi.mocked(apiService.setCaseDiskFolder);
  bind.mockRejectedValueOnce(new ApiHttpFailure(412, 'Настройки папки уже изменились.'))
    .mockResolvedValueOnce({ linked: true, connectionId: 'work', path: 'Выбранная', version: '"updated"' });
  render(<StaffDiskFolder administrator />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  await screen.findByRole('option', { name: 'Рабочий' });
  const path = screen.getByLabelText('Путь внутри подключения');
  fireEvent.change(path, { target: { value: 'Выбранная' } });
  fireEvent.click(screen.getByRole('button', { name: 'Привязать' }));
  expect(await screen.findByText('Настройки папки уже изменились.')).toBeTruthy();

  expect(screen.queryByRole('button', { name: 'Привязать' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Снять привязку' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку привязки' }));
  expect((await screen.findByLabelText('Путь внутри подключения') as HTMLInputElement).value).toBe('Текущая');
  expect(bind).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('Путь внутри подключения'), { target: { value: 'Выбранная' } });
  fireEvent.click(screen.getByRole('button', { name: 'Привязать' }));
  expect(await screen.findByText('Папка привязана к делу.')).toBeTruthy();
  expect(bind.mock.calls).toEqual([
    [42, 'work', 'Выбранная', '"old"'],
    [42, 'work', 'Выбранная', '"current"'],
  ]);
});

it('hides stale files during refresh and retries the same folder and page after an error', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [], nextOffset: 100, pageSize: 100, folderVersion: 'court' })
    .mockResolvedValueOnce({ items: [{ name: 'Старый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100, folderVersion: 'court' })
    .mockRejectedValueOnce(new Error('Не удалось прочитать список'))
    .mockResolvedValueOnce({ items: [], nextOffset: null, pageSize: 100, folderVersion: 'court' })
    .mockResolvedValueOnce({ items: [{ name: 'Новый.pdf', isDirectory: false, size: 321, modified: null }], nextOffset: null, pageSize: 100, folderVersion: 'court' });
  const { rerender } = render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Далее' }));
  expect(await screen.findByText('Старый.pdf')).toBeTruthy();

  rerender(<StaffDiskFolder revision={1} />);
  expect(screen.getByText('Загружаем файлы…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось прочитать список');
  expect(screen.getByRole('button', { name: 'Первая страница' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку списка' }));
  expect(await screen.findByText('Новый.pdf')).toBeTruthy();
  expect(list.mock.calls.slice(-3).map(call => call.slice(0, 3))).toEqual([[42, 'Суд', 100], [42, 'Суд', 100], [42, 'Суд', 0]]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'court');
  expect(screen.queryByRole('button', { name: 'Первая страница' })).toBeNull();
});

it('returns to the actual previous page when a listing fails or the provider changes its page size', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const file = (name: string) => ({ name, isDirectory: false, size: 321, modified: null });
  const first = { items: [file('Первый.pdf')], nextOffset: 100, pageSize: 100 };
  const second = { items: [file('Второй.pdf')], nextOffset: 140, pageSize: 40 };
  const shortenedSecond = { ...second, nextOffset: null };
  list.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    .mockRejectedValueOnce(new Error('Не удалось прочитать список'))
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce({ items: [file('Третий.pdf')], nextOffset: null, pageSize: 30 })
    .mockResolvedValueOnce({ items: [], nextOffset: null, pageSize: 30 })
    .mockResolvedValueOnce(shortenedSecond).mockResolvedValueOnce(first);
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Далее' }));
  await screen.findByText('Второй.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
  await screen.findByText('Не удалось прочитать список');
  fireEvent.click(screen.getByRole('button', { name: /^Назад$/ }));
  await screen.findByText('Второй.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
  await screen.findByText('Третий.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));
  expect(screen.queryByText('Третий.pdf')).toBeNull();
  await screen.findByText('Второй.pdf');
  expect(screen.queryByRole('button', { name: 'Далее' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Назад$/ }));
  await screen.findByText('Первый.pdf');
  expect(list.mock.calls.map(([, , offset]) => offset)).toEqual([0, 100, 140, 100, 140, 140, 100, 0]);
  expect(screen.queryByRole('button', { name: /^Назад$/ })).toBeNull();
});

it.each([404, 409])('returns from an unavailable or replaced subfolder to the verified root (%s)', async status => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockRejectedValueOnce(new ApiHttpFailure(status, 'Папка или файл недоступны.'))
    .mockResolvedValueOnce({ items: [{ name: 'Новая папка', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 });
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', status === 409
    ? 'Открытая подпапка изменилась. Выберите её заново из папки дела.'
    : 'Открытая подпапка недоступна. Проверьте её расположение в папке дела.');
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Вернуться в папку дела' }));
  await screen.findByText('Новая папка');
  expect(list.mock.calls.map(call => call.slice(1, 4))).toEqual([['', 0, '"bound"'], ['Суд', 0, '"bound"'], ['', 0, '"bound"']]);
});

it.each([false, true])('requires the same subfolder on the next page and opens its replacement from page one (picker: %s)', async picker => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const root = { items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 };
  const original = { items: [{ name: 'Старые документы', isDirectory: true, size: null, modified: null }], nextOffset: 100, pageSize: 100, folderVersion: 'old-court' };
  const replacement = { items: [{ name: 'Новые документы', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100, folderVersion: 'new-court' };
  list.mockResolvedValueOnce(root).mockResolvedValueOnce(original)
    .mockRejectedValueOnce(new ApiHttpFailure(409, 'Подпапка дела изменилась. Выберите папку заново.'))
    .mockResolvedValueOnce(root).mockResolvedValueOnce(replacement);
  const onSelect = vi.fn();
  if (picker) {
    render(<CaseDiskFolderPicker caseId={42} version={'"bound"'} initialPath="" capture={owner.capture} onSelect={onSelect} />);
  } else {
    render(<StaffDiskFolder />);
    fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  }
  const openFolder = () => screen.findByRole('button', { name: picker ? 'Суд' : 'Открыть' });
  fireEvent.click(await openFolder());
  await screen.findByText('Старые документы');
  fireEvent.click(screen.getByRole('button', { name: picker ? 'Следующая страница папок' : 'Далее' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 100, '"bound"', expect.any(AbortSignal), 'old-court');
  expect(screen.queryByText('Старые документы')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Выбрать эту папку' })).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: picker ? 'Папка дела' : 'Вернуться в папку дела' }));
  fireEvent.click(await openFolder());
  await screen.findByText('Новые документы');
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal));
  if (picker) {
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать эту папку' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('Суд', 'new-court');
  }
});

it.each([false, true])('pins the chosen subfolder when reopening its path (server conflict: %s)', async conflict => {
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const root = { items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 };
  const original = { ...root, items: [{ ...root.items[0], name: 'Старые документы' }], folderVersion: 'old-court' };
  const replacement = { ...root, items: [{ ...root.items[0], name: 'Новые документы' }], folderVersion: 'new-court' };
  list.mockResolvedValueOnce(root).mockResolvedValueOnce(original);
  if (conflict) list.mockRejectedValueOnce(new ApiHttpFailure(409, 'Подпапка дела изменилась. Выберите папку заново.'));
  else list.mockResolvedValueOnce(replacement);
  list.mockResolvedValueOnce(root).mockResolvedValueOnce(replacement);
  const onSelect = vi.fn();
  render(<CaseDiskFolderPicker caseId={42} version={'"bound"'} initialPath="" capture={owner.capture} onSelect={onSelect} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
  await screen.findByRole('button', { name: 'Старые документы' });

  fireEvent.click(screen.getByRole('button', { name: 'Перейти к папке' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', conflict
    ? 'Подпапка дела изменилась. Выберите папку заново.'
    : 'Открытая подпапка изменилась. Выберите её заново из родительской папки.');
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'old-court');
  expect(screen.queryByRole('button', { name: 'Новые документы' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Выбрать эту папку' })).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'К родительской папке' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
  await screen.findByRole('button', { name: 'Новые документы' });
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal));
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать эту папку' }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('Суд', 'new-court');
});

it('offers to recheck the binding when the root folder is unavailable', async () => {
  const read = vi.mocked(apiService.getCaseDiskFolder);
  const bound = { linked: true, connectionId: null, path: null, version: '"bound"' };
  read.mockResolvedValueOnce(bound).mockResolvedValueOnce(bound)
    .mockResolvedValueOnce({ linked: false, connectionId: null, path: null, version: null });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockRejectedValueOnce(new ApiHttpFailure(404, 'Папка или файл недоступны.'));
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Перепроверить привязку папки' }));
  expect(await screen.findByText('Папка к этому делу пока не привязана.')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
  expect(list).toHaveBeenCalledOnce();
});

it('checks access to the case when a previously opened subfolder is no longer available', async () => {
  const read = vi.mocked(apiService.getCaseDiskFolder);
  const bound = { linked: true, connectionId: null, path: null, version: '"bound"' };
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const empty = { items: [], nextOffset: null, pageSize: 100 };
  read.mockResolvedValueOnce(bound).mockRejectedValueOnce(new ApiHttpFailure(404, 'Дело недоступно.'))
    .mockResolvedValueOnce({ ...bound, version: '"new"' });
  list.mockResolvedValueOnce({ ...empty, items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }] })
    .mockResolvedValueOnce({ ...empty, folderVersion: 'court', items: [{ name: 'Решение.pdf', isDirectory: false, size: 10, modified: null }] })
    .mockRejectedValueOnce(new ApiHttpFailure(404, 'Папка или файл недоступны.'))
    .mockResolvedValueOnce({ ...empty, items: [{ name: 'Новая папка', isDirectory: true, size: null, modified: null }] });
  render(<StaffDiskFolder />);

  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  await screen.findByText('Решение.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));

  const recheck = await screen.findByRole('button', { name: 'Повторить проверку привязки' });
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('navigation', { name: 'Путь к папке на Яндекс.Диске' })).toBeNull();
  expect(screen.queryByText('Решение.pdf')).toBeNull();
  fireEvent.click(recheck);
  await screen.findByText('Новая папка');
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"new"', expect.any(AbortSignal));
});

it.each([401, 403])('hides the folder after a download is denied (%s)', async status => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [
    { name: 'Решение.pdf', isDirectory: false, size: 10, modified: null },
  ], nextOffset: null, pageSize: 100 });
  vi.mocked(apiService.downloadCaseDiskFile).mockRejectedValueOnce(new ApiHttpFailure(status, 'Доступ закрыт.'));
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Скачать' }));

  await screen.findByRole('button', { name: 'Повторить проверку привязки' });
  expect(screen.queryByText('Решение.pdf')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  expect(downloadBlob).not.toHaveBeenCalled();
});

it.each(['download', 'copy'])('rechecks the binding before reading the old folder after a 404 during %s', async action => {
  const read = vi.mocked(apiService.getCaseDiskFolder);
  const bound = { linked: true, connectionId: null, path: null, version: '"bound"' };
  const replacement = { ...bound, version: '"replacement"' };
  read.mockResolvedValueOnce(bound);
  if (action === 'download') read.mockRejectedValueOnce(new ApiHttpFailure(404, 'Дело недоступно.'));
  else read.mockResolvedValueOnce(replacement);
  read.mockResolvedValue(replacement);
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const file = { name: 'Старый файл.pdf', isDirectory: false, size: 42, modified: null };
  list.mockResolvedValueOnce({ items: [file], nextOffset: null, pageSize: 100 })
    .mockResolvedValue({ items: [{ ...file, name: 'Новый файл.pdf' }], nextOffset: null, pageSize: 100 });
  const unavailable = new ApiHttpFailure(404, 'Объект недоступен.');
  const download = vi.mocked(apiService.downloadCaseDiskFile).mockRejectedValueOnce(unavailable);
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder).mockRejectedValueOnce(unavailable);
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 42,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  await screen.findByText(file.name);
  if (action === 'download') fireEvent.click(screen.getByRole('button', { name: 'Скачать' }));
  else {
    fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить в папку дела' }));
  }

  const retry = await screen.findByRole('button', { name: 'Повторить проверку привязки' });
  expect(read).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledOnce();
  expect(screen.queryByText(file.name)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  expect(downloadBlob).not.toHaveBeenCalled();

  fireEvent.click(retry);
  await screen.findByText('Новый файл.pdf');
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"replacement"', expect.any(AbortSignal));
  expect(screen.getByRole('button', { name: 'Сохранить в папку дела' })).toHaveProperty('disabled', true);
  expect(download).toHaveBeenCalledTimes(action === 'download' ? 1 : 0);
  expect(copy).toHaveBeenCalledTimes(action === 'copy' ? 1 : 0);
});

it.each([404, 409])('uses the confirmed subfolder when recovering from a rejected download (%s)', async status => {
  const binding = vi.mocked(apiService.getCaseDiskFolder);
  binding.mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const root = { items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 };
  const currentVersion = status === 409 ? 'refreshed-court' : 'original-court';
  const refreshed = { items: [{ name: 'Оставшийся.pdf', isDirectory: false, size: 123, modified: null }],
    nextOffset: null, pageSize: 100, folderVersion: currentVersion };
  list.mockResolvedValueOnce(root)
    .mockResolvedValueOnce({ items: [{ name: 'Перемещённый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100, folderVersion: 'original-court' })
    .mockResolvedValueOnce(refreshed).mockResolvedValueOnce(root).mockResolvedValueOnce(refreshed);
  const download = vi.mocked(apiService.downloadCaseDiskFile);
  download.mockRejectedValueOnce(new ApiHttpFailure(status, 'Папка или файл недоступны.'));
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Скачать' }));
  if (status === 409) {
    const back = await screen.findByRole('button', { name: 'Вернуться в папку дела' });
    expect(screen.getByText('Папка изменилась во время скачивания.')).toBeTruthy();
    expect(screen.queryByText('Оставшийся.pdf')).toBeNull();
    expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'original-court');
    fireEvent.click(back);
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  }
  expect(await screen.findByText('Оставшийся.pdf')).toBeTruthy();
  expect(screen.queryByText('Перемещённый.pdf')).toBeNull();
  if (status === 404) {
    expect(screen.getByRole('alert').textContent).toContain('Файл недоступен для скачивания.');
    expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'original-court');
  }
  expect(binding).toHaveBeenCalledTimes(status === 404 ? 2 : 1);
  expect(download).toHaveBeenCalledExactlyOnceWith(42, 'Суд/Перемещённый.pdf', '"bound"', undefined, 'original-court');
  expect(downloadBlob).not.toHaveBeenCalled();
  const newBlob = new Blob(['refreshed file']);
  download.mockResolvedValueOnce({ blob: newBlob, fileName: 'Оставшийся.pdf' });
  fireEvent.click(screen.getByRole('button', { name: 'Скачать' }));
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(newBlob, 'Оставшийся.pdf'));
  expect(download).toHaveBeenLastCalledWith(42, 'Суд/Оставшийся.pdf', '"bound"', undefined, currentVersion);
});

it('waits for a confirmed subfolder before downloading a listed file', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const file = { name: 'Решение.pdf', isDirectory: false, size: 123, modified: null };
  const page = { items: [file], nextOffset: null, pageSize: 100 };
  vi.mocked(apiService.listCaseDiskFolder)
    .mockResolvedValueOnce({ ...page, items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }] })
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce({ ...page, folderVersion: 'court-folder' });
  const download = vi.mocked(apiService.downloadCaseDiskFile);
  const blob = new Blob(['document']);
  download.mockResolvedValueOnce({ blob, fileName: file.name });

  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  const downloadButton = await screen.findByRole('button', { name: 'Скачать' });
  expect(downloadButton).toHaveProperty('disabled', true);
  fireEvent.click(downloadButton);
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список папки' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Скачать' })).toHaveProperty('disabled', false));
  fireEvent.click(screen.getByRole('button', { name: 'Скачать' }));
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(blob, file.name));
  expect(download).toHaveBeenCalledExactlyOnceWith(42, 'Суд/Решение.pdf', '"bound"', undefined, 'court-folder');
});

it('checks the confirmed subfolder when refreshing its first page and requires reopening a replacement', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const empty = { items: [], pageSize: 100, nextOffset: null };
  const root = { ...empty, items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }] };
  const old = { ...empty, folderVersion: 'old', items: [{ name: 'Старый.pdf', isDirectory: false, size: 10, modified: null }] };
  const replacement = { ...empty, folderVersion: 'new', items: [{ name: 'Новый.pdf', isDirectory: false, size: 10, modified: null }] };
  list.mockResolvedValueOnce(root).mockResolvedValueOnce(old).mockResolvedValueOnce(old)
    .mockResolvedValueOnce(replacement).mockResolvedValueOnce(root).mockResolvedValueOnce(replacement);

  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  await screen.findByText('Старый.pdf');
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));
  await screen.findByText('Старый.pdf');
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'old');
  fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Выберите её заново из папки дела');
  expect(screen.queryByText('Новый.pdf')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Вернуться в папку дела' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  expect(await screen.findByText('Новый.pdf')).toBeTruthy();
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal));
  expect(apiService.downloadCaseDiskFile).not.toHaveBeenCalled();
  expect(apiService.uploadCaseDocumentToBoundDiskFolder).not.toHaveBeenCalled();
});

it('hides old files after a rejected download and lists the new folder only after refreshing the binding', async () => {
  vi.mocked(apiService.getCaseDiskFolder)
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"old"' })
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"new"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Старый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [{ name: 'Новый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100 });
  const download = vi.mocked(apiService.downloadCaseDiskFile);
  download.mockRejectedValueOnce(new ApiHttpFailure(412, 'Настройки папки уже изменились.'));
  render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Скачать' }));
  expect(await screen.findByText('Настройки папки уже изменились.')).toBeTruthy();
  expect(screen.queryByText('Старый.pdf')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку привязки' }));
  expect(await screen.findByText('Новый.pdf')).toBeTruthy();
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"new"', expect.any(AbortSignal));
  expect(download.mock.calls).toEqual([[42, 'Старый.pdf', '"old"']]);
});

it.each(['file', 'conflict'] as const)('ignores a delayed download %s after the case folder is rebound', async late => {
  const read = vi.mocked(apiService.getCaseDiskFolder);
  read.mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"old"' })
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"new"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Старый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [{ name: 'Новый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100 });
  const download = vi.mocked(apiService.downloadCaseDiskFile);
  type Download = Awaited<ReturnType<typeof apiService.downloadCaseDiskFile>>;
  let complete!: (value: Download) => void;
  let fail!: (error: Error) => void;
  const newBlob = new Blob(['new']);
  download.mockImplementationOnce(() => new Promise<Download>((resolve, reject) => { complete = resolve; fail = reject; }))
    .mockResolvedValueOnce({ blob: newBlob, fileName: 'Новый.pdf' });

  const { rerender } = render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Скачать' }));
  expect(download).toHaveBeenCalledExactlyOnceWith(42, 'Старый.pdf', '"old"');
  rerender(<StaffDiskFolder bindingRevision={1} />);
  await screen.findByText('Новый.pdf');

  await act(async () => {
    if (late === 'file') complete({ blob: new Blob(['old']), fileName: 'Старый.pdf' });
    else fail(new ApiHttpFailure(412, 'Настройки старой папки изменились.'));
  });
  expect(downloadBlob).not.toHaveBeenCalled();
  expect(screen.queryByText('Настройки старой папки изменились.')).toBeNull();
  expect(screen.queryByText('Старый.pdf')).toBeNull();
  const downloadCurrent = screen.getByRole('button', { name: 'Скачать' });
  expect(downloadCurrent).toHaveProperty('disabled', false);
  fireEvent.click(downloadCurrent);
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(newBlob, 'Новый.pdf'));
  expect(download).toHaveBeenLastCalledWith(42, 'Новый.pdf', '"new"');
});

it.each([true, false])('restores the open subfolder and page only for the same verified binding (%s)', async sameBinding => {
  const original = { linked: true, connectionId: 'work', path: 'Дело', version: '"bound"' };
  const read = vi.mocked(apiService.getCaseDiskFolder);
  read.mockResolvedValueOnce(original)
    .mockRejectedValueOnce(new Error('Связь временно потеряна.'))
    .mockResolvedValueOnce(sameBinding ? original : { ...original, path: 'Новое дело', version: '"new"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [], nextOffset: 100, pageSize: 100, folderVersion: 'court' })
    .mockResolvedValueOnce({ items: [{ name: 'Старый.pdf', isDirectory: false, size: 100, modified: null }], nextOffset: null, pageSize: 100, folderVersion: 'court' })
    .mockResolvedValueOnce({ items: [{ name: 'Проверенный.pdf', isDirectory: false, size: 100, modified: null }], nextOffset: null, pageSize: 100, folderVersion: sameBinding ? 'court' : null });
  const { rerender } = render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Далее' }));
  await screen.findByText('Старый.pdf');

  rerender(<StaffDiskFolder bindingRevision={1} />);
  const retry = await screen.findByRole('button', { name: 'Повторить проверку привязки' });
  expect(screen.queryByText('Старый.pdf')).toBeNull();
  expect(list).toHaveBeenCalledTimes(3);
  fireEvent.click(retry);
  await screen.findByText('Проверенный.pdf');
  if (sameBinding) expect(list).toHaveBeenLastCalledWith(42, 'Суд', 100, '"bound"', expect.any(AbortSignal), 'court');
  else expect(list).toHaveBeenLastCalledWith(42, '', 0, '"new"', expect.any(AbortSignal));
});

it('requires the employee to reselect a document before copying it to a changed folder', async () => {
  vi.mocked(apiService.getCaseDiskFolder)
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"old"' })
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"new"' });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  copy.mockRejectedValueOnce(new ApiHttpFailure(412, 'Настройки папки уже изменились.'))
    .mockResolvedValueOnce({ success: true, path: 'Решение.pdf' });
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[document]} />);

  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  const selectName = 'Документ из карточки дела';
  const copyName = 'Сохранить в папку дела';
  await screen.findByText('На этой странице нет файлов и папок.');
  fireEvent.change(screen.getByLabelText(selectName), { target: { value: '17' } });
  fireEvent.click(screen.getByRole('button', { name: copyName }));
  await screen.findByText('Настройки папки уже изменились.');
  fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку привязки' }));

  const updatedSelect = await screen.findByLabelText(selectName);
  await screen.findByText('На этой странице нет файлов и папок.');
  expect(updatedSelect).toHaveProperty('value', '');
  expect(screen.getByRole('button', { name: copyName })).toHaveProperty('disabled', true);
  expect(copy.mock.calls).toEqual([[42, 17, '"old"']]);
  fireEvent.change(updatedSelect, { target: { value: '17' } });
  fireEvent.click(screen.getByRole('button', { name: copyName }));
  expect(await screen.findByText('Документ сохранён в папке дела.')).toBeTruthy();
  expect(copy.mock.calls).toEqual([[42, 17, '"old"'], [42, 17, '"new"']]);
  expect(updatedSelect).toHaveProperty('value', '');
});

it('keeps a late copy receipt out of the new folder', async () => {
  vi.mocked(apiService.getCaseDiskFolder)
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"old"' })
    .mockResolvedValueOnce({ linked: true, connectionId: null, path: null, version: '"new"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const empty = { items: [], nextOffset: null, pageSize: 100 };
  list.mockResolvedValueOnce({ ...empty, items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }] })
    .mockResolvedValueOnce({ ...empty, folderVersion: 'court-folder' })
    .mockResolvedValueOnce({ ...empty, items: [{ name: 'Новый.pdf', isDirectory: false, size: 123, modified: null }] });
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  type Copy = Awaited<ReturnType<typeof apiService.uploadCaseDocumentToBoundDiskFolder>>;
  let complete!: (value: Copy) => void;
  copy.mockImplementationOnce(() => new Promise<Copy>(resolve => { complete = resolve; }));
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  const { rerender } = render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  await screen.findByText('На этой странице нет файлов и папок.');
  fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить в открытую подпапку' }));
  expect(copy).toHaveBeenCalledExactlyOnceWith(42, 17, '"old"', undefined, 'Суд', 'court-folder');

  rerender(<StaffDiskFolder documents={[document]} bindingRevision={1} />);
  await screen.findByText('Новый.pdf');
  await act(async () => complete({ success: true, path: 'Суд/Решение.pdf' }));

  expect(screen.queryByText('Документ сохранён в папке дела.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать сохранённую копию' })).toBeNull();
  expect(screen.getByLabelText('Документ из карточки дела')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Документ из карточки дела')).toHaveProperty('disabled', false);
  expect(list).toHaveBeenCalledTimes(3);
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"new"', expect.any(AbortSignal));
  expect(copy).toHaveBeenCalledTimes(1);
});

it('returns directly to any parent folder and clears the selected copy when navigating', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockImplementation(async (_caseId, path, offset) => {
    if (path === '' && offset === 0) return { items: [], nextOffset: 100, pageSize: 100 };
    if (path === 'Суд' && offset === 0) return { items: [], nextOffset: 100, pageSize: 100, folderVersion: 'folder-' + path };
    const folder = { '': 'Суд', 'Суд': 'Первая инстанция', 'Суд/Первая инстанция': '2026' }[path as '' | 'Суд' | 'Суд/Первая инстанция'];
    return { items: folder ? [{ name: folder, isDirectory: true, size: null, modified: null }] : [],
      nextOffset: null, pageSize: 100, folderVersion: path ? 'folder-' + path : null };
  });
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  for (const folder of ['Суд', 'Первая инстанция', '2026']) {
    if (folder !== '2026') fireEvent.click(await screen.findByRole('button', { name: 'Далее' }));
    const row = (await screen.findByText(folder, { selector: 'li > span' })).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Открыть' }));
  }
  await screen.findByText('На этой странице нет файлов и папок.');
  const path = within(screen.getByRole('navigation', { name: 'Путь к папке на Яндекс.Диске' }));
  expect(path.getByText('2026').getAttribute('aria-current')).toBe('location');
  expect(path.queryByRole('button', { name: '2026' })).toBeNull();
  const selection = screen.getByLabelText('Документ из карточки дела');
  fireEvent.change(selection, { target: { value: '17' } });
  expect(selection).toHaveProperty('value', '17');

  fireEvent.click(path.getByRole('button', { name: 'Суд' }));
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 100, '"bound"', expect.any(AbortSignal), 'folder-Суд');
  expect(selection).toHaveProperty('value', '');
  expect(path.getByText('Суд').getAttribute('aria-current')).toBe('location');

  fireEvent.click(path.getByRole('button', { name: 'Папка дела' }));
  expect(list).toHaveBeenLastCalledWith(42, '', 100, '"bound"', expect.any(AbortSignal));
  expect(path.getByText('Папка дела').getAttribute('aria-current')).toBe('location');
  await screen.findByText('Суд', { selector: 'li > span' });
  fireEvent.click(screen.getByRole('button', { name: /^Назад$/ }));
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"bound"', expect.any(AbortSignal));
  expect(apiService.uploadCaseDocumentToBoundDiskFolder).not.toHaveBeenCalled();
});

it('distinguishes same-name versions and copies the selected document ID', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  vi.mocked(apiService.listCaseDiskFolder).mockResolvedValue({ items: [], nextOffset: null, pageSize: 100 });
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  copy.mockResolvedValue({ success: true, path: 'Решение.pdf' });
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[
    { ...document, id: 16, isLatestVersion: false },
    document,
    { ...document, id: 18, documentKey: 'other-decision' },
  ]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  await screen.findByText('На этой странице нет файлов и папок.');
  const picker = screen.getByLabelText('Документ из карточки дела');
  expect(within(picker).getAllByRole('option').slice(1).map(option => option.textContent)).toEqual([
    'Решение.pdf · версия 1 (актуальная) · №17',
    'Решение.pdf · версия 1 (актуальная) · №18',
    'Решение.pdf · версия 1 (предыдущая)',
  ]);
  await waitFor(() => expect(picker).toHaveProperty('disabled', false));
  const search = screen.getByRole('searchbox', { name: 'Поиск документа для копирования' });
  const save = screen.getByRole('button', { name: 'Сохранить в папку дела' });
  fireEvent.change(picker, { target: { value: '17' } });
  fireEvent.change(search, { target: { value: ' №18 ' } });
  expect(within(picker).getAllByRole('option')).toHaveLength(2);
  expect(within(picker).getByRole('option', { name: /№18$/ })).toBeTruthy();
  expect(picker).toHaveProperty('value', '');
  expect(save).toHaveProperty('disabled', true);

  fireEvent.change(search, { target: { value: 'неизвестный файл' } });
  expect(screen.getByText('Документы по этому запросу не найдены.')).toBeTruthy();
  fireEvent.change(search, { target: { value: 'РЕШЕНИЕ.PDF' } });
  expect(within(picker).getAllByRole('option')).toHaveLength(4);
  expect(picker).toHaveProperty('value', '');
  fireEvent.change(picker, { target: { value: '18' } });
  fireEvent.click(save);
  expect(await screen.findByText('Документ сохранён в папке дела.')).toBeTruthy();
  expect(copy).toHaveBeenCalledExactlyOnceWith(42, 18, '"bound"');
});

it.each([
  { status: 404, available: true },
  { status: 404, available: false },
  { status: 409, available: true },
])('rechecks the destination after a copy returns $status (folder still available: $available)', async ({ status, available }) => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  const empty = { items: [], nextOffset: null, pageSize: 100 };
  list.mockResolvedValueOnce({ ...empty, items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }] })
    .mockResolvedValueOnce({ ...empty, folderVersion: 'court-folder' });
  if (status === 409) list.mockResolvedValueOnce({ ...empty, folderVersion: 'court-folder', items: [
    { name: 'Решение.pdf', isDirectory: false, size: 122, modified: null },
  ] });
  else if (available) list.mockResolvedValueOnce({ ...empty, folderVersion: 'court-folder' });
  else list.mockRejectedValueOnce(new ApiHttpFailure(404, 'Папка недоступна.'));
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  copy.mockRejectedValueOnce(new ApiHttpFailure(status, 'Не удалось сохранить на Диске.'));
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  await screen.findByText('На этой странице нет файлов и папок.');
  const picker = screen.getByLabelText('Документ из карточки дела');
  fireEvent.change(picker, { target: { value: '17' } });
  const save = screen.getByRole('button', { name: 'Сохранить в открытую подпапку' });
  fireEvent.click(save);
  await screen.findByText(status === 409 ? /Копия не сохранена.*файл с таким именем/
    : 'Не удалось сохранить копию. Проверьте исходный документ и открытую папку.');
  if (status === 409) expect(await screen.findByRole('button', { name: 'Скачать' })).toBeTruthy();
  else if (available) await screen.findByText('На этой странице нет файлов и папок.');
  else expect(await screen.findByRole('button', { name: 'Вернуться в папку дела' })).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(3);
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'court-folder');
  expect(picker).toHaveProperty('value', '');
  expect(save).toHaveProperty('disabled', true);
  expect(copy).toHaveBeenCalledExactlyOnceWith(42, 17, '"bound"', undefined, 'Суд', 'court-folder');
  expect(screen.queryByText('Документ сохранён в папке дела.')).toBeNull();
});

it.each([new Error('Ответ потерян'), new ApiHttpFailure(503, 'Сервис недоступен'), null,
  'Другая папка/Решение.pdf', 'Суд/Другой файл.pdf', 'replaced after unknown'])(
  'refreshes the same folder after an unconfirmed copy and waits for an explicit repeat (%s)', async failure => {
    vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
    const list = vi.mocked(apiService.listCaseDiskFolder);
    const empty = { items: [], nextOffset: null, pageSize: 100 };
    const file = { name: 'Решение.pdf', isDirectory: false, size: 321, modified: null };
    let completeList!: (value: Awaited<ReturnType<typeof apiService.listCaseDiskFolder>>) => void;
    list.mockResolvedValueOnce({ ...empty, items: [{ ...file, name: 'Суд', isDirectory: true }] })
      .mockResolvedValueOnce({ ...empty, folderVersion: 'court-folder' })
      .mockImplementationOnce(() => new Promise(resolve => { completeList = resolve; }))
      .mockImplementation(async (_caseId, path) => path
        ? { ...empty, folderVersion: failure === 'replaced after unknown' ? 'new-folder' : 'court-folder', items: [file] }
        : { ...empty, items: [{ ...file, name: 'Суд', isDirectory: true }] });
    const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
    const replaced = failure === 'replaced after unknown';
    if (replaced) copy.mockRejectedValueOnce(new Error('Ответ потерян'));
    else if (failure instanceof Error) copy.mockRejectedValueOnce(failure);
    else if (typeof failure === 'string') copy.mockResolvedValueOnce({ success: true, path: failure });
    else copy.mockResolvedValueOnce({ success: false, path: '' });
    copy.mockResolvedValueOnce({ success: true, path: 'Суд/Решение.pdf' });
    const document: ClientCaseDocument = {
      id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
      originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
      uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
    };
    render(<StaffDiskFolder documents={[document]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
    await screen.findByText('На этой странице нет файлов и папок.');
    fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить в открытую подпапку' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Файл мог уже появиться в этой папке');
    expect(screen.queryByText('Документ сохранён в папке дела.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Скачать сохранённую копию' })).toBeNull();
    const retry = screen.getByRole('button', { name: 'Повторить сохранение копии' });
    expect(retry).toHaveProperty('disabled', true);
    expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'court-folder');
    expect(copy).toHaveBeenCalledTimes(1);
    const refreshedVersion = replaced ? 'new-folder' : 'court-folder';
    completeList({ ...empty, folderVersion: refreshedVersion, items: [file] });
    expect(copy).toHaveBeenCalledTimes(1);
    if (replaced) {
      const root = await screen.findByRole('button', { name: 'Вернуться в папку дела' });
      expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Повторить сохранение копии' })).toBeNull();
      fireEvent.click(root);
      fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
      await screen.findByRole('button', { name: 'Скачать' });
      const save = screen.getByRole('button', { name: 'Сохранить в открытую подпапку' });
      expect(save).toHaveProperty('disabled', true);
      fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
      fireEvent.click(save);
    } else {
      expect(await screen.findByRole('button', { name: 'Скачать' })).toBeTruthy();
      fireEvent.click(retry);
    }
    expect(await screen.findByText('Документ сохранён в папке дела.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(copy.mock.calls).toEqual([
      [42, 17, '"bound"', undefined, 'Суд', 'court-folder'],
      [42, 17, '"bound"', undefined, 'Суд', refreshedVersion],
    ]);
  },
);

it.each([
  { folder: '', outcome: 'match' },
  { folder: 'Суд', outcome: 'match' },
  { folder: 'Суд', outcome: 'different' },
  { folder: 'Суд', outcome: 'unexpected-path' },
  { folder: 'Суд', outcome: 'changed-folder' },
  { folder: 'Суд', outcome: 'binding-unavailable' },
])('verifies an unconfirmed copy without resending it ($folder, $outcome)', async ({ folder, outcome }) => {
  const binding = { linked: true, connectionId: null, path: null, version: '"bound"' };
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue(binding);
  const file = { name: 'Решение.pdf', isDirectory: false, size: 321, modified: null };
  vi.mocked(apiService.listCaseDiskFolder).mockImplementation(async (_caseId, path) => ({
    items: folder && !path ? [{ ...file, name: folder, isDirectory: true }] : [file],
    nextOffset: null, pageSize: 100, folderVersion: path ? 'court-folder' : null,
  }));
  const upload = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  upload.mockRejectedValueOnce(new Error('Ответ потерян'));
  const verify = vi.mocked(apiService.verifyCaseDocumentOnBoundDisk);
  const path = folder ? folder + '/' + file.name : file.name;
  if (outcome === 'match') verify.mockResolvedValueOnce({ success: true, path });
  if (outcome === 'different') verify.mockResolvedValueOnce({ success: false, path: '', verificationStatus: 'different' });
  if (outcome === 'unexpected-path') verify.mockResolvedValueOnce({ success: true, path: 'Другая папка/' + file.name });
  if (outcome === 'changed-folder') verify.mockRejectedValueOnce(new ApiHttpFailure(409, 'Подпапка изменилась.', {
    code: 'case-disk-folder-selection-changed',
  }));
  if (outcome === 'binding-unavailable') verify.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ закрыт.'));
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: file.name, contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  if (folder) fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  await screen.findByRole('button', { name: 'Скачать' });
  fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
  fireEvent.click(screen.getByRole('button', { name: folder ? 'Сохранить в открытую подпапку' : 'Сохранить в папку дела' }));
  const check = await screen.findByRole('button', { name: 'Проверить копию на Диске' });
  await waitFor(() => expect(check).toHaveProperty('disabled', false));
  expect(verify).not.toHaveBeenCalled();
  fireEvent.click(check);

  if (outcome === 'match') {
    await screen.findByText('Копия совпадает с исходным документом в CRM.');
    await screen.findByRole('button', { name: 'Скачать сохранённую копию' });
    expect(screen.queryByRole('button', { name: 'Повторить сохранение копии' })).toBeNull();
  } else {
    const messages: Record<string, RegExp> = {
      different: /одноимённый файл с другим содержимым/,
      'unexpected-path': /Не удалось подтвердить совпадение/,
      'changed-folder': /Подпапка дела изменилась/,
      'binding-unavailable': /Доступ закрыт/,
    };
    await screen.findByText(messages[outcome]);
    expect(screen.queryByRole('button', { name: 'Скачать сохранённую копию' })).toBeNull();
    if (outcome === 'changed-folder' || outcome === 'binding-unavailable') {
      expect(screen.queryByRole('button', { name: 'Проверить копию на Диске' })).toBeNull();
    }
  }
  expect(verify.mock.calls).toEqual([folder ? [42, 17, '"bound"', folder, 'court-folder'] : [42, 17, '"bound"', '']]);
  expect(upload).toHaveBeenCalledTimes(1);
});

it.each([true, false])('keeps the subfolder open after a confirmed copy when its file is visible: %s', async visible => {
  const savedPath = 'Суд/Решение.pdf';
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null, version: '"bound"' });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  let copied = false;
  const file = { name: 'Решение.pdf', isDirectory: false, size: 321, modified: null };
  list.mockImplementation(async (_caseId, path) => ({
    items: path ? (copied && visible ? [file] : []) : [{ name: 'Суд', isDirectory: true, size: null, modified: null }],
    nextOffset: null, pageSize: 100, folderVersion: path ? 'court-folder' : null,
  }));
  const copy = vi.mocked(apiService.uploadCaseDocumentToBoundDiskFolder);
  copy.mockImplementationOnce(async () => {
    copied = true;
    return { success: true, path: savedPath };
  });
  const document: ClientCaseDocument = {
    id: 17, clientCaseId: 42, documentKey: 'decision', version: 1, documentType: 'decision', status: 'ready',
    originalFileName: 'Решение.pdf', contentType: 'application/pdf', sizeBytes: 321,
    uploadedByName: 'Сотрудник', uploadedAt: '2026-11-13T08:00:00Z', isLatestVersion: true,
  };
  const { rerender } = render(<StaffDiskFolder documents={[document]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  const openFolder = await screen.findByRole('button', { name: 'Открыть' });
  const selection = screen.getByLabelText('Документ из карточки дела');
  fireEvent.change(selection, { target: { value: '17' } });
  fireEvent.click(openFolder);
  await screen.findByText('На этой странице нет файлов и папок.');
  expect(selection).toHaveProperty('value', '');
  const save = screen.getByRole('button', { name: 'Сохранить в открытую подпапку' });
  expect(save).toHaveProperty('disabled', true);
  fireEvent.change(selection, { target: { value: '17' } });
  fireEvent.click(save);
  expect(await screen.findByText('Документ сохранён в папке дела.')).toBeTruthy();
  if (visible) await screen.findByRole('button', { name: 'Скачать' });
  else await screen.findByText('На этой странице нет файлов и папок.');
  expect(screen.getByText('Путь внутри папки дела: Суд/Решение.pdf')).toBeTruthy();
  if (visible) expect(screen.getByText('Сохранённая копия').closest('li')?.textContent).toContain('Решение.pdf');
  else expect(screen.queryByText('Сохранённая копия')).toBeNull();
  const blob = new Blob(['file']);
  const download = vi.mocked(apiService.downloadCaseDiskFile);
  download.mockResolvedValueOnce({ blob, fileName: file.name });
  fireEvent.click(screen.getByRole('button', { name: 'Скачать сохранённую копию' }));
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(blob, file.name));
  expect(download).toHaveBeenCalledExactlyOnceWith(42, savedPath, '"bound"', undefined, 'court-folder', 17);
  expect(screen.getByText('Документ сохранён в папке дела.')).toBeTruthy();
  expect(copy).toHaveBeenCalledExactlyOnceWith(42, 17, '"bound"', undefined, 'Суд', 'court-folder');
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'court-folder');
  if (visible) {
    download.mockRejectedValueOnce(new ApiHttpFailure(409, 'Копия отличается от исходника.', { code: 'case-disk-copy-content-changed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Скачать', exact: true }));
    expect(await screen.findByText('Файл на Диске отличается от исходного документа в CRM.')).toBeTruthy();
    expect(download).toHaveBeenLastCalledWith(42, savedPath, '"bound"', undefined, 'court-folder', 17);
    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Скачать сохранённую копию' })).toBeNull();
    await screen.findByRole('button', { name: 'Скачать', exact: true });
  }
  fireEvent.click(screen.getByRole('button', { name: 'На уровень выше' }));
  expect(screen.queryByText('Документ сохранён в папке дела.')).toBeNull();
  expect(screen.queryByText(/Путь внутри папки дела:/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Скачать сохранённую копию' })).toBeNull();
  await screen.findByRole('button', { name: 'Открыть' });
  expect(list).toHaveBeenLastCalledWith(42, '', 0, '"bound"', expect.any(AbortSignal));

  fireEvent.click(screen.getByRole('button', { name: 'Открыть' }));
  if (visible) await screen.findByRole('button', { name: 'Скачать' });
  else await screen.findByText('На этой странице нет файлов и папок.');
  fireEvent.change(screen.getByLabelText('Документ из карточки дела'), { target: { value: '17' } });
  rerender(<StaffDiskFolder documents={[document]} bindingRevision={1} />);
  if (visible) await screen.findByRole('button', { name: 'Скачать' });
  else await screen.findByText('На этой странице нет файлов и папок.');
  expect(list).toHaveBeenLastCalledWith(42, 'Суд', 0, '"bound"', expect.any(AbortSignal), 'court-folder');
  expect(screen.getByRole('button', { name: 'Сохранить в открытую подпапку' })).toHaveProperty('disabled', true);
  expect(screen.getByLabelText('Документ из карточки дела')).toHaveProperty('value', '');
  expect(copy).toHaveBeenCalledTimes(1);
});
