import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../contexts/DialogContext';
import { ToastProvider } from '../../contexts/ToastContext';
import { StickyNotes } from './StickyNotes';
import { copyTextToClipboard, getEffectiveBoardNotesCount } from './stickyNotesUtils';
import type { StickyNoteBoard, StickyNoteBoardMember, StickyNoteBoardMemberCandidate, StickyNoteItem } from '../../services/api';

const realtimeMock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown) => void>();
  return {
    canStart: false,
    handlers,
    connection: {
      on: (eventName: string, handler: (event: unknown) => void) => {
        handlers.set(eventName, handler);
      },
      off: (eventName: string) => {
        handlers.delete(eventName);
      },
    },
  };
});

const authMock = vi.hoisted(() => ({ userId: 1 }));

vi.mock('../../services/api', () => ({
  StickyNoteConflictError: class StickyNoteConflictError extends Error {
    constructor(public readonly serverNote: StickyNoteItem) {
      super('Sticky note version conflict');
      this.name = 'StickyNoteConflictError';
    }
  },
  apiService: {
    getStickyNoteBoards: vi.fn(),
    getStickyNotes: vi.fn(),
    getStickyNoteBoardMembers: vi.fn(),
    getStickyNoteMemberCandidates: vi.fn(),
    createStickyNoteBoard: vi.fn(),
    updateStickyNoteBoard: vi.fn(),
    createStickyNote: vi.fn(),
    updateStickyNote: vi.fn(),
    updateStickyNoteLayout: vi.fn(),
    deleteStickyNote: vi.fn(),
    deleteStickyNoteBoard: vi.fn(),
    restoreStickyNote: vi.fn(),
    upsertStickyNoteBoardMember: vi.fn(),
    deleteStickyNoteBoardMember: vi.fn(),
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: authMock.userId, fullName: 'Пользователь', email: 'user@example.com' },
  }),
}));

vi.mock('../../services/stickyNotesRealtime', () => ({
  canStartNotesHubConnection: () => realtimeMock.canStart,
  createNotesHubConnection: vi.fn(() => realtimeMock.connection),
  joinNotesBoard: vi.fn(),
  leaveNotesBoard: vi.fn(),
  startNotesHubConnection: vi.fn(async () => true),
  stopNotesHubConnection: vi.fn(),
  STICKY_NOTE_BOARD_CHANGED_EVENT: 'stickyNoteBoardChanged',
}));

import { apiService, StickyNoteConflictError } from '../../services/api';
import { joinNotesBoard, startNotesHubConnection } from '../../services/stickyNotesRealtime';

const apiMock = vi.mocked(apiService);
const joinNotesBoardMock = vi.mocked(joinNotesBoard);
const startNotesHubConnectionMock = vi.mocked(startNotesHubConnection);

const board: StickyNoteBoard = {
  id: 7,
  title: 'Рабочая доска',
  visibility: 'shared',
  ownerUserId: null,
  ownerUserName: '',
  background: 'cork',
  sortOrder: 0,
  notesCount: 0,
  canEdit: true,
  canCreateNotes: true,
  canUpdateSettings: true,
  canDelete: false,
  canDeleteNotes: true,
  canManageMembers: false,
  createdAt: '2026-06-16T00:00:00Z',
};

const personalBoard: StickyNoteBoard = {
  ...board,
  id: 9,
  title: 'Мои заметки',
  visibility: 'personal',
  ownerUserId: 1,
  ownerUserName: 'Пользователь',
  background: 'gray',
  canManageMembers: true,
};

const createdNote: StickyNoteItem = {
  id: 11,
  boardId: 7,
  text: '',
  color: 'yellow',
  x: 56,
  y: 56,
  width: 220,
  height: 180,
  zIndex: 1,
  version: 1,
  isPinned: false,
  assignedUserName: '',
  authorUserId: 1,
  authorUserName: 'Пользователь',
  lastUpdatedByUserId: 1,
  lastUpdatedByUserName: 'Пользователь',
  createdAt: '2026-06-16T00:00:00Z',
};

function renderStickyNotes() {
  return render(
    <DialogProvider>
      <ToastProvider>
        <StickyNotes />
      </ToastProvider>
    </DialogProvider>,
  );
}

async function approveDeleteDialog(user: UserEvent, title: string) {
  expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
  const deleteButtons = screen.getAllByRole('button', { name: 'Удалить' });
  await user.click(deleteButtons[deleteButtons.length - 1]);
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });

  return { promise, resolve, reject };
}

