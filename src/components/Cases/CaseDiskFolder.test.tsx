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

function StaffDiskFolder() {
  const [status, setStatus] = useState<CaseDiskBindingStatus>({ kind: 'loading' });
  return <CaseDiskFolder caseId={42} canConfigure={false} canEdit={false} documents={[]} owner={owner} revision={0}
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
