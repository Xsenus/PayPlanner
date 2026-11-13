import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiService } from '../../services/api';
import { CaseDiskFolder, type CaseDiskBindingStatus } from './CaseDiskFolder';

vi.mock('../../services/api', () => ({
  apiService: {
    getCaseDiskFolder: vi.fn(),
    getYandexDiskConnections: vi.fn(),
    listCaseDiskFolder: vi.fn(),
  },
}));

const owner = {
  scope: 'case-42',
  busy: false,
  capture: () => ({ isCurrent: () => true }),
  begin: () => null,
};

beforeEach(() => vi.resetAllMocks());

function StaffDiskFolder({ revision = 0 }: { revision?: number }) {
  const [status, setStatus] = useState<CaseDiskBindingStatus>({ kind: 'loading' });
  return <CaseDiskFolder caseId={42} canConfigure={false} canEdit={false} documents={[]} owner={owner} revision={revision}
    bindingStatus={status} onBindingStatus={setStatus} />;
}

it('lets staff browse the bound folder without loading the shared connection catalog', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null });
  vi.mocked(apiService.listCaseDiskFolder)
    .mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [{ name: 'Решение.pdf', isDirectory: false, size: 321, modified: null }], nextOffset: null, pageSize: 100 });
  render(<StaffDiskFolder />);

  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  expect(await screen.findByText('Суд')).toBeTruthy();
  expect(apiService.getYandexDiskConnections).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Привязать' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Открыть' }));
  expect(await screen.findByText('Решение.pdf')).toBeTruthy();
  expect(apiService.listCaseDiskFolder).toHaveBeenLastCalledWith(42, 'Суд', 0, expect.any(AbortSignal));
});

it('hides stale files during refresh and retries the same folder and page after an error', async () => {
  vi.mocked(apiService.getCaseDiskFolder).mockResolvedValue({ linked: true, connectionId: null, path: null });
  const list = vi.mocked(apiService.listCaseDiskFolder);
  list.mockResolvedValueOnce({ items: [{ name: 'Суд', isDirectory: true, size: null, modified: null }], nextOffset: null, pageSize: 100 })
    .mockResolvedValueOnce({ items: [], nextOffset: 100, pageSize: 100 })
    .mockResolvedValueOnce({ items: [{ name: 'Старый.pdf', isDirectory: false, size: 123, modified: null }], nextOffset: null, pageSize: 100 })
    .mockRejectedValueOnce(new Error('Не удалось прочитать список'))
    .mockResolvedValueOnce({ items: [{ name: 'Новый.pdf', isDirectory: false, size: 321, modified: null }], nextOffset: null, pageSize: 100 });
  const { rerender } = render(<StaffDiskFolder />);
  fireEvent.click(screen.getByRole('button', { name: 'Папка дела на Яндекс.Диске' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Открыть' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Далее' }));
  expect(await screen.findByText('Старый.pdf')).toBeTruthy();

  rerender(<StaffDiskFolder revision={1} />);
  expect(screen.getByText('Загружаем файлы…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Скачать' })).toBeNull();
  expect((await screen.findByRole('alert')).textContent).toBe('Не удалось прочитать список');
  fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку списка' }));
  expect(await screen.findByText('Новый.pdf')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(list.mock.calls.slice(-2).map(call => call.slice(0, 3))).toEqual([[42, 'Суд', 100], [42, 'Суд', 100]]);
});