describe('StickyNotes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.userId = 1;
    realtimeMock.canStart = false;
    realtimeMock.handlers.clear();
    window.localStorage.clear();
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn();
    }
    apiMock.getStickyNoteBoards.mockResolvedValue([board]);
    apiMock.getStickyNotes.mockResolvedValue([]);
    apiMock.getStickyNoteBoardMembers.mockResolvedValue([]);
    apiMock.getStickyNoteMemberCandidates.mockResolvedValue([]);
    apiMock.createStickyNote.mockResolvedValue(createdNote);
    apiMock.updateStickyNoteBoard.mockImplementation(async (_id, payload) => ({
      ...board,
      title: payload.title,
      description: payload.description,
      background: payload.background ?? board.background,
    }));
    apiMock.deleteStickyNote.mockResolvedValue(undefined);
    apiMock.restoreStickyNote.mockResolvedValue(createdNote);
    apiMock.upsertStickyNoteBoardMember.mockResolvedValue({
      id: 5,
      boardId: 9,
      userId: 3,
      displayName: 'Анна Юрист',
      email: 'anna@example.com',
      role: 'viewer',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads boards and notes', async () => {
    renderStickyNotes();

    expect(await screen.findAllByText('Рабочая доска')).toHaveLength(2);
    expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
  });

  it('restores the last selected board from local storage', async () => {
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);

    renderStickyNotes();

    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBe('9');
  });

  it('clears the stored active board when no boards are available', async () => {
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([]);

    renderStickyNotes();

    expect(await screen.findByText('Досок пока нет.')).toBeTruthy();
    expect(apiMock.getStickyNotes).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBeNull();
    });
  });

  it('ignores stale notes responses after switching boards', async () => {
    const personalNotes = createDeferred<StickyNoteItem[]>();
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => {
      if (boardId === 9) {
        return personalNotes.promise;
      }

      return [{ ...createdNote, id: 12, boardId: 7, text: 'Рабочая заметка после переключения' }];
    });

    const user = userEvent.setup();
    renderStickyNotes();

    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    await user.click(screen.getByRole('button', { name: /Рабочая доска/i }));

    expect(await screen.findByDisplayValue('Рабочая заметка после переключения')).toBeTruthy();

    await act(async () => {
      personalNotes.resolve([{ ...createdNote, boardId: 9, text: 'Старая личная заметка' }]);
      await personalNotes.promise;
    });

    expect(screen.queryByDisplayValue('Старая личная заметка')).toBeNull();
    expect(screen.getByDisplayValue('Рабочая заметка после переключения')).toBeTruthy();
  });

  it('ignores stale notes responses when a newer refresh has already applied', async () => {
    const staleNotes = createDeferred<StickyNoteItem[]>();
    const freshNotes = createDeferred<StickyNoteItem[]>();
    apiMock.getStickyNotes
      .mockImplementationOnce(() => staleNotes.promise)
      .mockImplementationOnce(() => freshNotes.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
    await user.click(screen.getByTitle('Обновить'));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledTimes(2));

    await act(async () => {
      freshNotes.resolve([{ ...createdNote, text: 'Свежая заметка' }]);
      await freshNotes.promise;
    });
    expect(await screen.findByDisplayValue('Свежая заметка')).toBeTruthy();

    await act(async () => {
      staleNotes.resolve([{ ...createdNote, text: 'Устаревшая заметка' }]);
      await staleNotes.promise;
    });

    expect(screen.getByDisplayValue('Свежая заметка')).toBeTruthy();
    expect(screen.queryByDisplayValue('Устаревшая заметка')).toBeNull();
  });

  it('does not join a stale realtime board when hub start finishes after switching boards', async () => {
    realtimeMock.canStart = true;
    const oldBoardStart = createDeferred<boolean>();
    const newBoardStart = createDeferred<boolean>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    startNotesHubConnectionMock
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => oldBoardStart.promise)
      .mockImplementationOnce(() => newBoardStart.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByRole('button', { name: /Рабочая доска/i });
    await waitFor(() => expect(startNotesHubConnectionMock).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await waitFor(() => expect(startNotesHubConnectionMock).toHaveBeenCalledTimes(3));
    const oldBoardJoinCount = joinNotesBoardMock.mock.calls.filter(([, boardId]) => boardId === 7).length;

    await act(async () => {
      oldBoardStart.resolve(true);
      await oldBoardStart.promise;
    });
    expect(joinNotesBoardMock.mock.calls.filter(([, boardId]) => boardId === 7)).toHaveLength(oldBoardJoinCount);

    await act(async () => {
      newBoardStart.resolve(true);
      await newBoardStart.promise;
    });
    await waitFor(() => expect(joinNotesBoardMock).toHaveBeenCalledWith(realtimeMock.connection, 9));
  });

  it('creates a note on the active board', async () => {
    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: /Заметка/i }));

    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledWith(7, expect.objectContaining({
      color: 'yellow',
      width: 220,
      height: 180,
    })));
    expect(await screen.findByPlaceholderText('Текст заметки')).toBeTruthy();
  });

  it('changes a note color from the palette', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Цветная заметка' }]);
    apiMock.updateStickyNote.mockImplementation(async (_id, payload) => ({
      ...createdNote,
      text: payload.text,
      color: payload.color,
      x: payload.x,
      y: payload.y,
      width: payload.width,
      height: payload.height,
      zIndex: payload.zIndex,
      isPinned: payload.isPinned,
      version: 2,
    }));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Цветная заметка');
    await user.click(screen.getByRole('button', { name: 'Выбрать цвет заметки: Желтая' }));
    expect(screen.getByRole('group', { name: 'Палитра цветов заметки' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Цвет заметки: Синяя' }));

    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({
      color: 'blue',
      text: 'Цветная заметка',
      version: 1,
    })));
    expect(screen.getByRole('button', { name: 'Выбрать цвет заметки: Синяя' })).toBeTruthy();
  });

  it('does not duplicate a created note when realtime arrives before the API response', async () => {
    realtimeMock.canStart = true;
    const createdByRealtime = { ...createdNote, text: 'Создано почти одновременно' };
    const createdNoteResponse = createDeferred<StickyNoteItem>();
    apiMock.createStickyNote.mockImplementationOnce(() => createdNoteResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: /Заметка/i }));
    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledWith(7, expect.any(Object)));

    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteCreated',
      boardId: 7,
      note: createdByRealtime,
    });

    expect(await screen.findByDisplayValue('Создано почти одновременно')).toBeTruthy();

    await act(async () => {
      createdNoteResponse.resolve(createdByRealtime);
      await createdNoteResponse.promise;
    });

    expect(screen.getAllByDisplayValue('Создано почти одновременно')).toHaveLength(1);
  });

  it('ignores realtime note payloads that belong to another board', async () => {
    realtimeMock.canStart = true;
    renderStickyNotes();

    await screen.findByRole('button', { name: /Рабочая доска/i });
    await waitFor(() => expect(realtimeMock.handlers.has('stickyNoteBoardChanged')).toBe(true));

    act(() => {
      realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
        type: 'noteCreated',
        boardId: 7,
        note: { ...createdNote, id: 17, boardId: 9, text: 'Чужая доска' },
      });
    });

    expect(screen.queryByDisplayValue('Чужая доска')).toBeNull();
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
  });

  it('ignores a stale created note response after switching boards', async () => {
    const createdNoteResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска открыта' }]
        : []
    ));
    apiMock.createStickyNote.mockImplementationOnce(() => createdNoteResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: /Заметка/i }));
    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledWith(7, expect.any(Object)));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная доска открыта')).toBeTruthy();

    await act(async () => {
      createdNoteResponse.resolve({ ...createdNote, text: 'Поздний ответ старой доски' });
      await createdNoteResponse.promise;
    });

    expect(screen.queryByDisplayValue('Поздний ответ старой доски')).toBeNull();
    expect(screen.getByDisplayValue('Личная доска открыта')).toBeTruthy();
  });

  it('ignores a previously created note response after switching users on the same board', async () => {
    const response = createDeferred<StickyNoteItem>();
    apiMock.createStickyNote.mockImplementationOnce(() => response.promise);
    const rendered = renderStickyNotes();
    await screen.findAllByText('Рабочая доска');
    fireEvent.click(screen.getByRole('button', { name: /Заметка/i }));
    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledTimes(1));
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledTimes(2));
    await act(async () => response.resolve({ ...createdNote, text: 'Заметка прежнего сотрудника' }));
    expect(screen.queryByDisplayValue('Заметка прежнего сотрудника')).toBeNull();
  });

  it('does not show a stale create note error after switching boards', async () => {
    const createdNoteResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска после ошибки создания' }]
        : []
    ));
    apiMock.createStickyNote.mockImplementationOnce(() => createdNoteResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: /Заметка/i }));
    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledWith(7, expect.any(Object)));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная доска после ошибки создания')).toBeTruthy();

    await act(async () => {
      createdNoteResponse.reject(new Error('create failed'));
      await Promise.resolve();
    });

    expect(screen.queryByText('Не удалось создать заметку.')).toBeNull();
    expect(screen.getByDisplayValue('Личная доска после ошибки создания')).toBeTruthy();
  });

  it('switches away when the active board disappears during count refresh', async () => {
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards
      .mockResolvedValueOnce([board, personalBoard])
      .mockResolvedValue([board]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 7
        ? [{ ...createdNote, id: 12, boardId: 7, text: 'Рабочая доска после обновления' }]
        : []
    ));
    apiMock.createStickyNote.mockResolvedValue({
      ...createdNote,
      id: 13,
      boardId: 9,
      text: 'Личная заметка без доступа',
    });

    const user = userEvent.setup();
    renderStickyNotes();

    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    await user.click(screen.getByRole('button', { name: /Заметка/i }));

    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledWith(9, expect.any(Object)));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
    expect(await screen.findByDisplayValue('Рабочая доска после обновления')).toBeTruthy();
    expect(screen.queryByDisplayValue('Личная заметка без доступа')).toBeNull();
  });

  it('does not duplicate a board when the created board is already in the list', async () => {
    const user = userEvent.setup();
    apiMock.createStickyNoteBoard.mockResolvedValue({ ...board, title: 'Рабочая доска обновлена' });

    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.type(screen.getByPlaceholderText('Новая доска'), 'Рабочая доска обновлена');
    await user.click(screen.getByRole('button', { name: 'Общая' }));

    await waitFor(() => expect(apiMock.createStickyNoteBoard).toHaveBeenCalledWith({
      title: 'Рабочая доска обновлена',
      visibility: 'shared',
      background: 'cork',
    }));
    expect(screen.getAllByText('Рабочая доска обновлена')).toHaveLength(2);
    expect(screen.queryByText('Рабочая доска')).toBeNull();
  });

  it('does not switch boards or clear a new draft after a late board creation response', async () => {
    const createBoardResponse = createDeferred<StickyNoteBoard>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.createStickyNoteBoard.mockImplementationOnce(() => createBoardResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    const titleInput = screen.getByPlaceholderText('Новая доска');
    await user.type(titleInput, 'Новая общая доска');
    await user.click(screen.getByRole('button', { name: 'Общая' }));
    await waitFor(() => expect(apiMock.createStickyNoteBoard).toHaveBeenCalledWith({
      title: 'Новая общая доска',
      visibility: 'shared',
      background: 'cork',
    }));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await user.clear(titleInput);
    await user.type(titleInput, 'Следующая доска');
    await waitFor(() => expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBe('9'));

    await act(async () => {
      createBoardResponse.resolve({
        ...board,
        id: 13,
        title: 'Новая общая доска',
        sortOrder: 2,
      });
      await createBoardResponse.promise;
    });

    expect(screen.getByRole('button', { name: /Новая общая доска/i })).toBeTruthy();
    expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBe('9');
    expect(titleInput).toHaveProperty('value', 'Следующая доска');
    expect(apiMock.getStickyNotes).not.toHaveBeenCalledWith(13);
  });

  it('does not add a previous user board after switching users while creation is pending', async () => {
    const response = createDeferred<StickyNoteBoard>();
    apiMock.createStickyNoteBoard.mockImplementationOnce(() => response.promise);
    const rendered = renderStickyNotes();
    await screen.findAllByText('Рабочая доска');
    fireEvent.change(screen.getByPlaceholderText('Новая доска'), { target: { value: 'Личная старая доска' } });
    fireEvent.click(screen.getByRole('button', { name: 'Личная' }));
    await waitFor(() => expect(apiMock.createStickyNoteBoard).toHaveBeenCalledTimes(1));
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
    await act(async () => response.resolve({ ...personalBoard, id: 13, title: 'Личная старая доска' }));
    expect(screen.queryByRole('button', { name: /Личная старая доска/ })).toBeNull();
  });

  it('does not show a stale board creation error after switching boards and typing a new draft', async () => {
    const createBoardResponse = createDeferred<StickyNoteBoard>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.createStickyNoteBoard.mockImplementationOnce(() => createBoardResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    const titleInput = screen.getByPlaceholderText('Новая доска');
    await user.type(titleInput, 'Ошибочная доска');
    await user.click(screen.getByRole('button', { name: 'Общая' }));
    await waitFor(() => expect(apiMock.createStickyNoteBoard).toHaveBeenCalledWith({
      title: 'Ошибочная доска',
      visibility: 'shared',
      background: 'cork',
    }));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await user.clear(titleInput);
    await user.type(titleInput, 'Новая попытка');
    await waitFor(() => expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBe('9'));

    await act(async () => {
      createBoardResponse.reject(new Error('board creation failed'));
      await Promise.resolve();
    });

    expect(screen.queryByText('Не удалось создать доску.')).toBeNull();
    expect(window.localStorage.getItem('payplanner.stickyNotes.activeBoardId')).toBe('9');
    expect(titleInput).toHaveProperty('value', 'Новая попытка');
  });

  it('disables note creation when the board does not allow creating notes', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canCreateNotes: false }]);

    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');

    expect(screen.getByRole('button', { name: /Заметка/i })).toHaveProperty('disabled', true);
    expect(apiMock.createStickyNote).not.toHaveBeenCalled();
  });

  it('disables note creation when the active board reached the note limit', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, notesCount: 200 }]);

    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');

    const createButton = screen.getByRole('button', { name: /Заметка/i });
    expect(createButton).toHaveProperty('disabled', true);
    expect(createButton.getAttribute('title')).toBe('На одной доске можно хранить до 200 заметок.');
    expect(apiMock.createStickyNote).not.toHaveBeenCalled();
  });

  it('prefers loaded notes count when the board count is stale', () => {
    expect(getEffectiveBoardNotesCount(0, 200)).toBe(200);
    expect(getEffectiveBoardNotesCount(200, 0)).toBe(200);
    expect(getEffectiveBoardNotesCount(12, 8)).toBe(12);
  });

  it('updates board title and background from settings', async () => {
    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: 'Настройки доски' }));
    fireEvent.change(screen.getByPlaceholderText('Название доски'), { target: { value: 'Юридические заметки' } });
    fireEvent.change(screen.getByPlaceholderText('Короткое описание доски'), { target: { value: 'Напоминания по клиентским документам' } });
    await user.selectOptions(screen.getByLabelText('Фон доски'), 'gray');
    await user.click(screen.getByRole('button', { name: /Сохранить/i }));

    await waitFor(() => expect(apiMock.updateStickyNoteBoard).toHaveBeenCalledWith(7, {
      title: 'Юридические заметки',
      description: 'Напоминания по клиентским документам',
      background: 'gray',
    }));
  });

  it('hides board settings when the user can only edit notes on another personal board', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([
      {
        ...personalBoard,
        canEdit: true,
        canUpdateSettings: false,
        canManageMembers: false,
      },
    ]);

    renderStickyNotes();

    await screen.findAllByText('Мои заметки');
    expect(screen.queryByRole('button', { name: 'Настройки доски' })).toBeNull();
  });

  it('ignores previous user board settings response after switching users', async () => {
    const response = createDeferred<StickyNoteBoard>();
    apiMock.updateStickyNoteBoard.mockImplementationOnce(() => response.promise);
    const user = userEvent.setup();
    const rendered = renderStickyNotes();
    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: 'Настройки доски' }));
    fireEvent.change(screen.getByPlaceholderText('Название доски'), { target: { value: 'Название первого сотрудника' } });
    await user.click(screen.getByRole('button', { name: /Сохранить/i }));
    await waitFor(() => expect(apiMock.updateStickyNoteBoard).toHaveBeenCalledTimes(1));
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
    await act(async () => response.resolve({ ...board, title: 'Название первого сотрудника' }));
    expect(screen.queryByRole('button', { name: /Название первого сотрудника/ })).toBeNull();
    expect(screen.queryByText('Настройки доски сохранены.')).toBeNull();
  });

  it('does not show stale board settings toast after switching boards', async () => {
    const updateBoardResponse = createDeferred<StickyNoteBoard>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.updateStickyNoteBoard.mockImplementationOnce(() => updateBoardResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findAllByText('Рабочая доска');
    await user.click(screen.getByRole('button', { name: 'Настройки доски' }));
    fireEvent.change(screen.getByPlaceholderText('Название доски'), { target: { value: 'Юридические заметки' } });
    await user.selectOptions(screen.getByLabelText('Фон доски'), 'gray');
    await user.click(screen.getByRole('button', { name: /Сохранить/i }));
    await waitFor(() => expect(apiMock.updateStickyNoteBoard).toHaveBeenCalledWith(7, {
      title: 'Юридические заметки',
      description: null,
      background: 'gray',
    }));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));

    await act(async () => {
      updateBoardResponse.resolve({
        ...board,
        title: 'Юридические заметки',
        background: 'gray',
      });
      await updateBoardResponse.promise;
    });

    expect(screen.queryByText('Настройки доски сохранены.')).toBeNull();
    expect(screen.getByRole('button', { name: /Мои заметки/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Юридические заметки/i })).toBeTruthy();
  });

  it('filters notes by search text', async () => {
    apiMock.getStickyNotes.mockResolvedValue([
      { ...createdNote, id: 11, text: 'Заказать воду' },
      { ...createdNote, id: 12, text: 'Позвонить клиенту' },
    ]);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Заказать воду');
    await user.type(screen.getByPlaceholderText('Поиск'), 'клиент');

    expect(screen.queryByDisplayValue('Заказать воду')).toBeNull();
    expect(screen.getByDisplayValue('Позвонить клиенту')).toBeTruthy();
  });

  it('switches notes to the compact list view', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Напомнить бухгалтерии' }]);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Напомнить бухгалтерии');
    await user.click(screen.getByRole('button', { name: 'Показать список' }));

    expect(screen.getByRole('button', { name: 'Показать холст' })).toBeTruthy();
    expect(screen.getByDisplayValue('Напомнить бухгалтерии')).toBeTruthy();
    expect(window.localStorage.getItem('payplanner.stickyNotes.viewMode')).toBe('list');
  });

  it('restores the compact list view from local storage', async () => {
    window.localStorage.setItem('payplanner.stickyNotes.viewMode', 'list');
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Открыть списком' }]);

    renderStickyNotes();

    expect(await screen.findByRole('button', { name: 'Показать холст' })).toBeTruthy();
    expect(screen.getByDisplayValue('Открыть списком')).toBeTruthy();
  });

  it('restores a deleted note from the undo action', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Удаляемая заметка' }]);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Удаляемая заметка');
    await user.click(screen.getByTitle('Удалить'));
    expect(confirmSpy).not.toHaveBeenCalled();
    await approveDeleteDialog(user, 'Удалить заметку?');
    await screen.findAllByText('Заметка удалена');
    await user.click(screen.getAllByRole('button', { name: /Восстановить/i })[0]);

    await waitFor(() => expect(apiMock.restoreStickyNote).toHaveBeenCalledWith(11));
  });

  it('does not show a restored note on another board after switching boards', async () => {
    const restoreResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная заметка' }]
        : [{ ...createdNote, text: 'Восстановить позже' }]
    ));
    apiMock.restoreStickyNote.mockImplementationOnce(() => restoreResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Восстановить позже');
    await user.click(screen.getByTitle('Удалить'));
    await approveDeleteDialog(user, 'Удалить заметку?');
    await screen.findAllByText('Заметка удалена');
    await user.click(screen.getAllByRole('button', { name: /Восстановить/i })[0]);
    await waitFor(() => expect(apiMock.restoreStickyNote).toHaveBeenCalledWith(11));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная заметка')).toBeTruthy();

    await act(async () => {
      restoreResponse.resolve({ ...createdNote, text: 'Позднее восстановление' });
      await restoreResponse.promise;
    });

    expect(screen.queryByDisplayValue('Позднее восстановление')).toBeNull();
    expect(screen.getByDisplayValue('Личная заметка')).toBeTruthy();
  });

  it.each(['note', 'board'] as const)('does not delete a %s after the user changes while confirmation is open', async (kind) => {
    const user = userEvent.setup();
    if (kind === 'board') apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canDelete: true }]);
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Заметка для удаления' }]);
    const rendered = renderStickyNotes();
    await screen.findByDisplayValue('Заметка для удаления');
    await user.click(screen.getByTitle(kind === 'note' ? 'Удалить' : 'Удалить доску'));
    await screen.findByRole('heading', { name: kind === 'note' ? 'Удалить заметку?' : 'Удалить доску?' });
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
    const buttons = screen.getAllByRole('button', { name: 'Удалить' });
    await user.click(buttons[buttons.length - 1]);
    expect(apiMock.deleteStickyNote).not.toHaveBeenCalled();
    expect(apiMock.deleteStickyNoteBoard).not.toHaveBeenCalled();
  });

  it.each(['note', 'board'] as const)('does not delete a %s if permission is revoked while confirmation is open', async (kind) => {
    realtimeMock.canStart = true;
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canDelete: true }]);
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Заметка для удаления' }]);
    const user = userEvent.setup();
    renderStickyNotes();
    await screen.findByDisplayValue('Заметка для удаления');
    await user.click(screen.getByTitle(kind === 'note' ? 'Удалить' : 'Удалить доску'));
    await screen.findByRole('heading', { name: kind === 'note' ? 'Удалить заметку?' : 'Удалить доску?' });
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canDelete: false, canDeleteNotes: false }]);
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardUpdated', boardId: 7 }));
    if (kind === 'note') await waitFor(() => expect(screen.getByTitle('Удалить')).toHaveProperty('disabled', true));
    else await waitFor(() => expect(screen.queryByTitle('Удалить доску')).toBeNull());
    const buttons = screen.getAllByRole('button', { name: 'Удалить' });
    await user.click(buttons[buttons.length - 1]);
    expect(apiMock.deleteStickyNote).not.toHaveBeenCalled();
    expect(apiMock.deleteStickyNoteBoard).not.toHaveBeenCalled();
  });

  it('does not restore a previous user note from an old deletion toast after switching users', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Заметка первого сотрудника' }]);
    const user = userEvent.setup();
    const rendered = renderStickyNotes();
    await screen.findByDisplayValue('Заметка первого сотрудника');
    await user.click(screen.getByTitle('Удалить'));
    await approveDeleteDialog(user, 'Удалить заметку?');
    await screen.findAllByText('Заметка удалена');
    const boardReadsBeforeSwitch = apiMock.getStickyNoteBoards.mock.calls.length;
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNoteBoards.mock.calls.length).toBeGreaterThan(boardReadsBeforeSwitch));
    await user.click(screen.getAllByRole('button', { name: /Восстановить/i })[0]);
    expect(apiMock.restoreStickyNote).not.toHaveBeenCalled();
  });

  it('does not show a stale restore note error after switching boards', async () => {
    const restoreResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска после ошибки восстановления' }]
        : [{ ...createdNote, text: 'Восстановить с ошибкой' }]
    ));
    apiMock.restoreStickyNote.mockImplementationOnce(() => restoreResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Восстановить с ошибкой');
    await user.click(screen.getByTitle('Удалить'));
    await approveDeleteDialog(user, 'Удалить заметку?');
    await screen.findAllByText('Заметка удалена');
    await user.click(screen.getAllByRole('button', { name: /Восстановить/i })[0]);
    await waitFor(() => expect(apiMock.restoreStickyNote).toHaveBeenCalledWith(11));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная доска после ошибки восстановления')).toBeTruthy();

    await act(async () => {
      restoreResponse.reject(new Error('restore failed'));
      await Promise.resolve();
    });

    expect(screen.queryByText('Не удалось восстановить заметку.')).toBeNull();
    expect(screen.getByDisplayValue('Личная доска после ошибки восстановления')).toBeTruthy();
  });

  it('clears the local undo panel when a deleted note is restored through realtime', async () => {
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Вернули в другой вкладке' }]);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Вернули в другой вкладке');
    await user.click(screen.getByTitle('Удалить'));
    await approveDeleteDialog(user, 'Удалить заметку?');

    await waitFor(() => expect(apiMock.deleteStickyNote).toHaveBeenCalledWith(11));
    expect(screen.getAllByText('Заметка удалена').length).toBeGreaterThan(1);

    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteRestored',
      boardId: 7,
      note: { ...createdNote, text: 'Вернули в другой вкладке' },
    });

    expect(await screen.findByDisplayValue('Вернули в другой вкладке')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('Заметка удалена').length).toBe(1));
  });

  it('does not show a stale delete undo after switching boards', async () => {
    const deleteResponse = createDeferred<void>();
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная заметка после удаления' }]
        : [{ ...createdNote, text: 'Удалить и уйти' }]
    ));
    apiMock.deleteStickyNote.mockImplementationOnce(() => deleteResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Удалить и уйти');
    await user.click(screen.getByTitle('Удалить'));
    await approveDeleteDialog(user, 'Удалить заметку?');
    await waitFor(() => expect(apiMock.deleteStickyNote).toHaveBeenCalledWith(11));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная заметка после удаления')).toBeTruthy();

    await act(async () => {
      deleteResponse.resolve();
      await deleteResponse.promise;
    });

    expect(screen.queryByText('Заметка удалена')).toBeNull();
    expect(screen.queryByRole('button', { name: /Восстановить/i })).toBeNull();
    expect(screen.getByDisplayValue('Личная заметка после удаления')).toBeTruthy();
  });

  it('disables note deletion when the board does not allow deleting notes', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canDeleteNotes: false }]);
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Нельзя удалить' }]);

    renderStickyNotes();

    await screen.findByDisplayValue('Нельзя удалить');

    expect(screen.getByTitle('Удалить')).toHaveProperty('disabled', true);
    expect(apiMock.deleteStickyNote).not.toHaveBeenCalled();
  });

  it('clears deleted board notes and switches to the next available board', async () => {
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([board, { ...personalBoard, canDelete: true }]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, boardId: 9, text: 'Личная заметка перед удалением' }]
        : []
    ));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Личная заметка перед удалением');
    await user.click(screen.getByTitle('Удалить доску'));
    await approveDeleteDialog(user, 'Удалить доску?');

    await waitFor(() => expect(apiMock.deleteStickyNoteBoard).toHaveBeenCalledWith(9));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
    expect(screen.queryByDisplayValue('Личная заметка перед удалением')).toBeNull();
    expect(await screen.findByText('Доска заметок удалена.')).toBeTruthy();
  });

  it('keeps the current board when a board deletion finishes after switching boards', async () => {
    const archiveBoard: StickyNoteBoard = {
      ...board,
      id: 13,
      title: 'Архив заметок',
      sortOrder: 2,
    };
    const deleteBoardResponse = createDeferred<void>();
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...personalBoard, canDelete: true }, board, archiveBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, boardId: 9, text: 'Доска удаляется' }]
        : boardId === 13
          ? [{ ...createdNote, id: 13, boardId: 13, text: 'Архив открыт' }]
          : [{ ...createdNote, id: 7, text: 'Рабочая открылась' }]
    ));
    apiMock.deleteStickyNoteBoard.mockImplementationOnce(() => deleteBoardResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Доска удаляется');
    await user.click(screen.getByTitle('Удалить доску'));
    await approveDeleteDialog(user, 'Удалить доску?');
    await waitFor(() => expect(apiMock.deleteStickyNoteBoard).toHaveBeenCalledWith(9));

    await user.click(screen.getByRole('button', { name: /Архив заметок/i }));
    expect(await screen.findByDisplayValue('Архив открыт')).toBeTruthy();

    await act(async () => {
      deleteBoardResponse.resolve();
      await deleteBoardResponse.promise;
    });

    expect(screen.getByDisplayValue('Архив открыт')).toBeTruthy();
    expect(screen.queryByDisplayValue('Рабочая открылась')).toBeNull();
    expect(screen.queryByText('Доска заметок удалена.')).toBeNull();
  });

  it('clears active board state when the current board is deleted through realtime', async () => {
    realtimeMock.canStart = true;
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards
      .mockResolvedValueOnce([board, personalBoard])
      .mockResolvedValue([board]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, boardId: 9, text: 'Удалили в другой вкладке' }]
        : []
    ));

    renderStickyNotes();

    await screen.findByDisplayValue('Удалили в другой вкладке');
    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardDeleted', boardId: 9 });

    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
    expect(screen.queryByDisplayValue('Удалили в другой вкладке')).toBeNull();
  });

  it('clears active board notes when board access is revoked through realtime', async () => {
    realtimeMock.canStart = true;
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards
      .mockResolvedValueOnce([board, personalBoard])
      .mockResolvedValue([board]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, boardId: 9, text: 'Доступ уже отозвали' }]
        : []
    ));

    renderStickyNotes();

    await screen.findByDisplayValue('Доступ уже отозвали');
    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardMembersChanged', boardId: 9 });

    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(7));
    await waitFor(() => expect(apiMock.getStickyNoteBoardMembers).toHaveBeenCalledWith(7));
    expect(apiMock.getStickyNoteBoardMembers.mock.calls.map(([boardId]) => boardId)).toEqual([9, 7]);
    expect(screen.queryByDisplayValue('Доступ уже отозвали')).toBeNull();
  });

  it('ignores stale board list refreshes when a newer refresh has already applied', async () => {
    realtimeMock.canStart = true;
    const staleBoards = createDeferred<StickyNoteBoard[]>();
    const freshBoards = createDeferred<StickyNoteBoard[]>();
    apiMock.getStickyNoteBoards
      .mockResolvedValueOnce([board, personalBoard])
      .mockImplementationOnce(() => staleBoards.promise)
      .mockImplementationOnce(() => freshBoards.promise);

    renderStickyNotes();

    await screen.findByRole('button', { name: /Рабочая доска/i });
    await waitFor(() => expect(realtimeMock.handlers.has('stickyNoteBoardChanged')).toBe(true));
    const handler = realtimeMock.handlers.get('stickyNoteBoardChanged');

    act(() => handler?.({ type: 'boardMembersChanged', boardId: 9 }));
    act(() => handler?.({ type: 'boardUpdated', boardId: 9 }));
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(3));

    await act(async () => {
      freshBoards.resolve([{ ...board, title: 'Актуальная доска' }, personalBoard]);
      await freshBoards.promise;
    });
    expect(await screen.findByRole('button', { name: /Актуальная доска/i })).toBeTruthy();

    await act(async () => {
      staleBoards.resolve([{ ...board, title: 'Устаревшая доска' }, personalBoard]);
      await staleBoards.promise;
    });

    expect(screen.getByRole('button', { name: /Актуальная доска/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Устаревшая доска/i })).toBeNull();
  });

  it('ignores stale board count refreshes when a newer refresh has already applied', async () => {
    const firstCreateResponse = createDeferred<StickyNoteItem>();
    const secondCreateResponse = createDeferred<StickyNoteItem>();
    const staleBoards = createDeferred<StickyNoteBoard[]>();
    const freshBoards = createDeferred<StickyNoteBoard[]>();
    apiMock.getStickyNoteBoards
      .mockResolvedValueOnce([board, personalBoard])
      .mockImplementationOnce(() => staleBoards.promise)
      .mockImplementationOnce(() => freshBoards.promise);
    apiMock.createStickyNote
      .mockImplementationOnce(() => firstCreateResponse.promise)
      .mockImplementationOnce(() => secondCreateResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByRole('button', { name: /Рабочая доска/i });
    const addNoteButton = screen.getByRole('button', { name: /Заметка/i });
    await user.click(addNoteButton);
    await user.click(addNoteButton);
    await waitFor(() => expect(apiMock.createStickyNote).toHaveBeenCalledTimes(2));

    await act(async () => {
      firstCreateResponse.resolve({ ...createdNote, id: 21, text: 'Первый стикер' });
      await firstCreateResponse.promise;
    });
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(2));

    await act(async () => {
      secondCreateResponse.resolve({ ...createdNote, id: 22, text: 'Второй стикер' });
      await secondCreateResponse.promise;
    });
    await waitFor(() => expect(apiMock.getStickyNoteBoards).toHaveBeenCalledTimes(3));

    await act(async () => {
      freshBoards.resolve([{ ...board, title: 'Актуальные счетчики', notesCount: 2 }, personalBoard]);
      await freshBoards.promise;
    });
    expect(await screen.findByRole('button', { name: /Актуальные счетчики/i })).toBeTruthy();

    await act(async () => {
      staleBoards.resolve([{ ...board, title: 'Устаревшие счетчики', notesCount: 1 }, personalBoard]);
      await staleBoards.promise;
    });

    expect(screen.getByRole('button', { name: /Актуальные счетчики/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Устаревшие счетчики/i })).toBeNull();
  });

  it('adds a board member when the user manages a personal board', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard]);
    apiMock.getStickyNoteBoardMembers.mockResolvedValue([
      {
        id: 0,
        boardId: 9,
        userId: 1,
        displayName: 'Пользователь',
        email: 'user@example.com',
        role: 'owner',
      },
    ]);
    apiMock.getStickyNoteMemberCandidates.mockResolvedValue([
      { userId: 3, displayName: 'Анна Юрист', email: 'anna@example.com' },
    ]);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByText('Участники');
    await user.selectOptions(screen.getByLabelText('Сотрудник для доступа к доске'), '3');
    await user.click(screen.getByTitle('Добавить участника'));

    await waitFor(() => expect(apiMock.upsertStickyNoteBoardMember).toHaveBeenCalledWith(9, 3, { role: 'viewer' }));
  });

  it('does not add a stale board member after switching boards', async () => {
    const archiveBoard: StickyNoteBoard = {
      ...personalBoard,
      id: 13,
      title: 'Личные напоминания',
      sortOrder: 2,
    };
    const ownerMember = {
      id: 0,
      boardId: 9,
      userId: 1,
      displayName: 'Пользователь',
      email: 'user@example.com',
      role: 'owner' as const,
    };
    const archiveOwnerMember = {
      ...ownerMember,
      boardId: 13,
    };
    const upsertResponse = createDeferred<StickyNoteBoardMember>();
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard, archiveBoard]);
    apiMock.getStickyNoteBoardMembers.mockImplementation(async (boardId) => (
      boardId === 13 ? [archiveOwnerMember] : [ownerMember]
    ));
    apiMock.getStickyNoteMemberCandidates.mockResolvedValue([
      { userId: 3, displayName: 'Анна Юрист', email: 'anna@example.com' },
    ]);
    apiMock.upsertStickyNoteBoardMember.mockImplementationOnce(() => upsertResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByText('Участники');
    await user.selectOptions(screen.getByLabelText('Сотрудник для доступа к доске'), '3');
    await user.click(screen.getByTitle('Добавить участника'));
    await waitFor(() => expect(apiMock.upsertStickyNoteBoardMember).toHaveBeenCalledWith(9, 3, { role: 'viewer' }));

    await user.click(screen.getByRole('button', { name: /Личные напоминания/i }));
    await waitFor(() => expect(apiMock.getStickyNoteBoardMembers).toHaveBeenCalledWith(13));
    expect(screen.queryAllByText('Анна Юрист').filter((element) => element.tagName !== 'OPTION')).toHaveLength(0);

    await act(async () => {
      upsertResponse.resolve({
        id: 5,
        boardId: 9,
        userId: 3,
        displayName: 'Анна Юрист',
        email: 'anna@example.com',
        role: 'viewer',
      });
      await upsertResponse.promise;
    });

    expect(screen.queryAllByText('Анна Юрист').filter((element) => element.tagName !== 'OPTION')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /Личные напоминания/i })).toBeTruthy();
  });

  it('does not remove a member from another board after switching boards', async () => {
    const archiveBoard: StickyNoteBoard = {
      ...personalBoard,
      id: 13,
      title: 'Личные напоминания',
      sortOrder: 2,
    };
    const ownerMember = {
      id: 0,
      boardId: 9,
      userId: 1,
      displayName: 'Пользователь',
      email: 'user@example.com',
      role: 'owner' as const,
    };
    const annaOnPersonal = {
      id: 5,
      boardId: 9,
      userId: 3,
      displayName: 'Анна Юрист',
      email: 'anna@example.com',
      role: 'viewer' as const,
    };
    const annaOnArchive = {
      ...annaOnPersonal,
      id: 6,
      boardId: 13,
    };
    const deleteMemberResponse = createDeferred<void>();
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard, archiveBoard]);
    apiMock.getStickyNoteBoardMembers.mockImplementation(async (boardId) => (
      boardId === 13
        ? [{ ...ownerMember, boardId: 13 }, annaOnArchive]
        : [ownerMember, annaOnPersonal]
    ));
    apiMock.deleteStickyNoteBoardMember.mockImplementationOnce(() => deleteMemberResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByText('Анна Юрист');
    await user.click(screen.getByTitle('Убрать участника'));
    await waitFor(() => expect(apiMock.deleteStickyNoteBoardMember).toHaveBeenCalledWith(9, 3));

    await user.click(screen.getByRole('button', { name: /Личные напоминания/i }));
    await waitFor(() => expect(apiMock.getStickyNoteBoardMembers).toHaveBeenCalledWith(13));
    expect(screen.queryAllByText('Анна Юрист').filter((element) => element.tagName !== 'OPTION')).toHaveLength(1);

    await act(async () => {
      deleteMemberResponse.resolve();
      await deleteMemberResponse.promise;
    });

    expect(screen.queryAllByText('Анна Юрист').filter((element) => element.tagName !== 'OPTION')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Личные напоминания/i })).toBeTruthy();
  });

  it('ignores stale member responses when a newer refresh has already applied', async () => {
    realtimeMock.canStart = true;
    const staleMembers = createDeferred<StickyNoteBoardMember[]>();
    const freshMembers = createDeferred<StickyNoteBoardMember[]>();
    const ownerMember = {
      id: 0,
      boardId: 9,
      userId: 1,
      displayName: 'Пользователь',
      email: 'user@example.com',
      role: 'owner' as const,
    };
    const annaMember = {
      id: 5,
      boardId: 9,
      userId: 3,
      displayName: 'Анна Юрист',
      email: 'anna@example.com',
      role: 'viewer' as const,
    };
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard]);
    apiMock.getStickyNoteBoardMembers
      .mockImplementationOnce(() => staleMembers.promise)
      .mockImplementationOnce(() => freshMembers.promise);

    renderStickyNotes();

    await screen.findByText('Участники');
    await waitFor(() => expect(realtimeMock.handlers.has('stickyNoteBoardChanged')).toBe(true));
    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardMembersChanged', boardId: 9 });
    await waitFor(() => expect(apiMock.getStickyNoteBoardMembers).toHaveBeenCalledTimes(2));

    await act(async () => {
      freshMembers.resolve([ownerMember, annaMember]);
      await freshMembers.promise;
    });
    expect(await screen.findByText('Анна Юрист')).toBeTruthy();

    await act(async () => {
      staleMembers.resolve([ownerMember]);
      await staleMembers.promise;
    });

    expect(screen.getByText('Анна Юрист')).toBeTruthy();
  });

  it('requires selecting a board member candidate before adding access', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard]);
    apiMock.getStickyNoteBoardMembers.mockResolvedValue([
      {
        id: 0,
        boardId: 9,
        userId: 1,
        displayName: 'Пользователь',
        email: 'user@example.com',
        role: 'owner',
      },
    ]);
    apiMock.getStickyNoteMemberCandidates.mockResolvedValue([
      { userId: 3, displayName: 'Анна Юрист', email: 'anna@example.com' },
    ]);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByText('Анна Юрист', { selector: 'option' });
    await user.click(screen.getByTitle('Добавить участника'));

    expect(apiMock.upsertStickyNoteBoardMember).not.toHaveBeenCalled();
    expect(await screen.findByText('Выберите сотрудника.')).toBeTruthy();
  });

  it('clears the selected member candidate when the user becomes a board member', async () => {
    realtimeMock.canStart = true;
    const ownerMember = {
      id: 0,
      boardId: 9,
      userId: 1,
      displayName: 'Пользователь',
      email: 'user@example.com',
      role: 'owner' as const,
    };
    const annaMember = {
      id: 5,
      boardId: 9,
      userId: 3,
      displayName: 'Анна Юрист',
      email: 'anna@example.com',
      role: 'viewer' as const,
    };
    apiMock.getStickyNoteBoards.mockResolvedValue([personalBoard]);
    apiMock.getStickyNoteBoardMembers
      .mockResolvedValueOnce([ownerMember])
      .mockResolvedValue([ownerMember, annaMember]);
    apiMock.getStickyNoteMemberCandidates.mockResolvedValue([
      { userId: 3, displayName: 'Анна Юрист', email: 'anna@example.com' },
    ]);

    const user = userEvent.setup();
    renderStickyNotes();

    const memberSelect = await screen.findByLabelText('Сотрудник для доступа к доске') as HTMLSelectElement;
    await screen.findByText('Анна Юрист', { selector: 'option' });
    await user.selectOptions(memberSelect, '3');
    expect(memberSelect.value).toBe('3');

    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardMembersChanged', boardId: 9 });

    await waitFor(() => expect(apiMock.getStickyNoteBoardMembers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(memberSelect.value).toBe(''));
    expect(screen.queryByText('Анна Юрист', { selector: 'option' })).toBeNull();
  });

  it('ignores stale member candidate responses after switching boards', async () => {
    const staleCandidates = createDeferred<StickyNoteBoardMemberCandidate[]>();
    const freshCandidates = createDeferred<StickyNoteBoardMemberCandidate[]>();
    window.localStorage.setItem('payplanner.stickyNotes.activeBoardId', '9');
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNoteMemberCandidates
      .mockImplementationOnce(() => staleCandidates.promise)
      .mockImplementationOnce(() => freshCandidates.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByText('Участники');
    await waitFor(() => expect(apiMock.getStickyNoteMemberCandidates).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: /Рабочая доска/i }));
    await waitFor(() => expect(screen.queryByText('Участники')).toBeNull());

    await act(async () => {
      staleCandidates.resolve([{ userId: 3, displayName: 'Анна Юрист', email: 'anna@example.com' }]);
      await staleCandidates.promise;
    });

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await screen.findByText('Участники');
    await waitFor(() => expect(apiMock.getStickyNoteMemberCandidates).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Анна Юрист', { selector: 'option' })).toBeNull();

    await act(async () => {
      freshCandidates.resolve([{ userId: 4, displayName: 'Олег Бухгалтер', email: 'oleg@example.com' }]);
      await freshCandidates.promise;
    });

    expect(await screen.findByText('Олег Бухгалтер', { selector: 'option' })).toBeTruthy();
    expect(screen.queryByText('Анна Юрист', { selector: 'option' })).toBeNull();
  });

  it('autosaves note text after typing pauses', async () => {
    const user = userEvent.setup();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Черновик' }]);
    apiMock.updateStickyNote.mockResolvedValue({ ...createdNote, text: 'Черновик обновлен', version: 2 });

    renderStickyNotes();

    await screen.findByDisplayValue('Черновик');
    await user.type(screen.getByDisplayValue('Черновик'), ' обновлен');

    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({
      text: 'Черновик обновлен',
      version: 1,
    })), { timeout: 2500 });
  }, 4000);

  it('keeps multiline typing when an older save response arrives', async () => {
    const firstSave = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Первая строка', version: 1 }]);
    apiMock.updateStickyNote
      .mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(async (_id, payload) => ({
        ...createdNote,
        ...payload,
        text: payload.text,
        version: 3,
      }));

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Первая строка');
    fireEvent.change(textarea, { target: { value: 'Первая строка\nВторая строка' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    fireEvent.change(textarea, { target: { value: 'Первая строка\nВторая строка\nТретья строка' } });
    fireEvent.blur(textarea);

    await act(async () => {
      firstSave.resolve({ ...createdNote, text: 'Первая строка\nВторая строка', version: 2 });
      await firstSave.promise;
    });

    expect((textarea as HTMLTextAreaElement).value).toBe('Первая строка\nВторая строка\nТретья строка');
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11, expect.objectContaining({
      text: 'Первая строка\nВторая строка\nТретья строка',
      version: 2,
    })));
  });

  it('realtime draft guard preserves a failed network save until the user chooses a version', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Несохранённый локальный текст' } });
    fireEvent.blur(textarea);
    await screen.findByText('Не удалось сохранить заметку. Текст остался в открытой заметке. Повторите сохранение.');

    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Новая версия сотрудника', version: 2 },
    }));

    expect(textarea.value).toBe('Несохранённый локальный текст');
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByText('Новая версия сотрудника')).toBeTruthy();
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
  });

  it('realtime draft guard preserves edits in an open conflict and refreshes its server alternative', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new StickyNoteConflictError({
      ...createdNote, text: 'Первая конфликтующая версия', version: 2,
    }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Мой первый вариант' } });
    fireEvent.blur(textarea);
    await screen.findByText('Заметка изменена другим пользователем');
    fireEvent.change(textarea, { target: { value: 'Мой доработанный вариант' } });

    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Более новая версия сотрудника', version: 3 },
    }));

    expect(textarea.value).toBe('Мой доработанный вариант');
    expect(screen.getByText('Более новая версия сотрудника')).toBeTruthy();
    expect(screen.queryByText('Первая конфликтующая версия')).toBeNull();
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Обновить с сервера/i }));
    expect(textarea.value).toBe('Более новая версия сотрудника');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Следующее чистое обновление', version: 4 },
    }));
    expect(textarea.value).toBe('Следующее чистое обновление');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('realtime draft guard allows clean updates after a successful explicit retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'))
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 2 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Текст для повтора' } });
    fireEvent.blur(textarea);
    await screen.findByText('Не удалось сохранить заметку. Текст остался в открытой заметке. Повторите сохранение.');
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(2));

    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Обновление после успешного повтора', version: 3 },
    }));
    expect(textarea.value).toBe('Обновление после успешного повтора');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('realtime draft guard accepts clean updates after saving only the note layout', async () => {
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Сохранить расположение' }]);
    apiMock.updateStickyNoteLayout.mockReset().mockImplementationOnce(async (_id, payload) => ({
      ...createdNote, ...payload, text: 'Сохранить расположение', version: 2,
    }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Сохранить расположение') as HTMLTextAreaElement;
    const noteElement = textarea.parentElement!;
    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Обновление после сохранения расположения', version: 3 },
    }));
    expect(textarea.value).toBe('Обновление после сохранения расположения');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it.each(['success', 'stale-conflict'] as const)('keeps a newer remote conflict when a pending text save ends with %s', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Мой текст' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    fireEvent.change(textarea, { target: { value: 'Мой текст с дополнением' } });
    fireEvent.blur(textarea);
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Новая версия другого сотрудника', version: 3 },
    }));
    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    await act(async () => outcome === 'success'
      ? response.resolve({ ...createdNote, text: 'Мой текст', version: 2 })
      : response.reject(new StickyNoteConflictError({ ...createdNote, text: 'Старая версия сервера', version: 2 })));
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByText('Новая версия другого сотрудника')).toBeTruthy();
    expect(textarea.value).toBe('Мой текст с дополнением');
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'conflict', 'network'] as const)('keeps the accepted server version when an older text save ends with %s', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Локальный текст' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Принятая версия', version: 3 },
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить с сервера' }));
    expect(textarea.value).toBe('Принятая версия');
    await act(async () => outcome === 'success'
      ? response.resolve({ ...createdNote, text: 'Локальный текст', version: 2 })
      : response.reject(outcome === 'conflict'
        ? new StickyNoteConflictError({ ...createdNote, text: 'Старая версия', version: 2 })
        : new Error('Сеть недоступна')));
    expect(textarea.value).toBe('Принятая версия');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it.each(['success', 'conflict', 'network'] as const)('saves the chosen local version after an older text request ends with %s', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise)
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 4 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Мой выбранный текст' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Версия другого сотрудника', x: 300, version: 3 },
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Перезаписать' }));
    await act(async () => outcome === 'success'
      ? response.resolve({ ...createdNote, text: 'Мой выбранный текст', version: 2 })
      : response.reject(outcome === 'conflict'
        ? new StickyNoteConflictError({ ...createdNote, text: 'Старая версия', version: 2 })
        : new Error('Старый запрос не прошёл')));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11,
      expect.objectContaining({ text: 'Мой выбранный текст', version: 3, x: 300 })));
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('requires a new conflict decision if another version arrives before the chosen overwrite starts', async () => {
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия');
    fireEvent.change(textarea, { target: { value: 'Мой текст' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Первая чужая версия', version: 3 },
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Перезаписать' }));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Ещё более новая версия', version: 4 },
    }));
    await act(async () => response.resolve({ ...createdNote, text: 'Мой текст', version: 2 }));
    expect(screen.getByText('Ещё более новая версия')).toBeTruthy();
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
  });

  it('saves new edits after accepting the server version even if the old request fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise)
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 4 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Старый черновик' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Принятая версия', version: 3 },
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить с сервера' }));
    fireEvent.change(textarea, { target: { value: 'Новая правка после выбора' } });
    fireEvent.blur(textarea);
    await act(async () => response.reject(new Error('Старый запрос не прошёл')));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11,
      expect.objectContaining({ text: 'Новая правка после выбора', version: 3 })));
  });

  it.each(['success', 'conflict'] as const)('keeps the accepted server version when an older layout save ends with %s', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNoteLayout.mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия') as HTMLTextAreaElement;
    fireEvent.pointerDown(textarea.parentElement!, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Принятая версия', version: 3 },
    }));
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить с сервера' }));
    await act(async () => outcome === 'success'
      ? response.resolve({ ...createdNote, text: 'Исходная версия', version: 2 })
      : response.reject(new StickyNoteConflictError({ ...createdNote, text: 'Старая версия', version: 2 })));
    expect(textarea.value).toBe('Принятая версия');
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it.each(['text-success', 'text-conflict', 'layout-success', 'layout-conflict'] as const)('ignores an old %s response after leaving and returning to a board', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = createDeferred<StickyNoteItem>();
    let boardLoads = 0;
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => boardId === 9 ? [] : [{
      ...createdNote, text: ++boardLoads === 1 ? 'До ухода' : 'Актуально после возврата', version: boardLoads === 1 ? 1 : 4,
    }]);
    const layout = outcome.startsWith('layout');
    if (layout) apiMock.updateStickyNoteLayout.mockImplementationOnce(() => response.promise);
    else apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('До ухода') as HTMLTextAreaElement;
    if (layout) {
      fireEvent.pointerDown(textarea.parentElement!, { pointerId: 1, clientX: 120, clientY: 120 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    } else {
      fireEvent.change(textarea, { target: { value: 'Старый черновик' } });
      fireEvent.blur(textarea);
    }
    await waitFor(() => expect(layout ? apiMock.updateStickyNoteLayout : apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    fireEvent.click(screen.getByRole('button', { name: /Рабочая доска/i }));
    await screen.findByDisplayValue('Актуально после возврата');
    await act(async () => outcome.endsWith('success')
      ? response.resolve({ ...createdNote, text: 'Устаревший ответ', version: 2 })
      : response.reject(new StickyNoteConflictError({ ...createdNote, text: 'Устаревший конфликт', version: 2 })));
    expect(screen.getByDisplayValue('Актуально после возврата')).toBeTruthy();
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('does not release a new board session save when an old session request finishes', async () => {
    const oldResponse = createDeferred<StickyNoteItem>();
    const newResponse = createDeferred<StickyNoteItem>();
    let boardLoads = 0;
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => boardId === 9 ? [] : [{
      ...createdNote, text: ++boardLoads === 1 ? 'До ухода' : 'После возврата', version: boardLoads === 1 ? 1 : 4,
    }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => oldResponse.promise)
      .mockImplementationOnce(() => newResponse.promise)
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 6 }));
    renderStickyNotes();
    const oldTextarea = await screen.findByDisplayValue('До ухода');
    fireEvent.change(oldTextarea, { target: { value: 'Старый текст' } });
    fireEvent.blur(oldTextarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    fireEvent.click(screen.getByRole('button', { name: /Рабочая доска/i }));
    const current = await screen.findByDisplayValue('После возврата');
    fireEvent.change(current, { target: { value: 'Первый новый текст' } });
    fireEvent.blur(current);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(2));
    await act(async () => oldResponse.resolve({ ...createdNote, text: 'Старый текст', version: 2 }));
    fireEvent.change(current, { target: { value: 'Второй новый текст' } });
    fireEvent.blur(current);
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(2);
    await act(async () => newResponse.resolve({ ...createdNote, text: 'Первый новый текст', version: 5 }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(3, 11,
      expect.objectContaining({ text: 'Второй новый текст', version: 5 })));
  });

  it.each(['before autosave', 'during IME composition', 'after failed autosave'] as const)(
    'UX-02 keeps an existing draft and caret when resize completes %s', async (mode) => {
      const original = { ...createdNote, text: 'Исходная строка' };
      const composing = mode === 'during IME composition';
      const failed = mode === 'after failed autosave';
      const draft = composing ? 'Исходная строка\nに' : 'Исходная строка\nНовый текст';
      const layout = createDeferred<StickyNoteItem>();
      apiMock.getStickyNotes.mockResolvedValue([original]);
      apiMock.updateStickyNoteLayout.mockReset().mockImplementationOnce(() => layout.promise);
      apiMock.updateStickyNote.mockReset();
      if (failed) {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        apiMock.updateStickyNote.mockRejectedValueOnce(new Error('Сеть недоступна'));
      }
      apiMock.updateStickyNote.mockImplementationOnce(async (_id, payload) => ({ ...original, ...payload, version: 3 }));
      renderStickyNotes();
      const textarea = await screen.findByDisplayValue(original.text) as HTMLTextAreaElement;
      vi.useFakeTimers();
      textarea.focus();
      if (composing) fireEvent.compositionStart(textarea);
      fireEvent.change(textarea, { target: { value: draft } });
      textarea.setSelectionRange(4, 4);
      if (failed) {
        await act(() => vi.advanceTimersByTimeAsync(1300));
        expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ text: draft, version: 1 }));
      }

      const handle = screen.getByRole('button', { name: 'Изменить размер' });
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 120, clientY: 120 });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
      const size = { width: 280, height: 230 };
      expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1);
      expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledWith(11, expect.objectContaining({ ...size, version: 1 }));
      expect(apiMock.updateStickyNoteLayout.mock.calls[0][1]).not.toHaveProperty('text');
      await act(async () => layout.resolve({ ...original, ...size, version: 2 }));
      expect(textarea.value).toBe(draft);
      expect(document.activeElement).toBe(textarea);
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([4, 4]);
      expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(failed ? 1 : 0);

      if (composing || failed) {
        await act(() => vi.advanceTimersByTimeAsync(1300));
        expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(failed ? 1 : 0);
      }
      const finalText = composing ? 'Исходная строка\n日本' : draft;
      if (composing) {
        fireEvent.change(textarea, { target: { value: finalText } });
        fireEvent.compositionEnd(textarea, { data: '日本' });
      }
      if (failed) fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
      await act(() => vi.advanceTimersByTimeAsync(1300));
      expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(failed ? 2 : 1);
      expect(apiMock.updateStickyNote).toHaveBeenLastCalledWith(11, expect.objectContaining({
        ...size, text: finalText, version: 2,
      }));
      expect(textarea.value).toBe(finalText);
    },
  );

  it('UX-02 resizes a focused note by keyboard and saves once after repeated arrows', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Границы стикера', width: 140, height: 640 }]);
    apiMock.updateStickyNoteLayout.mockReset().mockImplementation(async (_id, payload) => ({
      ...createdNote, text: 'Границы стикера', ...payload, version: (payload.version ?? 0) + 1,
    }));
    renderStickyNotes();
    const handle = await screen.findByRole('button', { name: 'Изменить размер' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    fireEvent.keyUp(handle, { key: 'ArrowLeft' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    fireEvent.keyUp(handle, { key: 'ArrowDown' });
    expect(apiMock.updateStickyNoteLayout).not.toHaveBeenCalled();
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    fireEvent.keyDown(handle, { key: 'ArrowRight', repeat: true });
    expect(apiMock.updateStickyNoteLayout).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyUp(handle, { key: 'ArrowRight' }); });
    expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledExactlyOnceWith(11, expect.objectContaining({
      width: 160, height: 640, version: 1,
    }));
    expect(document.activeElement).toBe(handle);
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    await act(async () => { handle.blur(); });
    expect(apiMock.updateStickyNoteLayout).toHaveBeenLastCalledWith(11, expect.objectContaining({
      width: 160, height: 630, version: 2,
    }));
    expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(2);
    expect(apiMock.updateStickyNote).not.toHaveBeenCalled();
  });

  it('UX-02 leaves a remote update for review when it arrives between resize keydown and keyup', async () => {
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'До изменения размера' }]);
    apiMock.updateStickyNoteLayout.mockReset();
    renderStickyNotes();
    const handle = await screen.findByRole('button', { name: 'Изменить размер' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Изменено коллегой', width: 320, version: 2 },
    }));
    fireEvent.keyUp(handle, { key: 'ArrowRight' });
    expect(screen.getByDisplayValue('До изменения размера')).toBeTruthy();
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить с сервера' }));
    expect(screen.getByDisplayValue('Изменено коллегой')).toBeTruthy();
    expect(apiMock.updateStickyNoteLayout).not.toHaveBeenCalled();
  });

  it('keeps later typed text when a pending layout save returns', async () => {
    const layoutResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'До перемещения' }]);
    apiMock.updateStickyNoteLayout.mockImplementationOnce(() => layoutResponse.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('До перемещения') as HTMLTextAreaElement;
    const noteElement = textarea.parentElement!;
    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1));
    fireEvent.change(textarea, { target: { value: 'Новый несохранённый текст' } });
    await act(async () => layoutResponse.resolve({ ...createdNote, text: 'До перемещения', x: 116, y: 106, version: 2 }));
    expect(textarea.value).toBe('Новый несохранённый текст');
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ text: 'Новый несохранённый текст', version: 2 })));
  });

  it.each(['success', 'stale-conflict'] as const)('keeps a remote change as a conflict when a pending layout save ends with %s', async (outcome) => {
    realtimeMock.canStart = true;
    const layoutResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Локальная заметка' }]);
    apiMock.updateStickyNoteLayout.mockImplementationOnce(() => layoutResponse.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Локальная заметка') as HTMLTextAreaElement;
    const noteElement = textarea.parentElement!;
    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Текст другого сотрудника', version: 3 },
    }));
    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(textarea.value).toBe('Локальная заметка');
    await act(async () => outcome === 'success'
      ? layoutResponse.resolve({ ...createdNote, text: 'Локальная заметка', x: 116, y: 106, version: 2 })
      : layoutResponse.reject(new StickyNoteConflictError({ ...createdNote, text: 'Старая серверная версия', version: 2 })));
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByText('Текст другого сотрудника')).toBeTruthy();
  });

  it.each(['network', 'conflict'] as const)('keeps later typed text when a pending layout save fails with %s', async (failure) => {
    const layoutResponse = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'До перемещения' }]);
    apiMock.updateStickyNoteLayout.mockImplementationOnce(() => layoutResponse.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('До перемещения') as HTMLTextAreaElement;
    const noteElement = textarea.parentElement!;
    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });
    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledTimes(1));
    fireEvent.change(textarea, { target: { value: 'Текст после перемещения' } });
    await act(async () => layoutResponse.reject(failure === 'conflict'
      ? new StickyNoteConflictError({ ...createdNote, text: 'Другая версия', version: 2 })
      : new Error('Сеть недоступна')));
    expect(textarea.value).toBe('Текст после перемещения');
    if (failure === 'conflict') expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    else expect(await screen.findByText(/Изменения остались на экране/)).toBeTruthy();
  });

  it('realtime draft guard clears a deleted draft before the same note is restored', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст');
    fireEvent.change(textarea, { target: { value: 'Удаляемый черновик' } });
    fireEvent.blur(textarea);
    await screen.findByText('Не удалось сохранить заметку. Текст остался в открытой заметке. Повторите сохранение.');
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'noteDeleted', boardId: 7, noteId: 11 }));
    expect(screen.queryByDisplayValue('Удаляемый черновик')).toBeNull();
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteRestored', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Восстановленная заметка', version: 2 },
    }));
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Чистая восстановленная заметка', version: 3 },
    }));
    expect(screen.getByDisplayValue('Чистая восстановленная заметка')).toBeTruthy();
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('realtime draft guard clears old board drafts before returning to its freshly loaded notes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => boardId === 7
      ? [{ ...createdNote, text: 'Текст общей доски' }] : []);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Текст общей доски');
    fireEvent.change(textarea, { target: { value: 'Черновик перед сменой доски' } });
    fireEvent.blur(textarea);
    await screen.findByText('Не удалось сохранить заметку. Текст остался в открытой заметке. Повторите сохранение.');
    fireEvent.click(screen.getByRole('button', { name: /Мои заметки/i }));
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledWith(9));
    fireEvent.click(screen.getByRole('button', { name: /Рабочая доска/i }));
    await screen.findByDisplayValue('Текст общей доски');
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 2,
      note: { ...createdNote, text: 'Чистое обновление после возврата', version: 2 },
    }));
    expect(screen.getByDisplayValue('Чистое обновление после возврата')).toBeTruthy();
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('clears the previous user draft and reloads boards when the user changes without unmounting', async () => {
    const oldResponse = createDeferred<StickyNoteItem>();
    const newNotes = createDeferred<StickyNoteItem[]>();
    apiMock.getStickyNotes.mockImplementation(async () => authMock.userId === 1
      ? [{ ...createdNote, text: 'Заметка первого сотрудника' }] : newNotes.promise);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => oldResponse.promise);
    const rendered = renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Заметка первого сотрудника');
    fireEvent.change(textarea, { target: { value: 'Личный черновик первого' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    const search = screen.getByPlaceholderText('Поиск') as HTMLInputElement;
    fireEvent.change(search, { target: { value: 'Личный черновик' } });
    const filter = document.querySelector('select[aria-label="Фильтр заметок"]') as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: 'mine' } });
    authMock.userId = 2;
    rendered.rerender(<DialogProvider><ToastProvider><StickyNotes /></ToastProvider></DialogProvider>);
    await waitFor(() => expect(apiMock.getStickyNotes).toHaveBeenCalledTimes(2));
    expect(search.value).toBe('');
    expect(filter.value).toBe('all');
    expect(screen.queryByDisplayValue('Личный черновик первого')).toBeNull();
    await act(async () => oldResponse.resolve({ ...createdNote, text: 'Старый ответ', version: 2 }));
    expect(screen.queryByDisplayValue('Старый ответ')).toBeNull();
    await act(async () => newNotes.resolve([{ ...createdNote, text: 'Доступ второго сотрудника', version: 3 }]));
    expect(await screen.findByDisplayValue('Доступ второго сотрудника')).toBeTruthy();
  });

  it('realtime draft guard isolates failed drafts from a newly mounted user session', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходный текст' }]);
    apiMock.updateStickyNote.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'));
    const firstSession = renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходный текст');
    fireEvent.change(textarea, { target: { value: 'Черновик первого пользователя' } });
    fireEvent.blur(textarea);
    await screen.findByText('Не удалось сохранить заметку. Текст остался в открытой заметке. Повторите сохранение.');
    firstSession.unmount();
    authMock.userId = 2;
    renderStickyNotes();
    await screen.findByDisplayValue('Исходный текст');
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, actorUserId: 1,
      note: { ...createdNote, text: 'Обновление второго сеанса', version: 2 },
    }));
    expect(screen.getByDisplayValue('Обновление второго сеанса')).toBeTruthy();
    expect(screen.queryByDisplayValue('Черновик первого пользователя')).toBeNull();
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('preserves the latest draft and caret after a failed save and allows an explicit retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failedSave = createDeferred<StickyNoteItem>();
    const latestText = 'Первая строка\nНовый текст после отправки';
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Первая строка' }]);
    apiMock.updateStickyNote.mockReset()
      .mockImplementationOnce(() => failedSave.promise)
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 2 }));

    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Первая строка') as HTMLTextAreaElement;
    fireEvent.blur(textarea);
    fireEvent.change(textarea, { target: { value: latestText } });
    textarea.focus();
    textarea.setSelectionRange(4, 4);

    await act(async () => {
      failedSave.reject(new Error('Connection interrupted'));
      await Promise.resolve();
    });

    expect(textarea.value).toBe(latestText);
    expect(textarea.selectionStart).toBe(4);
    expect(apiMock.getStickyNotes).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11,
      expect.objectContaining({ text: latestText, version: 1 })));
  });

  it.each([false, true])('keeps edits made during an older conflicting save and waits for a conflict decision (queued retry: %s)', async (queueRetry) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const firstSave = createDeferred<StickyNoteItem>();
    const serverNote = { ...createdNote, text: 'Изменение другого сотрудника', version: 2 };
    const latestText = 'Первый вариант\nДополнение во время сохранения';
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Первый вариант' }]);
    apiMock.updateStickyNote.mockReset().mockImplementation(() => firstSave.promise);

    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Первый вариант') as HTMLTextAreaElement;
    fireEvent.blur(textarea);
    fireEvent.change(textarea, { target: { value: latestText } });
    if (queueRetry) fireEvent.blur(textarea);

    await act(async () => {
      firstSave.reject(new StickyNoteConflictError(serverNote));
      await Promise.resolve();
    });

    expect(textarea.value).toBe(latestText);
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByText('Изменение другого сотрудника')).toBeTruthy();
    expect(screen.getAllByText(/Дополнение во время сохранения/).length).toBeGreaterThan(1);
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
  });

  it('does not save incomplete IME text or treat its Enter as an explicit save', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Черновик' }]);
    apiMock.updateStickyNote.mockReset().mockImplementation(async (_id, payload) => ({ ...createdNote, ...payload, version: 2 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Черновик');
    vi.useFakeTimers();
    fireEvent.change(textarea, { target: { value: 'Черновик до композиции' } });
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: 'Черновик に' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true });
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(apiMock.updateStickyNote).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: 'Черновик 日本' } });
    fireEvent.compositionEnd(textarea, { data: '日本' });
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
    expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ text: 'Черновик 日本', version: 1 }));
  });

  it('preserves composing text when a realtime update arrives and waits for an explicit conflict choice', async () => {
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Черновик' }]);
    apiMock.updateStickyNote.mockReset();
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Черновик') as HTMLTextAreaElement;
    vi.useFakeTimers();
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: 'Черновик に' } });
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({
      type: 'noteUpdated', boardId: 7, note: { ...createdNote, text: 'Другая вкладка', version: 2 },
    }));

    expect(textarea.value).toBe('Черновик に');
    fireEvent.change(textarea, { target: { value: 'Черновик 日本' } });
    fireEvent.compositionEnd(textarea, { data: '日本' });
    await act(() => vi.advanceTimersByTimeAsync(1300));

    expect(textarea.value).toBe('Черновик 日本');
    expect(screen.getByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getAllByText('Черновик 日本')).toHaveLength(2);
    expect(apiMock.updateStickyNote).not.toHaveBeenCalled();
  });

  it('uses edits made while the conflict panel is open only after explicit overwrite', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const serverNote = { ...createdNote, text: 'Сохранено другим сотрудником', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Мой текст' }]);
    apiMock.updateStickyNote.mockReset()
      .mockRejectedValueOnce(new StickyNoteConflictError(serverNote))
      .mockImplementationOnce(async (_id, payload) => ({ ...serverNote, ...payload, version: 3 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Мой текст');
    fireEvent.blur(textarea);
    await screen.findByText('Заметка изменена другим пользователем');
    fireEvent.change(textarea, { target: { value: 'Мой уточнённый текст\nНовая строка' } });
    fireEvent.blur(textarea);
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /^Перезаписать$/i }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11,
      expect.objectContaining({ text: 'Мой уточнённый текст\nНовая строка', version: 2 })));
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('keeps composing text and the caret after an older successful save and then uses its new version', async () => {
    const firstSave = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Черновик' }]);
    apiMock.updateStickyNote.mockReset()
      .mockImplementationOnce(() => firstSave.promise)
      .mockImplementationOnce(async (_id, payload) => ({ ...createdNote, ...payload, version: 3 }));
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Черновик') as HTMLTextAreaElement;
    fireEvent.blur(textarea);
    vi.useFakeTimers();
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: 'Черновик に' } });
    textarea.focus();
    textarea.setSelectionRange(3, 3);
    await act(async () => {
      firstSave.resolve({ ...createdNote, text: 'Черновик', version: 2 });
      await firstSave.promise;
    });
    expect(textarea.value).toBe('Черновик に');
    expect(textarea.selectionStart).toBe(3);

    fireEvent.change(textarea, { target: { value: 'Черновик 日本' } });
    fireEvent.compositionEnd(textarea, { data: '日本' });
    await act(() => vi.advanceTimersByTimeAsync(1300));
    expect(apiMock.updateStickyNote).toHaveBeenNthCalledWith(2, 11,
      expect.objectContaining({ text: 'Черновик 日本', version: 2 }));
  });

  it('changes note formatting, opacity, checklist, color and preset dimensions', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{
      ...createdNote,
      text: 'Оформление',
      fontSize: 14,
      isBold: false,
      isItalic: false,
      isUnderline: false,
      opacity: 100,
    }]);
    apiMock.updateStickyNote.mockImplementation(async (_id, payload) => ({
      ...createdNote,
      ...payload,
      text: payload.text,
      version: 2,
    }));

    const user = userEvent.setup();
    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Оформление');
    await user.click(screen.getByRole('button', { name: 'Открыть оформление текста' }));
    await user.click(screen.getByRole('button', { name: 'Включить жирный текст' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ isBold: true })));
    expect(textarea.className).toContain('font-bold');

    await user.click(screen.getByRole('button', { name: 'Включить курсив' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ isItalic: true })));
    expect(textarea.className).toContain('italic');

    await user.click(screen.getByRole('button', { name: 'Подчеркнуть текст' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ isUnderline: true })));
    expect(textarea.className).toContain('underline');

    await user.selectOptions(screen.getByLabelText('Размер текста заметки'), '24');
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ fontSize: 24 })));

    await user.click(screen.getByRole('button', { name: 'Прозрачность 85%' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ opacity: 85 })));

    (textarea as HTMLTextAreaElement).setSelectionRange(0, textarea.textContent?.length ?? 0);
    await user.click(screen.getByRole('button', { name: 'Переключить чек-лист выбранных строк' }));
    await waitFor(() => expect((textarea as HTMLTextAreaElement).value).toBe('☐ Оформление'));

    await user.click(screen.getByRole('button', { name: 'Изменить размер стикера. Сейчас: Компактный' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ width: 300, height: 240 })));

    await user.click(screen.getByRole('button', { name: /Выбрать цвет заметки:/ }));
    await user.click(screen.getByRole('button', { name: 'Цвет заметки: Индиго' }));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({ color: 'indigo' })));
  });

  it('keeps the formatting control compact and does not create a note on a resize double click', async () => {
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Не создавать дубль' }]);

    renderStickyNotes();

    await screen.findByDisplayValue('Не создавать дубль');
    const formatButton = screen.getByRole('button', { name: 'Открыть оформление текста' });
    expect(formatButton.className).toContain('h-6');
    expect(formatButton.className).toContain('w-6');
    expect(formatButton.className).not.toContain('min-w-8');

    const resizeButton = screen.getByRole('button', { name: 'Изменить размер стикера. Сейчас: Компактный' });
    const resizeIcon = resizeButton.querySelector('svg');
    expect(resizeIcon).toBeTruthy();
    fireEvent.doubleClick(resizeIcon!);

    expect(apiMock.createStickyNote).not.toHaveBeenCalled();
  });

  it('cancels pending autosave when switching boards', async () => {
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 7
        ? [{ ...createdNote, text: 'Черновик перед уходом' }]
        : [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска открыта' }]
    ));

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Черновик перед уходом');
    fireEvent.change(textarea, { target: { value: 'Черновик перед уходом обновлен' } });
    fireEvent.click(screen.getByRole('button', { name: /Мои заметки/i }));

    expect(await screen.findByDisplayValue('Личная доска открыта')).toBeTruthy();
    await new Promise((resolve) => window.setTimeout(resolve, 1300));

    expect(apiMock.updateStickyNote).not.toHaveBeenCalled();
  }, 4000);

  it('saves the current textarea value on blur', async () => {
    const user = userEvent.setup();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Старый текст' }]);
    apiMock.updateStickyNote.mockResolvedValue({ ...createdNote, text: 'Новый текст', version: 2 });

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Старый текст');
    await user.clear(textarea);
    await user.type(textarea, 'Новый текст');
    await user.tab();

    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({
      text: 'Новый текст',
      version: 1,
    })));
  });

  it('saves the current textarea value with Ctrl+Enter', async () => {
    const user = userEvent.setup();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Быстрая заметка' }]);
    apiMock.updateStickyNote.mockResolvedValue({ ...createdNote, text: 'Быстрая заметка готова', version: 2 });

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Быстрая заметка');
    await user.type(textarea, ' готова');
    await user.keyboard('{Control>}{Enter}{/Control}');

    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({
      text: 'Быстрая заметка готова',
      version: 1,
    })));
  });

  it('shows a conflict panel without losing the local text', async () => {
    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Моя версия', version: 1 }]);
    apiMock.updateStickyNote.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));

    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByText('Версия сервера')).toBeTruthy();
    expect(screen.getAllByText('Моя версия').length).toBeGreaterThan(1);
  });

  it('does not show a stale note conflict after switching boards', async () => {
    const saveResponse = createDeferred<StickyNoteItem>();
    const serverNote = { ...createdNote, text: 'Версия старой доски', version: 2 };
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная заметка после сохранения' }]
        : [{ ...createdNote, text: 'Моя версия', version: 1 }]
    ));
    apiMock.updateStickyNote.mockImplementationOnce(() => saveResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledWith(11, expect.objectContaining({
      text: 'Моя версия',
      version: 1,
    })));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная заметка после сохранения')).toBeTruthy();

    await act(async () => {
      saveResponse.reject(new StickyNoteConflictError(serverNote));
      await Promise.resolve();
    });

    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
    expect(screen.queryByText('Версия старой доски')).toBeNull();
    expect(screen.getByDisplayValue('Личная заметка после сохранения')).toBeTruthy();
  });

  it('applies the server version from the conflict panel', async () => {
    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Моя версия', version: 1 }]);
    apiMock.updateStickyNote.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));
    await user.click(await screen.findByRole('button', { name: /Обновить с сервера/i }));

    expect(screen.getByDisplayValue('Версия сервера')).toBeTruthy();
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('copies conflict draft text through the clipboard helper', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const globalWriteText = vi.fn().mockResolvedValue(undefined);

    await copyTextToClipboard('Моя версия', { writeText });
    vi.stubGlobal('navigator', { clipboard: { writeText: globalWriteText } });
    await copyTextToClipboard('Глобальная версия');

    expect(writeText).toHaveBeenCalledWith('Моя версия');
    expect(globalWriteText).toHaveBeenCalledWith('Глобальная версия');
  });

  it('does not show a stale conflict copy toast after switching boards', async () => {
    const copyResponse = createDeferred<void>();
    let copiedText = '';
    const writeText = vi.fn((text: string) => {
      copiedText = text;
      return copyResponse.promise;
    });

    const user = userEvent.setup();
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    expect(window.navigator.clipboard.writeText).toBe(writeText);

    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска после копирования' }]
        : [{ ...createdNote, text: 'Моя версия', version: 1 }]
    ));
    apiMock.updateStickyNote.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    try {
      renderStickyNotes();

      await screen.findByDisplayValue('Моя версия');
      await user.click(screen.getByTitle('Сохранить'));
      await user.click(await screen.findByRole('button', { name: /Скопировать мой текст/i }));
      await waitFor(() => expect(copiedText).toBe('Моя версия'));

      await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
      expect(await screen.findByDisplayValue('Личная доска после копирования')).toBeTruthy();

      await act(async () => {
        copyResponse.resolve();
        await copyResponse.promise;
      });

      expect(screen.queryByText('Текст вашей версии скопирован.')).toBeNull();
      expect(screen.getByDisplayValue('Личная доска после копирования')).toBeTruthy();
    } finally {
      if (clipboardDescriptor) {
        Object.defineProperty(window.navigator, 'clipboard', clipboardDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, 'clipboard');
      }
    }
  });

  it('overwrites the server conflict version with the local draft', async () => {
    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Моя версия', version: 1 }]);
    apiMock.updateStickyNote
      .mockRejectedValueOnce(new StickyNoteConflictError(serverNote))
      .mockResolvedValueOnce({ ...serverNote, text: 'Моя версия', version: 3 });

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));
    await user.click(await screen.findByRole('button', { name: /^Перезаписать$/i }));

    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenLastCalledWith(11, expect.objectContaining({
      text: 'Моя версия',
      version: 2,
    })));
    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
  });

  it('does not send a queued note save after edit access is revoked', async () => {
    realtimeMock.canStart = true;
    const response = createDeferred<StickyNoteItem>();
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Исходная версия' }]);
    apiMock.updateStickyNote.mockReset().mockImplementationOnce(() => response.promise);
    renderStickyNotes();
    const textarea = await screen.findByDisplayValue('Исходная версия') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Первый текст' } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1));
    fireEvent.change(textarea, { target: { value: 'Несохранённый текст' } });
    fireEvent.blur(textarea);
    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canEdit: false }]);
    await act(() => realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardUpdated', boardId: 7 }));
    await waitFor(() => expect(textarea).toHaveProperty('readOnly', true));
    await act(async () => response.resolve({ ...createdNote, text: 'Первый текст', version: 2 }));
    expect(apiMock.updateStickyNote).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('Несохранённый текст');
    expect(await screen.findByText('Нет права редактировать доску. Несохранённый текст остался на экране.')).toBeTruthy();
  });

  it('disables conflict overwrite when edit access is revoked', async () => {
    realtimeMock.canStart = true;
    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Моя версия', version: 1 }]);
    apiMock.updateStickyNote.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));
    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();

    apiMock.getStickyNoteBoards.mockResolvedValue([{ ...board, canEdit: false }]);
    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'boardUpdated', boardId: 7 });

    const overwriteButton = await screen.findByRole('button', { name: /^Перезаписать$/i });
    await waitFor(() => expect(overwriteButton).toHaveProperty('disabled', true));
    expect(overwriteButton.getAttribute('title')).toBe('Нет права редактировать эту доску');
  });

  it('shows a conflict panel when note layout save conflicts', async () => {
    const localNote = { ...createdNote, text: 'Перетащить меня', x: 56, y: 56, version: 1 };
    const serverNote = { ...localNote, x: 300, y: 220, version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([localNote]);
    apiMock.updateStickyNoteLayout.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Перетащить меня');
    const noteElement = textarea.parentElement as HTMLElement;
    expect(noteElement).toBeTruthy();

    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });

    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledWith(11, expect.objectContaining({
      x: 116,
      y: 106,
      version: 1,
    })));
    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getAllByText('Перетащить меня').length).toBeGreaterThan(1);
  });

  it('does not show a stale layout conflict after switching boards', async () => {
    const layoutResponse = createDeferred<StickyNoteItem>();
    const localNote = { ...createdNote, text: 'Перетащить и уйти', x: 56, y: 56, version: 1 };
    const serverNote = { ...localNote, x: 300, y: 220, version: 2 };
    apiMock.getStickyNoteBoards.mockResolvedValue([board, personalBoard]);
    apiMock.getStickyNotes.mockImplementation(async (boardId) => (
      boardId === 9
        ? [{ ...createdNote, id: 12, boardId: 9, text: 'Личная доска после перемещения' }]
        : [localNote]
    ));
    apiMock.updateStickyNoteLayout.mockImplementationOnce(() => layoutResponse.promise);

    const user = userEvent.setup();
    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Перетащить и уйти');
    const noteElement = textarea.parentElement as HTMLElement;
    fireEvent.pointerDown(noteElement, { pointerId: 1, clientX: 120, clientY: 120 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 170 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 170 });

    await waitFor(() => expect(apiMock.updateStickyNoteLayout).toHaveBeenCalledWith(11, expect.objectContaining({
      x: 116,
      y: 106,
      version: 1,
    })));

    await user.click(screen.getByRole('button', { name: /Мои заметки/i }));
    expect(await screen.findByDisplayValue('Личная доска после перемещения')).toBeTruthy();

    await act(async () => {
      layoutResponse.reject(new StickyNoteConflictError(serverNote));
      await Promise.resolve();
    });

    expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull();
    expect(screen.queryByDisplayValue('Перетащить и уйти')).toBeNull();
    expect(screen.getByDisplayValue('Личная доска после перемещения')).toBeTruthy();
  });

  it('keeps a local draft when a realtime update arrives during pending autosave', async () => {
    realtimeMock.canStart = true;
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Мой черновик', version: 1 }]);
    const serverNote = { ...createdNote, text: 'Версия из другой вкладки', version: 2 };

    renderStickyNotes();

    const textarea = await screen.findByDisplayValue('Мой черновик');
    fireEvent.change(textarea, { target: { value: 'Мой черновик с правкой' } });
    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'noteUpdated', boardId: 7, note: serverNote });

    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();
    expect(screen.getByDisplayValue('Мой черновик с правкой')).toBeTruthy();
    expect(screen.getByText('Версия из другой вкладки')).toBeTruthy();

    await new Promise((resolve) => window.setTimeout(resolve, 1300));
    expect(apiMock.updateStickyNote).not.toHaveBeenCalled();
  }, 4000);

  it('clears note conflict when the conflicting note is deleted through realtime', async () => {
    realtimeMock.canStart = true;
    const serverNote = { ...createdNote, text: 'Версия сервера', version: 2 };
    apiMock.getStickyNotes.mockResolvedValue([{ ...createdNote, text: 'Моя версия', version: 1 }]);
    apiMock.updateStickyNote.mockRejectedValueOnce(new StickyNoteConflictError(serverNote));

    const user = userEvent.setup();
    renderStickyNotes();

    await screen.findByDisplayValue('Моя версия');
    await user.click(screen.getByTitle('Сохранить'));
    expect(await screen.findByText('Заметка изменена другим пользователем')).toBeTruthy();

    realtimeMock.handlers.get('stickyNoteBoardChanged')?.({ type: 'noteDeleted', boardId: 7, noteId: 11 });

    await waitFor(() => expect(screen.queryByText('Заметка изменена другим пользователем')).toBeNull());
    expect(screen.queryByDisplayValue('Моя версия')).toBeNull();
    expect(screen.queryByText('Версия сервера')).toBeNull();
  });
});
