import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseOperationParent } from '../../hooks/useNestedCaseOperationOwner';
import { apiService } from '../../services/api';
import type { ClientCaseDocument } from '../../types';
import { CaseYandexFolderPanel } from './CaseYandexFolderPanel';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 5, role: { id: 2 } } }) }));
vi.mock('../../services/authService', () => ({
  captureAuthSessionIdentity: () => ({ epoch: 0, actor: 'synthetic', authenticated: true }),
  isAuthSessionIdentityCurrent: () => true,
}));
vi.mock('../../services/api', () => ({
  apiService: { getCaseYandexDiskFolder: vi.fn(), listCaseYandexDiskFolder: vi.fn(), uploadCaseDocument: vi.fn() },
}));

const api = vi.mocked(apiService);
const caseId = 15;
const version = 'e2f3bf04-8481-4f6c-8968-882ca2a1937c';
const owner: CaseOperationParent = {
  scope: 'synthetic-case-folder',
  busy: false,
  capture: () => ({ isCurrent: () => true }),
  begin: kind => ({ kind, isCurrent: () => true, finish: () => undefined }),
};
const receipt: ClientCaseDocument = {
  id: 1, clientCaseId: caseId, documentKey: 'fixture', version: 1, documentType: 'document', status: 'ready',
  originalFileName: 'fixture.txt', contentType: 'text/plain', sizeBytes: 4, uploadedByName: 'Fixture',
  uploadedAt: '2026-01-03T00:00:00Z', isLatestVersion: true,
};

describe('bound folder inline upload announcement', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getCaseYandexDiskFolder.mockResolvedValue({ version });
    api.listCaseYandexDiskFolder.mockResolvedValue({
      bindingVersion: version,
      page: { path: '', items: [], limit: 100, offset: 0, total: 0 },
    });
  });

  it.each(['success', 'failure'] as const)(
    'announces only active upload, then leaves %s to the existing indicator',
    async outcome => {
      let resolve!: (document: ClientCaseDocument) => void;
      let reject!: (reason: Error) => void;
      api.uploadCaseDocument.mockReturnValueOnce(new Promise((done, fail) => {
        resolve = done;
        reject = fail;
      }));
      const onUploadChanged = vi.fn();
      render(<CaseYandexFolderPanel caseId={caseId} owner={owner} canBind={false} canUpload onUploadChanged={onUploadChanged} />);
      fireEvent.click(screen.getByRole('button', { name: 'Открыть папку' }));
      const input = await screen.findByLabelText('Файл для папки дела');
      const form = input.closest('form')!;
      const announcement = within(form).getByRole('status');
      expect(announcement.textContent?.trim()).toBe('');

      const file = new File(['mock'], 'fixture.txt', { type: 'text/plain' });
      fireEvent.change(input, { target: { files: [file] } });
      expect(announcement.textContent?.trim()).toBe('');
      fireEvent.click(within(form).getByRole('button', { name: 'Загрузить в папку дела' }));
      expect(within(form).getByRole('status')).toBe(announcement);
      expect(announcement.textContent?.trim()).toBe('Загрузка файла идёт. Дождитесь результата.');
      const pendingButton = within(form).getByRole('button', { name: 'Загружаем…' });
      expect(pendingButton.matches(':disabled')).toBe(true);
      expect(within(form).queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Документ добавлен в дело.')).toBeNull();
      expect(api.uploadCaseDocument).toHaveBeenCalledExactlyOnceWith(caseId, file, { caseFolderBindingVersion: version });
      expect(onUploadChanged).not.toHaveBeenCalled();

      await act(async () => {
        if (outcome === 'success') resolve(receipt);
        else reject(new Error('Временная ошибка загрузки.'));
      });
      if (outcome === 'success') {
        const completion = await screen.findByText('Документ добавлен в дело.');
        expect(completion.getAttribute('role')).toBe('status');
        expect(within(form).queryByRole('alert')).toBeNull();
      } else {
        const alert = await within(form).findByRole('alert');
        expect(alert.textContent?.trim()).toBe('Временная ошибка загрузки.');
        expect(screen.queryByText('Документ добавлен в дело.')).toBeNull();
      }
      expect(within(form).getByRole('status')).toBe(announcement);
      expect(announcement.textContent?.trim()).toBe('');
      expect(onUploadChanged).toHaveBeenCalledExactlyOnceWith(outcome === 'success');
      expect(api.uploadCaseDocument).toHaveBeenCalledTimes(1);
    },
  );
});
