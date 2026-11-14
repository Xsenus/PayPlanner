import { setupTaskJournalTests, apiMock, authState, dialogMock, permissionsState, toastMock, todayAt, createTask, renderJournal, openFirstTaskForEdit } from './TaskJournal.test-support';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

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
    expect((await within(card).findAllByText('late-case.pdf')).length).toBeGreaterThan(0);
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

    apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: true, version: 'old-binding' })
      .mockResolvedValueOnce({ linked: true, version: 'new-binding' });
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 412 Precondition Failed'));
    dialogMock.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    fireEvent.click(copy);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'Скопировать файл в обновлённую папку дела?',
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
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder).toHaveBeenCalledTimes(1);
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockClear();

    apiMock.getCaseDiskFolder.mockResolvedValueOnce({ linked: true, version: 'old-binding' })
      .mockResolvedValueOnce({ linked: true, version: 'new-binding' });
    apiMock.uploadTaskFileToBoundCaseDiskFolder.mockRejectedValueOnce(new Error('HTTP 412 Precondition Failed'));
    fireEvent.click(copy);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Файл скопирован в папку дела.', 'Я.Диск'));
    expect(apiMock.getCaseDiskFolder).toHaveBeenLastCalledWith(100);
    expect(dialogMock.confirm).toHaveBeenLastCalledWith(expect.objectContaining({
      description: expect.stringContaining('БАНКРОТСТВО'),
    }));
    expect(apiMock.uploadTaskFileToBoundCaseDiskFolder.mock.calls).toEqual([
      [100, 101, 600, 'old-binding'],
      [100, 101, 600, 'new-binding'],
    ]);
    expect(apiMock.uploadTaskJournalFileToYandexDisk).not.toHaveBeenCalled();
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
  });
});
