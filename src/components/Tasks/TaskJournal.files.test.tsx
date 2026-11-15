import { setupTaskJournalTests, apiMock, authState, dialogMock, permissionsState, toastMock, todayAt, createTask, renderJournal, openFirstTaskForEdit } from './TaskJournal.test-support';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiHttpFailure } from '../../services/api';

describe('TaskJournal', () => {
  setupTaskJournalTests();


  it('loads task history and adds a comment from the edit form', async () => {
    apiMock.getTaskJournalComments.mockResolvedValueOnce([
      {
        id: 500,
        taskJournalItemId: 101,
        authorUserId: null,
        authorName: 'Система',
        kind: 'system',
        text: 'Задача создана.',
        createdAt: todayAt(9),
        updatedAt: null,
      },
    ]);

    await renderJournal();

    await openFirstTaskForEdit();

    expect(await screen.findByText('Задача создана.')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Введите комментарий'), { target: { value: 'Комментарий по задаче' } });
    fireEvent.click(screen.getByRole('button', { name: /Добавить комментарий/i }));

    await waitFor(() => expect(apiMock.createTaskJournalComment).toHaveBeenCalledWith(101, 'Комментарий по задаче', false));
    expect(await screen.findAllByText('Комментарий по задаче')).toHaveLength(1);
  });

  it.each([
    { taskCardWindowMode: 'legacy' as const, caseDocumentId: 42 },
    { taskCardWindowMode: 'modern' as const, caseDocumentId: 42 },
    { taskCardWindowMode: 'legacy' as const, caseDocumentId: null },
    { taskCardWindowMode: 'modern' as const, caseDocumentId: null },
  ])('copies the selected file in the $taskCardWindowMode card ($caseDocumentId)', async ({ taskCardWindowMode, caseDocumentId }) => {
    const olderFile = {
      id: 600,
      taskJournalItemId: 101,
      documentKey: 'late-case-file',
      version: 2,
      originalFileName: 'late-case.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      uploadedByUserId: 7,
      uploadedByName: 'Автор',
      uploadedAt: todayAt(10),
      isLatestVersion: false,
      clientCaseDocumentId: caseDocumentId,
    };
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([
      olderFile,
      { ...olderFile, id: 601, version: 3, originalFileName: 'current-case.pdf', isLatestVersion: true },
    ]);
    await renderJournal([createTask()], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') fireEvent.click(within(card).getByRole('tab', { name: 'Файлы 1' }));
    if (taskCardWindowMode === 'modern') fireEvent.click(await within(card).findByText('Предыдущие версии'));
    expect((await within(card).findAllByText(/^late-case\.pdf(?: · v2)?$/)).length).toBeGreaterThan(0);
    const copyAction = { name: 'Скопировать в папку дела на Яндекс.Диске: late-case.pdf, версия 2' };
    if (caseDocumentId === null) {
      expect(within(card).queryByText(/Документ дела #/u)).toBeNull();
    } else {
      expect((await within(card).findAllByText(/Документ дела #42/u)).length).toBeGreaterThan(0);
    }
    const copy = within(card).getByRole('button', copyAction);
    expect(apiMock.getCaseDiskFolder).not.toHaveBeenCalled();

    apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: false, version: 'unbound' });
    fireEvent.click(copy);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('К делу пока не привязана папка на Яндекс.Диске.', 'Я.Диск'));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).not.toHaveBeenCalled();

    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(copy);
    await waitFor(() => expect(copy.hasAttribute('disabled')).toBe(false));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).not.toHaveBeenCalled();

    apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: true, version: 'old-binding', path: 'Клиенты/Прежняя папка' })
      .mockResolvedValueOnce({ linked: true, version: 'new-binding', path: 'Клиенты/Текущая папка' });
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 412 Precondition Failed'));
    dialogMock.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    fireEvent.click(copy);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Скопировать файл в обновлённую папку дела?',
      description: expect.stringContaining('Клиенты/Текущая папка'),
      signal: expect.any(AbortSignal),
    })));
    await waitFor(() => expect(copy.hasAttribute('disabled')).toBe(false));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).toHaveBeenCalledExactlyOnceWith(100, 101, 600, 'old-binding');
    expect(toastMock.success).not.toHaveBeenCalled();
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockClear();

    const folderReads = apiMock.getCaseDiskFolder.mock.calls.length;
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 502 Bad Gateway - Проверьте содержимое папки перед повтором.'));
    fireEvent.click(copy);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Проверьте содержимое папки перед повтором.', 'Я.Диск'));
    await waitFor(() => expect(copy.hasAttribute('disabled')).toBe(false));
    expect(apiMock.getCaseDiskFolder).toHaveBeenCalledTimes(folderReads + 1);
    const verifyAction = { name: 'Проверить копию: late-case.pdf, версия 2' };
    apiMock.verifyTaskFileOnBoundCaseDisk
      .mockResolvedValueOnce({ success: true, path: 'current-case.pdf' })
      .mockResolvedValueOnce({ success: false, path: '', verificationStatus: 'different' })
      .mockResolvedValueOnce({ success: true, path: 'late-case.pdf' });
    const verify = await within(card).findByRole('button', verifyAction);
    fireEvent.click(verify);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Не удалось подтвердить совпадение с исходным вложением.', 'Я.Диск'));
    await waitFor(() => expect(verify.hasAttribute('disabled')).toBe(false));
    fireEvent.click(verify);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('одноимённый файл с другим содержимым'), 'Я.Диск'));
    await waitFor(() => expect(verify.hasAttribute('disabled')).toBe(false));
    fireEvent.click(verify);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Копия на Яндекс.Диске совпадает с вложением задачи.', 'Я.Диск'));
    expect(within(card).queryByRole('button', verifyAction)).toBeNull();
    expect(apiMock.verifyTaskFileOnBoundCaseDisk).toHaveBeenCalledTimes(3);
    expect(apiMock.verifyTaskFileOnBoundCaseDisk).toHaveBeenLastCalledWith(100, 101, 600, 'case-binding', '', expect.any(AbortSignal));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).toHaveBeenCalledTimes(1);
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockClear();

    apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: true, version: 'old-binding' })
      .mockResolvedValueOnce({ linked: true, version: 'new-binding' });
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 412 Precondition Failed'));
    fireEvent.click(copy);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Файл скопирован в папку дела.', 'Я.Диск'));
    expect(apiMock.getCaseDiskFolder).toHaveBeenLastCalledWith(100, expect.any(AbortSignal));
    expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      description: expect.stringContaining('БАНКРОТСТВО'),
    }));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder.mock.calls).toEqual([
      [100, 101, 600, 'old-binding'],
      [100, 101, 600, 'new-binding'],
    ]);
    expect(apiMock.uploadTaskJournalFileToYandexDisk).not.toHaveBeenCalled();
  });

  it('cancels the disk confirmation when the task card closes', async () => {
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([{
      id: 600, taskJournalItemId: 101, documentKey: 'file', version: 1, originalFileName: 'report.pdf',
      contentType: 'application/pdf', sizeBytes: 10, uploadedByName: 'Автор', uploadedAt: todayAt(10), isLatestVersion: true,
    }]);
    let settleConfirmation!: (value: boolean) => void;
    dialogMock.confirm.mockImplementationOnce(() => new Promise<boolean>(resolve => { settleConfirmation = resolve; }));
    const view = await renderJournal([createTask()]);
    await openFirstTaskForEdit();
    fireEvent.click(await screen.findByRole('button', { name: /Скопировать в папку дела на Яндекс.Диске/ }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalled());
    const [, signal] = apiMock.getCaseDiskFolder.mock.lastCall!;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { settleConfirmation(true); });
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy', 'saved'],
    ['modern', 'saved'],
    ['modern', 'wrong file name'],
    ['modern', 'rebound'],
    ['modern', 'replaced'],
    ['legacy', 'choosing'],
    ['legacy', 'missing version'],
  ] as const)('copies an attachment to a selected subfolder from the %s card: %s', async (taskCardWindowMode, outcome) => {
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([{
      id: 600, taskJournalItemId: 101, documentKey: 'file', version: 2, originalFileName: 'report.pdf',
      contentType: 'application/pdf', sizeBytes: 10, uploadedByName: 'Автор', uploadedAt: todayAt(10), isLatestVersion: true,
    }]);
    apiMock.listCaseDiskFolder.mockImplementation(async (_caseId, path) => ({
      items: path ? [] : [{ name: 'Суд', isDirectory: true, modified: null, size: null }],
      nextOffset: null, pageSize: 100, folderVersion: path && outcome !== 'missing version' ? 'court-folder' : null,
    }));
    if (outcome === 'rebound') {
      apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 412 Precondition Failed'));
    } else if (outcome === 'replaced') {
      apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new ApiHttpFailure(409,
        'Подпапка дела изменилась.', { code: 'case-disk-folder-selection-changed' }));
    } else {
      apiMock.uploadTaskFileToBoundCaseDiskFolder.mockResolvedValueOnce({
        success: true, path: outcome === 'wrong file name' ? 'Суд/other.pdf' : 'Суд/report.pdf',
      });
    }
    let accept!: (value: boolean) => void;
    dialogMock.confirm.mockImplementationOnce(() => new Promise<boolean>(resolve => { accept = resolve; }));
    await renderJournal([createTask()], { settings: { taskCardWindowMode } });
    await openFirstTaskForEdit();
    const card = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') fireEvent.click(within(card).getByRole('tab', { name: 'Файлы 1' }));
    fireEvent.click(await within(card).findByRole('button', { name: 'Скопировать в папку дела на Яндекс.Диске: report.pdf, версия 2' }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(1));
    const content = render(dialogMock.confirm.mock.lastCall![0].content);
    fireEvent.click(content.getByRole('button', { name: 'Выбрать подпапку' }));
    fireEvent.click(await content.findByRole('button', { name: 'Суд' }));
    const selectFolder = await content.findByRole('button', { name: 'Выбрать эту папку' });
    expect(apiMock.listCaseDiskFolder).toHaveBeenLastCalledWith(100, 'Суд', 0, 'case-binding', expect.any(AbortSignal));
    if (outcome === 'missing version') {
      expect(selectFolder).toHaveProperty('disabled', true);
      expect(content.getByRole('alert').textContent).toContain('Не удалось подтвердить выбранную подпапку.');
    } else if (outcome !== 'choosing') {
      fireEvent.click(selectFolder);
      expect(content.getByText('Папка для копии: Суд')).toBeTruthy();
    }
    await act(async () => { accept(true); });

    if (outcome === 'choosing' || outcome === 'missing version') {
      expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).not.toHaveBeenCalled();
      expect(toastMock.info).toHaveBeenCalledWith('Выберите папку перед копированием файла.', 'Я.Диск');
    } else {
      expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).toHaveBeenCalledExactlyOnceWith(100, 101, 600, 'case-binding', 'Суд', 'court-folder');
      expect(apiMock.getCaseDiskFolder).toHaveBeenCalledTimes(1);
      if (outcome === 'rebound') {
        expect(toastMock.error).toHaveBeenCalledWith('Папка дела изменилась. Откройте копирование и выберите подпапку заново.', 'Я.Диск');
      } else if (outcome === 'replaced') {
        expect(toastMock.error).toHaveBeenCalledWith('Подпапка дела изменилась. Выберите папку заново.', 'Я.Диск');
      } else if (outcome === 'wrong file name') {
        expect(toastMock.error).toHaveBeenCalledWith('Яндекс.Диск не подтвердил запись. Нажмите «Проверить копию».', 'Я.Диск');
        expect(toastMock.success).not.toHaveBeenCalled();
        apiMock.verifyTaskFileOnBoundCaseDisk.mockResolvedValueOnce({ success: true, path: 'Суд/report.pdf' });
        fireEvent.click(await within(card).findByRole('button', { name: /Проверить копию/ }));
        await waitFor(() => expect(apiMock.verifyTaskFileOnBoundCaseDisk)
          .toHaveBeenCalledExactlyOnceWith(100, 101, 600, 'case-binding', 'Суд', expect.any(AbortSignal), 'court-folder'));
      } else {
        expect(toastMock.success).toHaveBeenCalledWith('Файл скопирован в подпапку «Суд».', 'Я.Диск');
      }
    }
  });

  it('shows task files and uploads a new version', async () => {
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([
      {
        id: 600,
        taskJournalItemId: 101,
        documentKey: 'doc-1',
        version: 1,
        originalFileName: 'document.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        uploadedByUserId: 7,
        uploadedByName: 'Администратор',
        uploadedAt: todayAt(10),
        isLatestVersion: true,
        clientCaseDocumentId: 42,
      },
    ]);

    await renderJournal();

    await openFirstTaskForEdit();
    expect((await screen.findAllByText('document.pdf')).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Документ дела #42/u)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Отправить файл на Я.Диск' }));
    await waitFor(() => expect(apiMock.uploadTaskJournalFileToYandexDisk).toHaveBeenCalledWith(101, 600));

    const fileInputs = document.querySelectorAll('input[type="file"]');
    fireEvent.change(fileInputs[1], {
      target: {
        files: [new File(['updated'], 'document-v2.pdf', { type: 'application/pdf' })],
      },
    });

    await waitFor(() => expect(apiMock.uploadTaskJournalFile).toHaveBeenCalledWith(101, expect.any(File), 'doc-1'));
  });

  it.each([
    { taskCanExport: false, yandexDiskCanCreate: true, taskCardWindowMode: 'legacy' as const },
    { taskCanExport: true, yandexDiskCanCreate: false, taskCardWindowMode: 'legacy' as const },
    { taskCanExport: false, yandexDiskCanCreate: true, taskCardWindowMode: 'modern' as const },
    { taskCanExport: true, yandexDiskCanCreate: false, taskCardWindowMode: 'modern' as const },
  ])('hides task file yandex upload action when required permissions are denied %#', async ({
    taskCanExport,
    yandexDiskCanCreate,
    taskCardWindowMode,
  }) => {
    authState.isAdmin = false;
    authState.user = { id: 7, fullName: 'Постановщик', email: 'author@example.com' };
    permissionsState.taskCanExport = taskCanExport;
    permissionsState.yandexDiskCanCreate = yandexDiskCanCreate;
    apiMock.getTaskJournalFiles.mockResolvedValueOnce([
      {
        id: 600,
        taskJournalItemId: 101,
        documentKey: 'doc-1',
        version: 1,
        originalFileName: 'document.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        uploadedByUserId: 7,
        uploadedByName: 'Постановщик',
        uploadedAt: todayAt(10),
        isLatestVersion: true,
        clientCaseDocumentId: 42,
      },
    ]);

    await renderJournal([
      createTask({
        authorUserId: 7,
        authorName: 'Постановщик',
        assigneeUserId: 7,
        assigneeName: 'Постановщик',
      }),
    ], { settings: { taskCardWindowMode } });

    await openFirstTaskForEdit();

    const taskCard = await screen.findByTestId(`task-${taskCardWindowMode}-card-window`);
    if (taskCardWindowMode === 'modern') {
      fireEvent.click(within(taskCard).getByRole('tab', { name: 'Файлы 1' }));
    }
    expect((await screen.findAllByText('document.pdf')).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Скачать файл' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Отправить файл на Я.Диск' })).toBeNull();
    expect(Boolean(within(taskCard).queryByRole('button', { name: /^Скопировать в папку дела на Яндекс.Диске/u }))).toBe(taskCanExport);
    expect(apiMock.uploadTaskJournalFileToYandexDisk).not.toHaveBeenCalled();
    if (taskCanExport) {
      apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: true, version: 'staff-binding', path: 'Закрытый путь' });
      fireEvent.click(within(taskCard).getByRole('button', { name: /^Скопировать в папку дела на Яндекс.Диске/u }));
      await waitFor(() => expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).toHaveBeenCalledExactlyOnceWith(100, 101, 600, 'staff-binding'));
      expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
        description: expect.not.stringContaining('Закрытый путь'),
      }));
    }
  });
});
