import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { InternalMessenger, TaskChatPanel } from './InternalMessenger';
import { localChatDayKey } from '../../utils/chatDateTime';
import { USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { ApiHttpFailure } from '../../services/api';

const chatApiMock = vi.hoisted(() => ({
  getThreads: vi.fn(),
  getPeople: vi.fn(),
  createChannel: vi.fn(),
  openDirect: vi.fn(),
  openTask: vi.fn(),
  updateTaskGuests: vi.fn(),
  setPersonalState: vi.fn(),
  getHistoryVisibility: vi.fn(),
  setHistoryVisibility: vi.fn(),
  getMessages: vi.fn(),
  markRead: vi.fn(),
  sendMessage: vi.fn(),
  getPendingSends: vi.fn(),
  getSendStatus: vi.fn(),
  resumeSend: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  toggleReaction: vi.fn(),
  setPinned: vi.fn(),
  setNoReplyReminder: vi.fn(),
  setNotificationMode: vi.fn(),
  createTask: vi.fn(),
  downloadAttachment: vi.fn(),
  getAttachmentBlob: vi.fn(),
}));

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const permissionState = vi.hoisted(() => ({ canCreateTasks: true }));
const authState = vi.hoisted(() => ({ userId: 7 as number | null }));
const connectionMock = vi.hoisted(() => ({ on: vi.fn(), start: vi.fn(() => Promise.resolve()), stop: vi.fn(() => Promise.resolve()) }));

vi.mock('../../services/internalChatApi', async () => {
  const actual = await vi.importActual<typeof import('../../services/internalChatApi')>('../../services/internalChatApi');
  return { ...actual, internalChatApi: chatApiMock };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: authState.userId === null ? null : { id: authState.userId, email: 'me@example.test', fullName: 'Я' }, isAdmin: () => false }) }));
vi.mock('../../hooks/useRolePermissions', () => ({ useRolePermissions: () => ({ tasks: { canCreate: permissionState.canCreateTasks } }) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => toastMock }));
vi.mock('../../services/realtimeNotifications', () => ({
  REALTIME_TASK_JOURNAL_CHANGED_EVENT: 'taskJournalChanged',
  REALTIME_USER_NOTIFICATION_CREATED_EVENT: 'userNotificationCreated',
  createNotificationsHubConnection: () => connectionMock,
  stopNotificationsHubConnection: (connection: { stop: () => Promise<void> }) => connection.stop(),
}));

const thread = {
  id: 12,
  kind: 'channel' as const,
  name: 'Судебная команда',
  role: 'owner',
  notificationMode: 'all' as const,
  isArchived: false,
  memberUserIds: [7, 8],
  guestUserIds: [],
  unreadCount: 1,
  lastMessagePreview: 'Проверьте документ',
  lastMessageAt: '2026-09-21T10:01:00Z',
  createdAt: '2026-09-21T10:00:00Z',
};

const message = {
  id: 22,
  threadId: 12,
  authorUserId: 8,
  authorName: 'Анна',
  kind: 'user' as const,
  text: 'Проверьте **документ**',
  isPinned: false,
  createdAt: '2026-09-21T10:01:00Z',
  attachments: [],
  reactions: [],
  mentionUserIds: [],
};

describe('InternalMessenger', () => {
  it('groups messages by the viewer’s local date, not by the UTC date', () => {
    expect(localChatDayKey('2026-09-23T16:30:00Z', 'Asia/Novosibirsk')).toBe('2026-09-23');
    expect(localChatDayKey('2026-09-23T17:30:00Z', 'Asia/Novosibirsk')).toBe('2026-09-24');
  });

  beforeEach(() => {
    sessionStorage.clear();
    authState.userId = 7;
    permissionState.canCreateTasks = true;
    Object.values(chatApiMock).forEach((mock) => mock.mockReset());
    toastMock.error.mockReset();
    toastMock.success.mockReset();
    connectionMock.on.mockReset();
    connectionMock.start.mockReset().mockResolvedValue(undefined);
    connectionMock.stop.mockReset().mockResolvedValue(undefined);
    chatApiMock.getThreads.mockResolvedValue([thread]);
    chatApiMock.getPeople.mockResolvedValue([{ id: 8, name: 'Анна', email: 'anna@example.test' }]);
    chatApiMock.getMessages.mockResolvedValue({ items: [message], hasMore: false, nextBeforeId: 22 });
    chatApiMock.markRead.mockResolvedValue(undefined);
    chatApiMock.setPersonalState.mockResolvedValue(undefined);
    chatApiMock.getHistoryVisibility.mockResolvedValue({ hiddenThroughMessageId: null, revision: 0, latestMessageId: 22 });
    chatApiMock.updateTaskGuests.mockResolvedValue(undefined);
    chatApiMock.sendMessage.mockResolvedValue({ ...message, id: 23, authorUserId: 7, authorName: 'Я', text: 'Готово' });
    chatApiMock.getPendingSends.mockResolvedValue({ status: 'pending', items: [] });
    chatApiMock.getSendStatus.mockRejectedValue(new Error('Отправка не найдена.'));
  });


  it('excludes the current actor when choosing people for a new chat', async () => {
    chatApiMock.getPeople.mockResolvedValue([{ id: 7, name: 'Текущий участник' }, { id: 8, name: 'Анна' }]);
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Новый чат' }));
    fireEvent.click(screen.getByRole('button', { name: 'Личный диалог' }));
    expect(screen.getByRole('radio', { name: /Анна/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Текущий участник/ })).toBeNull();
  });

  it('stays in the list after going back even when a realtime update arrives', async () => {
    render(<InternalMessenger />);
    fireEvent.change(await screen.findByPlaceholderText('Напишите сообщение…'), { target: { value: 'Черновик юриста' } });
    fireEvent.click(screen.getByRole('button', { name: 'К списку чатов' }));
    chatApiMock.getMessages.mockClear();
    chatApiMock.markRead.mockClear();
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, lastMessagePreview: 'Появился ответ' }]);
    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')?.[1];
    await act(async () => { refresh(); });
    expect(await screen.findByText('Появился ответ')).toBeTruthy();
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Судебная команда/ }));
    expect(await screen.findByDisplayValue('Черновик юриста')).toBeTruthy();
  });

  it('does not open an unrelated conversation for an inaccessible URL target', async () => {
    const original = location.href;
    history.replaceState(null, '', '?thread=999');
    onTestFinished(() => history.replaceState(null, '', original));
    render(<InternalMessenger />);
    await screen.findByText('Судебная команда');
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  it('never auto-opens an archived chat and retries the thread list after a failure', async () => {
    chatApiMock.getThreads.mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValue([{ ...thread, isArchived: true }]);
    render(<InternalMessenger />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку чатов' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Архив/ }));
    expect(await screen.findByText('Судебная команда')).toBeTruthy();
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
  });

  it('filters unread conversations by participant without selecting another chat', async () => {
    chatApiMock.getThreads.mockResolvedValue([
      { ...thread, memberUserIds: [7, 9], unreadCount: 0 },
      { ...thread, id: 36, name: 'Новые дела', unreadCount: 5 },
      { ...thread, id: 37, name: 'Разбор', unreadCount: 0 },
    ]);
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const list = within(screen.getByRole('complementary', { name: 'Список чатов' }));
    fireEvent.change(list.getByLabelText('Поиск по чатам и участникам'), { target: { value: 'аННа' } });
    expect(list.queryByText(thread.name)).toBeNull();
    expect(list.getByText('Разбор')).toBeTruthy();
    fireEvent.click(list.getByRole('button', { name: 'Только непрочитанные' }));
    expect(list.queryByText('Разбор')).toBeNull();
    expect(list.getByText('Новые дела')).toBeTruthy();
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);
  });

  it('shows current members and only loaded, visible files without loading the image twice', async () => {
    const image = { id: 33, fileName: 'схема.png', contentType: 'image/png', size: 32768 };
    chatApiMock.getAttachmentBlob.mockResolvedValue(new Blob(['test'], { type: 'image/png' }));
    chatApiMock.getPeople.mockResolvedValue([{ id: 8, name: 'Анна' }, { id: 9, name: 'Пётр' }]);
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, guestUserIds: [8] }]);
    chatApiMock.getMessages.mockResolvedValue({ items: [
      { ...message, id: 21, deletedAt: message.createdAt, attachments: [{ ...image, id: 21, fileName: 'удалено.png' }] },
      { ...message, attachments: [image] },
    ], hasMore: true });
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Не терять' } });
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Информация о чате' }));
    const info = within(screen.getByRole('region', { name: 'Информация о чате' }));
    expect(info.getAllByText('Анна')).toHaveLength(1);
    expect(info.queryByText('Пётр')).toBeNull();
    expect(info.queryByText('удалено.png')).toBeNull();
    const file = info.getByRole('button', { name: 'К сообщению с файлом схема.png' });
    expect(chatApiMock.getAttachmentBlob).toHaveBeenCalledTimes(1);
    fireEvent.click(file);
    expect(screen.getByDisplayValue('Не терять')).toBe(editor);
    await waitFor(() => expect(document.activeElement?.getAttribute('data-message-id')).toBe('22'));
    expect(chatApiMock.getMessages).toHaveBeenCalledTimes(1);
  });

  it('keeps a new message unread while a narrow screen shows the chat information', async () => {
    render(<InternalMessenger />);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Информация о чате' }));
    chatApiMock.getMessages.mockResolvedValue({ items: [message, { ...message, id: 23, text: 'Второе сообщение' }], hasMore: false });
    const refresh = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged');
    await act(async () => { refresh.forEach(([, handler]) => handler()); });
    await screen.findByText('Второе сообщение');
    expect(chatApiMock.markRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть информацию о чате' }));
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenLastCalledWith(12, 23, expect.any(AbortSignal)));
  });

  it('removes the chat information, profile and timeline when a list refresh revokes access', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Информация о чате' }));
    const panel = screen.getByRole('region', { name: 'Информация о чате' });
    fireEvent.click(within(panel).getByText('Анна'));
    expect(screen.getByRole('dialog', { name: 'Профиль: Анна' })).toBeTruthy();
    chatApiMock.getThreads.mockRejectedValue(new ApiHttpFailure(403, 'Нет доступа'));
    const reload = connectionMock.on.mock.calls.find(([name]) => name === 'taskJournalChanged')?.[1];
    await act(async () => { reload(); });
    expect(screen.queryByRole('dialog', { name: 'Профиль: Анна' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Информация о чате' })).toBeNull();
    expect(screen.queryByText('документ')).toBeNull();
    expect(screen.queryByText('Судебная команда')).toBeNull();
  });

  it('finishes an active directory read before one refresh for a burst of chat updates', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    let finish!: (threads: (typeof thread)[]) => void;
    chatApiMock.getThreads.mockClear().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    chatApiMock.getPeople.mockClear();
    const update = () => window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { reason: 'chat-register-read' } }));
    await act(async () => { update(); update(); update(); });
    expect(chatApiMock.getThreads).toHaveBeenCalledTimes(1);
    expect(chatApiMock.getPeople).toHaveBeenCalledTimes(1);
    expect(chatApiMock.getThreads.mock.calls[0][0].aborted).toBe(false);
    expect(chatApiMock.getPeople.mock.calls[0][0].aborted).toBe(false);
    chatApiMock.getThreads.mockResolvedValueOnce([]);
    await act(async () => { finish([thread]); });
    expect(chatApiMock.getThreads).toHaveBeenCalledTimes(2);
    expect(chatApiMock.getPeople).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('Чатов здесь пока нет.')).toBeTruthy();
    expect(screen.queryByText('документ')).toBeNull();
  });

  it.each(['denied', 'unmount'])('discards the queued directory refresh on %s', async mode => {
    const view = render(<InternalMessenger />);
    await screen.findByText('документ');
    let reject!: (error: Error) => void;
    chatApiMock.getThreads.mockClear().mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const update = () => window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { reason: 'chat-register-read' } }));
    await act(async () => { update(); update(); });
    if (mode === 'unmount') view.unmount();
    await act(async () => { reject(new ApiHttpFailure(403, 'Чаты недоступны')); });
    expect(chatApiMock.getThreads).toHaveBeenCalledTimes(1);
    expect(chatApiMock.getThreads.mock.calls[0][0].aborted).toBe(true);
    expect(screen.queryByText('документ')).toBeNull();
    if (mode === 'denied') expect(screen.getByRole('alert').textContent).toContain('Чаты недоступны');
  });

  it('checks access immediately without cancelling a background directory read or applying its late result', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const membership = connectionMock.on.mock.calls.find(([name]) => name === 'taskJournalChanged')![1];
    let finish!: (threads: (typeof thread)[]) => void;
    chatApiMock.getThreads.mockClear().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce([]);
    await act(async () => {
      window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { reason: 'chat-register-read' } }));
      membership();
    });
    expect(chatApiMock.getThreads).toHaveBeenCalledTimes(2);
    expect(chatApiMock.getThreads.mock.calls[0][0].aborted).toBe(false);
    expect(await screen.findByText('Чатов здесь пока нет.')).toBeTruthy();
    await act(async () => { finish([thread]); });
    expect(screen.queryByText(thread.name)).toBeNull();
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
  });

  it('bounds overlapping reads and cancels both pending pairs when closing the directory', async () => {
    const view = render(<InternalMessenger />);
    await screen.findByText('документ');
    const membership = connectionMock.on.mock.calls.find(([name]) => name === 'taskJournalChanged')![1];
    chatApiMock.getThreads.mockClear();
    chatApiMock.getPeople.mockClear();
    for (let index = 0; index < 3; index++) chatApiMock.getThreads.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { membership(); membership(); membership(); });
    const aborted = () => chatApiMock.getThreads.mock.calls.map(([signal]) => signal.aborted);
    expect(aborted()).toEqual([true, false, false]);
    view.unmount();
    expect(aborted()).toEqual([true, true, true]);
    expect(chatApiMock.getPeople.mock.calls.every(([signal]) => signal.aborted)).toBe(true);
  });

  it('rejects an older list response after the conversation is removed', async () => {
    let finish!: (value: (typeof thread)[]) => void;
    chatApiMock.getThreads.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce([]);
    render(<InternalMessenger />);
    const reload = connectionMock.on.mock.calls.find(([name]) => name === 'taskJournalChanged')?.[1];
    await act(async () => { reload(); });
    await screen.findByText('Чатов здесь пока нет.');
    await act(async () => { finish([thread]); });
    expect(screen.queryByText(thread.name)).toBeNull();
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
  });

  it('updates notification settings and archives only the selected thread without losing the draft', async () => {
    const archived = { ...thread, notificationMode: 'muted', isArchived: true };
    chatApiMock.setNotificationMode.mockResolvedValue(undefined);
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Текст в архиве' } });
    fireEvent.click(screen.getByRole('button', { name: 'Информация о чате' }));
    chatApiMock.getThreads.mockResolvedValue([{ ...archived, isArchived: false }]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Уведомления чата' }), { target: { value: 'muted' } });
    await waitFor(() => expect(screen.getByDisplayValue('Отключены')).toBeTruthy());
    expect(chatApiMock.setNotificationMode).toHaveBeenCalledWith(12, 'muted');
    chatApiMock.getThreads.mockResolvedValue([archived]);
    fireEvent.click(screen.getByRole('button', { name: 'Архивировать чат' }));
    await screen.findByRole('button', { name: 'Извлечь чат из архива' });
    expect(chatApiMock.setPersonalState).toHaveBeenCalledWith(12, 'archived');
    expect(screen.getByDisplayValue('Текст в архиве')).toBe(editor);
  });

  it('opens the requested chat from the current accessible list, not the first one', async () => {
    const other = { ...thread, id: 33, name: 'Другой доступный чат' };
    chatApiMock.getThreads.mockResolvedValue([other, thread]);

    render(<InternalMessenger initialThreadId={thread.id} />);
    await screen.findByText('документ');
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);
    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')?.[1];
    expect(refresh).toBeTypeOf('function');
    chatApiMock.getThreads.mockResolvedValue([other]);
    await act(async () => { refresh?.(); });
    await waitFor(() => expect(screen.queryByText('документ')).toBeNull());
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);
    expect(screen.getByText('Выберите чат или создайте новый')).toBeTruthy();
  });

  it('does not load any conversation when an explicitly requested chat is missing from the accessible list', async () => {
    render(<InternalMessenger initialThreadId={33} />);
    await screen.findByText(thread.name, { exact: true });

    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    expect(chatApiMock.getHistoryVisibility).not.toHaveBeenCalled();
    expect(screen.queryByText('документ')).toBeNull();
  });

  it.each(['?thread=33', '?thread=0', '?thread=', '?thread=12.0', '?thread=12&thread=13'])(
    'does not open or read a neighbouring conversation for an unavailable chat link %s', async (query) => {
      const original = window.location.href;
      window.history.replaceState(null, '', query);
      onTestFinished(() => window.history.replaceState(null, '', original));
      render(<InternalMessenger />);
      await screen.findByRole('button', { name: /^Судебная команда/ });
      expect(chatApiMock.getMessages).not.toHaveBeenCalled();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      expect(screen.getByText('Чат по ссылке недоступен. Выберите другой чат.')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: /^Судебная команда/ }));
      await screen.findByText('документ');
      expect(screen.queryByText('Чат по ссылке недоступен. Выберите другой чат.')).toBeNull();
    },
  );

  it('opens the named chat from a chat link and keeps the list open after Back and refresh', async () => {
    const original = window.location.href;
    window.history.replaceState(null, '', '?thread=12');
    onTestFinished(() => window.history.replaceState(null, '', original));
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, id: 33, name: 'Другая переписка' }, thread]);
    render(<InternalMessenger />);
    await screen.findByText('документ');
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);

    fireEvent.click(screen.getByRole('button', { name: 'К списку чатов' }));
    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')![1];
    await act(async () => { refresh(); });
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);
  });

  it('does not restore a revoked chat from a delayed list response or open the first alternative', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')![1];
    let resolveOld!: (threads: unknown) => void;
    chatApiMock.getThreads.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, id: 33, name: 'Другая переписка' }]);
    await act(async () => { refresh(); refresh(); });
    expect(screen.getByText('Другая переписка')).toBeTruthy();
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
    await act(async () => { resolveOld([thread]); });
    expect(screen.queryByText(thread.name)).toBeNull();
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([thread.id]);
  });

  it.each(['messenger', 'task'] as const)('rechecks the next actor before rendering the conversation or its draft: %s', async (host) => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, kind: 'task', taskJournalItemId: 101 });
    const view = render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText('документ');
    sessionStorage.setItem('payplanner.chatDraft.v1.8.12', 'Черновик другого пользователя');
    let deny!: (error: Error) => void;
    const pending = new Promise((_resolve, reject) => { deny = reject; });
    (host === 'task' ? chatApiMock.openTask : chatApiMock.getThreads).mockReturnValueOnce(pending);
    authState.userId = 8;
    view.rerender(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    expect(screen.queryByText(thread.name)).toBeNull();
    expect(screen.queryByPlaceholderText('Напишите сообщение…')).toBeNull();
    await act(async () => { deny(new ApiHttpFailure(403, 'Нельзя открыть чат')); });
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
    expect(chatApiMock.getMessages).toHaveBeenCalledOnce();
  });

  it('clears a task chat immediately on task change and ignores an obsolete opening failure', async () => {
    chatApiMock.openTask.mockResolvedValueOnce({ ...thread, kind: 'task', taskJournalItemId: 101 });
    const view = render(<TaskChatPanel taskId={101} />);
    await screen.findByText('документ');
    let fail!: (error: Error) => void;
    chatApiMock.openTask.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    view.rerender(<TaskChatPanel taskId={102} />);
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
    chatApiMock.openTask.mockResolvedValueOnce({ ...thread, kind: 'task', id: 37, taskJournalItemId: 103 });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [{ ...message, threadId: 37, text: 'Третья задача' }], hasMore: false });
    view.rerender(<TaskChatPanel taskId={103} />);
    expect(chatApiMock.openTask.mock.calls[1][1].aborted).toBe(true);
    expect(chatApiMock.getPeople.mock.calls[1][0].aborted).toBe(true);
    await screen.findByText('Третья задача');
    await act(async () => { fail(new Error('Истёк срок ожидания второй задачи')); });
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(screen.getByText('Третья задача')).toBeTruthy();
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([12, 37]);
  });

  it('requires the task association and offers a retry for the current task only', async () => {
    chatApiMock.openTask.mockResolvedValueOnce({ ...thread, kind: 'task', taskJournalItemId: 102 });
    chatApiMock.openTask.mockResolvedValueOnce({ ...thread, kind: 'task', taskJournalItemId: 101 });
    render(<TaskChatPanel taskId={101} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подтвердить чат задачи.');
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку чатов' }));
    await screen.findByText('документ');
    expect(chatApiMock.openTask.mock.calls.map(([id]) => id)).toEqual([101, 101]);
  });

  it('aborts a stalled directory and does not apply it after retry', async () => {
    let finish!: (threads: unknown) => void;
    chatApiMock.getThreads.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    render(<InternalMessenger />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(chatApiMock.getThreads.mock.calls[0][0].aborted).toBe(true);
    expect(chatApiMock.getPeople.mock.calls[0][0].aborted).toBe(true);
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку чатов' })); });
    expect(screen.getByText('документ')).toBeTruthy();
    await act(async () => { finish([{ ...thread, id: 88, name: 'Старый список' }]); });
    expect(screen.queryByText('Старый список')).toBeNull();
    expect(chatApiMock.getMessages.mock.calls.map(([id]) => id)).toEqual([12]);
  });

  it('removes the list and the active conversation after a directory denial', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')![1];
    chatApiMock.getThreads.mockRejectedValueOnce(new ApiHttpFailure(403, 'Чаты недоступны'));
    await act(async () => { refresh(); });
    expect(screen.queryByText(thread.name)).toBeNull();
    expect(screen.queryByLabelText('Сообщения чата')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Чаты недоступны');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку чатов' }));
    await screen.findByText('документ');
  });

  it.each(['confirmed', 'wrong-key', 'legacy'] as const)('keeps lost-response identity only after owned status confirmation: %s', async (outcome) => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Сохранённый ответ');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Сохранённый ответ',
      replyToId: null, files: [{ name: 'proof.txt', size: 8, lastModified: 1 }] }));
    if (outcome === 'legacy') chatApiMock.getSendStatus.mockRejectedValue(new Error('Отправка не найдена.'));
    else chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: outcome === 'confirmed' ? key.toUpperCase()
      : '6edb5c44-84dc-41aa-bde8-e14bdc1c7238', status: 'needsInput', automaticRecovery: false,
      description: 'Нужны исходные файлы.' });
    const { container } = render(<InternalMessenger />);
    await screen.findByText('документ');
    await act(async () => { await Promise.resolve(); });
    const stored = JSON.parse(sessionStorage.getItem('payplanner.chatSend.v1.7.12')!);
    expect(stored.managed).toBe(outcome === 'confirmed' ? true : undefined);
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['original'], 'proof.txt', { lastModified: 2 })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
    if (outcome === 'confirmed') expect(chatApiMock.sendMessage.mock.calls[0][5]).toBe(key);
    else expect(chatApiMock.sendMessage.mock.calls[0][5]).not.toBe(key);
  });

  it('retries a timed-out image preview without using late content', async () => {
    const attachment = { id: 81, fileName: 'Снимок.png', contentType: 'image/png', size: 16 };
    chatApiMock.getMessages.mockResolvedValue({ items: [{ ...message, attachments: [attachment] }], hasMore: false });
    let finishOld!: (blob: Blob) => void;
    chatApiMock.getAttachmentBlob
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockResolvedValueOnce(new Blob(['новый']));
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:chat-fixture');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    onTestFinished(() => { createUrl.mockRestore(); revokeUrl.mockRestore(); vi.useRealTimers(); });
    vi.useFakeTimers();
    const view = render(<InternalMessenger />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(chatApiMock.getAttachmentBlob).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert').textContent).toContain('Предпросмотр изображения занял слишком много времени');
    expect((chatApiMock.getAttachmentBlob.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    await act(async () => { finishOld(new Blob(['старый'])); });
    expect(createUrl).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить предпросмотр' })); });
    expect(chatApiMock.getAttachmentBlob).toHaveBeenLastCalledWith(attachment.id, expect.any(AbortSignal));
    expect(chatApiMock.getAttachmentBlob).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('img', { name: attachment.fileName }).getAttribute('src')).toBe('blob:chat-fixture');
    expect(chatApiMock.downloadAttachment).not.toHaveBeenCalled();
    view.unmount();
    expect(revokeUrl).toHaveBeenCalledWith('blob:chat-fixture');
  });

  it('allows downloading the same attachment after timeout and aborts on leaving the chat', async () => {
    const attachment = { id: 82, fileName: 'Вложение.txt', contentType: 'text/plain', size: 16 };
    chatApiMock.getMessages.mockResolvedValue({ items: [{ ...message, attachments: [attachment] }], hasMore: false });
    chatApiMock.downloadAttachment.mockImplementation(() => new Promise(() => {}));
    const view = render(<InternalMessenger />);
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: /Вложение\.txt/ });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(screen.getByRole('alert').textContent).toContain('Скачивание файла заняло слишком много времени');
    expect(button.disabled).toBe(false);
    const first = chatApiMock.downloadAttachment.mock.calls[0][1] as AbortSignal;
    expect(first.aborted).toBe(true);
    fireEvent.click(button);
    expect(chatApiMock.downloadAttachment).toHaveBeenCalledTimes(2);
    expect(chatApiMock.downloadAttachment).toHaveBeenLastCalledWith(attachment, expect.any(AbortSignal));
    const second = chatApiMock.downloadAttachment.mock.calls[1][1] as AbortSignal;
    expect(second.aborted).toBe(false);
    view.unmount();
    expect(second.aborted).toBe(true);
  });

  it.each([
    { preview: true, status: 401 },
    { preview: false, status: 403 },
  ])('hides the conversation after an attachment request is denied (preview: $preview)', async ({ preview, status }) => {
    const attachment = { id: 82, fileName: 'Файл чата', contentType: preview ? 'image/png' : 'text/plain', size: 16 };
    const restoredMessage = { ...message, text: 'Переписка после проверки доступа' };
    chatApiMock.getMessages
      .mockResolvedValueOnce({ items: [{ ...message, attachments: [attachment] }], hasMore: false })
      .mockResolvedValueOnce({ items: [restoredMessage], hasMore: false });
    const request = preview ? chatApiMock.getAttachmentBlob : chatApiMock.downloadAttachment;
    let rejectAttachment!: (error: ApiHttpFailure) => void;
    request.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectAttachment = reject; }));

    render(<InternalMessenger />);
    const file = await screen.findByRole('button', { name: /Файл чата/ });
    const draft = 'Черновик после отказа';
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: draft } });
    if (!preview) fireEvent.click(file);
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    await act(async () => { rejectAttachment(new ApiHttpFailure(status, 'Доступ запрещён')); });

    expect(screen.getByText('Доступ к чату закрыт.')).toBeTruthy();
    expect(screen.queryByText('документ')).toBeNull();
    expect(screen.queryByRole('button', { name: /Файл чата/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить доступ' }));
    await screen.findByText(restoredMessage.text);
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…').value).toBe(draft);
    expect(request).toHaveBeenCalledOnce();
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps the conversation visible if only the attachment is missing', async () => {
    const attachment = { id: 82, fileName: 'Вложение.txt', contentType: 'text/plain', size: 16 };
    chatApiMock.getMessages.mockResolvedValue({ items: [{ ...message, attachments: [attachment] }], hasMore: false });
    chatApiMock.downloadAttachment.mockRejectedValueOnce(new ApiHttpFailure(404, 'Не удалось загрузить файл.'));
    render(<InternalMessenger />);

    fireEvent.click(await screen.findByRole('button', { name: /Вложение\.txt/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Не удалось загрузить файл.');
    expect(screen.getByText('документ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Проверить доступ' })).toBeNull();
  });

  it('does not promote another pending key when an old status response arrives', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    const replacement = '6edb5c44-84dc-41aa-bde8-e14bdc1c7238';
    const pending = { id: key, text: 'Сохранённый ответ', replyToId: null, files: [] };
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify(pending));
    let finish: (value: unknown) => void = () => undefined;
    chatApiMock.getSendStatus.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<InternalMessenger />);
    await waitFor(() => expect(chatApiMock.getSendStatus).toHaveBeenCalled());
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ ...pending, id: replacement }));
    await act(async () => { finish({ clientRequestId: key, status: 'paused', automaticRecovery: false, description: 'Ожидание.' }); });
    expect(JSON.parse(sessionStorage.getItem('payplanner.chatSend.v1.7.12')!)).toEqual({ ...pending, id: replacement });
  });

  it('confirms a lost pending response before files are reselected in the same open chat', async () => {
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    chatApiMock.getSendStatus.mockImplementation(async (_thread, key) => ({ clientRequestId: key, status: 'needsInput',
      automaticRecovery: false, description: 'Нужны исходные файлы.' }));
    const { container } = render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Сохранённый ответ' } });
    const input = container.querySelector('input[type=file]')!;
    fireEvent.change(input, { target: { files: [new File(['original'], 'proof.txt', { lastModified: 1 })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    const key = chatApiMock.sendMessage.mock.calls[0][5];
    await screen.findByText('Нужны исходные файлы.');
    fireEvent.change(input, { target: { files: [new File(['original'], 'proof.txt', { lastModified: 2 })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(2));
    expect(chatApiMock.sendMessage.mock.calls[1][5]).toBe(key);
  });

  it('acknowledges a lost published response in the same open chat without another send', async () => {
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    chatApiMock.getSendStatus.mockImplementation(async (_thread, key) => ({ clientRequestId: key, status: 'published',
      automaticRecovery: false, description: 'Сообщение отправлено.',
      message: { ...message, id: 23, authorUserId: 7, text: 'Сохранённый ответ' } }));
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Сохранённый ответ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.getSendStatus).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect((screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement).value).toBe('');
    expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.resumeSend).not.toHaveBeenCalled();
  });

  it('keeps a newer draft when a failed send is acknowledged by a late status read', async () => {
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    let finish: (value: unknown) => void = () => undefined;
    chatApiMock.getSendStatus.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Сохранённый ответ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.getSendStatus).toHaveBeenCalledTimes(1));
    const key = chatApiMock.sendMessage.mock.calls[0][5];
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Новый черновик' } });
    await act(async () => { finish({ clientRequestId: key, status: 'published', automaticRecovery: false,
      description: 'Сообщение отправлено.', message: { ...message, id: 23, authorUserId: 7, text: 'Сохранённый ответ' } }); });
    expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull();
    expect((screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement).value).toBe('Новый черновик');
    expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.resumeSend).not.toHaveBeenCalled();
  });

  it('keeps confirmed managed identity in memory when updating the tab store fails', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Сохранённый ответ');
    const pending = { id: key, text: 'Сохранённый ответ', replyToId: null,
      files: [{ name: 'proof.txt', size: 8, lastModified: 1 }] };
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify(pending));
    chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'needsInput', automaticRecovery: false,
      description: 'Нужны исходные файлы.' });
    const originalSet = Storage.prototype.setItem;
    const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (name === 'payplanner.chatSend.v1.7.12') throw new DOMException('quota', 'QuotaExceededError');
      originalSet.call(this, name, value);
    });
    try {
      const { container } = render(<InternalMessenger />);
      await screen.findByText('Нужны исходные файлы.');
      expect(JSON.parse(sessionStorage.getItem('payplanner.chatSend.v1.7.12')!)).toEqual(pending);
      fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['original'], 'proof.txt', { lastModified: 2 })] } });
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
      expect(chatApiMock.sendMessage.mock.calls[0][5]).toBe(key);
    } finally { failure.mockRestore(); }
  });

  it('shows threads, messages and sends a new message', async () => {
    render(<InternalMessenger />);

    expect((await screen.findAllByText('Судебная команда')).length).toBeGreaterThan(0);
    expect(await screen.findByText('документ')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Готово' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(12, 'Готово', [], null, [], expect.any(String), expect.any(AbortSignal)));
    expect(await screen.findByText('Готово')).toBeTruthy();
  });

  it.each(['messenger', 'task'] as const)('hides and restores only personal history while preserving the draft: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    const changes: UserNotificationsChangedDetail[] = [];
    const record = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (detail?.reason === 'chat-visibility') changes.push(detail);
    };
    window.addEventListener(USER_NOTIFICATIONS_EVENT, record);
    onTestFinished(() => window.removeEventListener(USER_NOTIFICATIONS_EVENT, record));
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    let hidden: number | null = null;
    let revision = 0;
    chatApiMock.getMessages.mockImplementation(async () => ({ items: hidden === null ? [message] : [], hasMore: false,
      historyHiddenThroughMessageId: hidden, historyVisibilityRevision: revision }));
    chatApiMock.getHistoryVisibility.mockImplementation(async () => ({ hiddenThroughMessageId: hidden, revision, latestMessageId: 22 }));
    chatApiMock.setHistoryVisibility.mockImplementation(async (_id: number, cutoff: number | null, expected: number) => {
      expect(expected).toBe(revision); hidden = cutoff; revision += 1;
      return { hiddenThroughMessageId: hidden, revision, latestMessageId: 22 };
    });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Незавершённый ответ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть историю у себя' }));
    expect(await screen.findByText(/Другие участники сохранят доступ/)).toBeTruthy();
    expect(screen.getByText(/Напоминания об ответе приостановятся/)).toBeTruthy();
    expect(changes).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть у меня' }));
    expect(await screen.findByText('История скрыта только у вас. Её можно восстановить.')).toBeTruthy();
    expect((editor as HTMLTextAreaElement).value).toBe('Незавершённый ответ');
    expect(chatApiMock.setHistoryVisibility).toHaveBeenCalledWith(threadId, 22, 0);
    const refresh = { source: 'system', reason: 'chat-visibility', objectType: 'internalChat', objectId: threadId };
    expect(changes).toEqual([refresh]);
    fireEvent.click(screen.getByRole('button', { name: 'Восстановить историю' }));
    expect(await screen.findByText(/Сохранённые уведомления снова появятся/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Восстановить' }));
    await waitFor(() => expect(chatApiMock.setHistoryVisibility).toHaveBeenCalledWith(threadId, null, 1));
    await waitFor(() => expect(changes).toEqual([refresh, refresh]));
    expect((editor as HTMLTextAreaElement).value).toBe('Незавершённый ответ');
  });

  it('retries an uncertain history action with the original watermark and revision', async () => {
    chatApiMock.setHistoryVisibility.mockRejectedValueOnce(new Error('Ответ потерян'))
      .mockResolvedValueOnce({ hiddenThroughMessageId: 22, revision: 1, latestMessageId: 23 });
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть историю у себя' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Скрыть у меня' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить подтверждение' }));
    await waitFor(() => expect(chatApiMock.setHistoryVisibility).toHaveBeenCalledTimes(2));
    expect(chatApiMock.setHistoryVisibility).toHaveBeenNthCalledWith(1, 12, 22, 0);
    expect(chatApiMock.setHistoryVisibility).toHaveBeenNthCalledWith(2, 12, 22, 0);
    expect(chatApiMock.getHistoryVisibility).toHaveBeenCalledTimes(1);
  });

  it('reconciles an uncertain history action without issuing another write', async () => {
    chatApiMock.getHistoryVisibility.mockResolvedValueOnce({ hiddenThroughMessageId: null, revision: 0, latestMessageId: 22 })
      .mockResolvedValueOnce({ hiddenThroughMessageId: 22, revision: 1, latestMessageId: 23 });
    chatApiMock.setHistoryVisibility.mockRejectedValueOnce(new Error('Ответ потерян'));
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть историю у себя' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Скрыть у меня' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Проверить состояние' }));
    expect(await screen.findByText('История скрыта только у вас. Её можно восстановить.')).toBeTruthy();
    expect(chatApiMock.setHistoryVisibility).toHaveBeenCalledTimes(1);
    expect(chatApiMock.getHistoryVisibility).toHaveBeenCalledTimes(2);
  });

  it('drops previously visible messages after another tab hides history and keeps the draft', async () => {
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [message], hasMore: false,
      historyHiddenThroughMessageId: null, historyVisibilityRevision: 0 });
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    await screen.findByText('документ');
    fireEvent.change(editor, { target: { value: 'Черновик остаётся' } });
    chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false,
      historyHiddenThroughMessageId: 22, historyVisibilityRevision: 1 });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    expect(await screen.findByText('История скрыта только у вас. Её можно восстановить.')).toBeTruthy();
    expect(within(screen.getByLabelText('Сообщения чата')).queryByText('документ')).toBeNull();
    expect((editor as HTMLTextAreaElement).value).toBe('Черновик остаётся');
  });

  it('does not replace newer history state with a delayed action preparation response', async () => {
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [message], hasMore: false,
      historyHiddenThroughMessageId: null, historyVisibilityRevision: 0 });
    let finishOldState: (state: { hiddenThroughMessageId: number | null; revision: number; latestMessageId: number }) => void = () => undefined;
    chatApiMock.getHistoryVisibility.mockImplementationOnce(() => new Promise((resolve) => { finishOldState = resolve; }));
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть историю у себя' }));
    await waitFor(() => expect(chatApiMock.getHistoryVisibility).toHaveBeenCalledTimes(1));
    chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false,
      historyHiddenThroughMessageId: 22, historyVisibilityRevision: 1 });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    await screen.findByText('История скрыта только у вас. Её можно восстановить.');
    await act(async () => { finishOldState({ hiddenThroughMessageId: null, revision: 0, latestMessageId: 22 }); });
    expect(screen.queryByRole('button', { name: 'Скрыть у меня' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Восстановить историю' })).toBeTruthy();
    expect(toastMock.error).toHaveBeenCalledWith('История уже изменилась. Повторите проверку.');
    expect(chatApiMock.setHistoryVisibility).not.toHaveBeenCalled();
  });

  it('ignores a delayed history action after switching away and reopening the same chat', async () => {
    const second = { ...thread, id: 44, name: 'Второй канал', lastMessagePreview: 'Второе сообщение' };
    chatApiMock.getThreads.mockResolvedValue([thread, second]);
    chatApiMock.getMessages.mockImplementation(async (id: number) => ({
      items: [id === 44 ? { ...message, id: 44, threadId: 44, text: 'Второе сообщение' } : message],
      hasMore: false, historyHiddenThroughMessageId: null, historyVisibilityRevision: 0,
    }));
    let finishOldState: (state: { hiddenThroughMessageId: number | null; revision: number; latestMessageId: number }) => void = () => undefined;
    chatApiMock.getHistoryVisibility.mockImplementationOnce(() => new Promise((resolve) => { finishOldState = resolve; }));
    render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть историю у себя' }));
    await waitFor(() => expect(chatApiMock.getHistoryVisibility).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /^Второй канал/ }));
    await within(screen.getByLabelText('Сообщения чата')).findByText('Второе сообщение');
    fireEvent.click(screen.getByRole('button', { name: /^Судебная команда/ }));
    await screen.findByText('документ');
    await act(async () => { finishOldState({ hiddenThroughMessageId: null, revision: 0, latestMessageId: 22 }); });
    expect(screen.queryByRole('button', { name: 'Скрыть у меня' })).toBeNull();
    expect(chatApiMock.setHistoryVisibility).not.toHaveBeenCalled();
  });

  it('preserves an unsaved edit and the separate draft when another tab hides the edited message', async () => {
    const mine = { ...message, authorUserId: 7, authorName: 'Я', text: 'Моё сообщение' };
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [mine], hasMore: false,
      historyHiddenThroughMessageId: null, historyVisibilityRevision: 0 });
    render(<InternalMessenger />);
    await screen.findByText(mine.text);
    const editor = screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Обычный черновик' } });
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    fireEvent.change(editor, { target: { value: 'Несохранённая правка' } });
    chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false,
      historyHiddenThroughMessageId: 22, historyVisibilityRevision: 1 });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    expect(await screen.findByText(/Редактируемое сообщение скрыто/)).toBeTruthy();
    expect(editor.value).toBe('Несохранённая правка');
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Обычный черновик');
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    expect(chatApiMock.editMessage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Восстановить историю' })).not.toHaveProperty('disabled', true);
  });

  it('preserves an unresolved reply send identity when history changes in another tab', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Ответ, ожидающий подтверждения');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key,
      text: 'Ответ, ожидающий подтверждения', replyToId: 22, files: [] }));
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [message], hasMore: false,
      historyHiddenThroughMessageId: null, historyVisibilityRevision: 0 });
    render(<InternalMessenger />);
    await screen.findByDisplayValue('Ответ, ожидающий подтверждения');
    chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false,
      historyHiddenThroughMessageId: 22, historyVisibilityRevision: 1 });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    await screen.findByText('История скрыта только у вас. Её можно восстановить.');
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(12,
      'Ответ, ожидающий подтверждения', [], 22, [], key, expect.any(AbortSignal)));
  });

  it.each([
    ['messenger', 'old'], ['messenger', 'new'], ['task', 'old'], ['task', 'new'],
  ] as const)('preserves an unreadable draft until the user chooses a version: %s %s', async (host, choice) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const key = `payplanner.chatDraft.v1.7.${threadId}`;
    sessionStorage.setItem(key, 'Прежний черновик');
    const originalGet = Storage.prototype.getItem;
    let unavailable = true;
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      if (name === key && unavailable) throw new Error('storage unavailable');
      return originalGet.call(this, name);
    });
    try {
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
      expect(await screen.findByText(/Не удалось прочитать сохранённый черновик/)).toBeTruthy();
      expect(originalGet.call(sessionStorage, key)).toBe('Прежний черновик');
      fireEvent.change(editor, { target: { value: 'Новый ввод' } });
      expect(originalGet.call(sessionStorage, key)).toBe('Прежний черновик');
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить чтение' }));
      expect(screen.getByText(/Найден другой черновик/)).toBeTruthy();
      expect(screen.getByText('Прежний черновик')).toBeTruthy();
      expect(originalGet.call(sessionStorage, key)).toBe('Прежний черновик');
      fireEvent.click(screen.getByRole('button', { name: choice === 'old' ? 'Заменить текущий текст сохранённым' : 'Заменить сохранённый текущим' }));
      const expected = choice === 'old' ? 'Прежний черновик' : 'Новый ввод';
      await waitFor(() => expect(sessionStorage.getItem(key)).toBe(expected));
      expect(editor.value).toBe(expected);
    } finally { read.mockRestore(); }
  });

  it.each(['messenger', 'task'] as const)('restores an unreadable draft after storage access returns: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const key = `payplanner.chatDraft.v1.7.${threadId}`;
    sessionStorage.setItem(key, 'Черновик до сбоя');
    const originalGet = Storage.prototype.getItem;
    let unavailable = true;
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      if (name === key && unavailable) throw new Error('storage unavailable');
      return originalGet.call(this, name);
    });
    try {
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
      expect(await screen.findByText(/Не удалось прочитать сохранённый черновик/)).toBeTruthy();
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить чтение' }));
      await waitFor(() => expect(editor.value).toBe('Черновик до сбоя'));
      expect(sessionStorage.getItem(key)).toBe('Черновик до сбоя');
      expect(screen.queryByText(/Не удалось прочитать сохранённый черновик/)).toBeNull();
    } finally { read.mockRestore(); }
  });

  it.each(['messenger', 'task'] as const)('restores the reply target with an unreadable draft: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const key = `payplanner.chatDraft.v1.7.${threadId}`;
    sessionStorage.setItem(key, 'Ответ до сбоя');
    sessionStorage.setItem(`payplanner.chatSend.v1.7.${threadId}`, JSON.stringify({
      id: '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c', text: 'Ответ до сбоя', replyToId: 22, files: [],
    }));
    const originalGet = Storage.prototype.getItem;
    let unavailable = true;
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      if (name === key && unavailable) throw new Error('storage unavailable');
      return originalGet.call(this, name);
    });
    try {
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      await screen.findByText(/Не удалось прочитать сохранённый черновик/);
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить чтение' }));
      expect(await screen.findByText('Ответ на сообщение №22 · сохранённый черновик')).toBeTruthy();
      expect((screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement).value).toBe('Ответ до сбоя');
    } finally { read.mockRestore(); }
  });

  it.each(['messenger', 'task'] as const)('warns when the draft cannot be stored and retries without losing text: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const originalSet = Storage.prototype.setItem;
    let unavailable = true;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === `payplanner.chatDraft.v1.7.${threadId}` && unavailable) throw new Error('storage unavailable');
      return originalSet.call(this, key, value);
    });
    try {
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
      fireEvent.change(editor, { target: { value: 'Незаконченный текст' } });
      expect(await screen.findByText(/Не удалось сохранить черновик в этой вкладке/)).toBeTruthy();
      expect(screen.queryByText('Черновик сохранён в этой вкладке до её закрытия.')).toBeNull();
      expect(editor.value).toBe('Незаконченный текст');
      expect((screen.getByRole('button', { name: 'Отправить' }) as HTMLButtonElement).disabled).toBe(false);
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить сохранение' }));
      expect(await screen.findByText('Черновик сохранён в этой вкладке до её закрытия.')).toBeTruthy();
      expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe('Незаконченный текст');
    } finally { write.mockRestore(); }
  });

  it.each(['messenger', 'task'] as const)('warns and retries when an already sent draft cannot be cleared: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const originalRemove = Storage.prototype.removeItem;
    let unavailable = false;
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
      if (key === `payplanner.chatDraft.v1.7.${threadId}` && unavailable) throw new Error('storage unavailable');
      return originalRemove.call(this, key);
    });
    try {
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
      fireEvent.change(editor, { target: { value: 'Отправленный текст' } });
      expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe('Отправленный текст');
      unavailable = true;
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      await waitFor(() => expect(editor.value).toBe(''));
      expect(await screen.findByText(/Не удалось очистить сохранённый черновик/)).toBeTruthy();
      expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1);
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Повторить очистку' }));
      await waitFor(() => expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBeNull());
      expect(screen.queryByText(/Не удалось очистить сохранённый черновик/)).toBeNull();
      expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1);
    } finally { remove.mockRestore(); }
  });

  it.each(['messenger', 'task'] as const)('keeps IME confirmation in the draft and sends only ordinary Enter: %s', async (host) => {
    const threadId = host === 'task' ? 44 : thread.id;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    const draft = 'Многострочный черновик\n入力中';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', isComposing: false });
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    expect(chatApiMock.editMessage).not.toHaveBeenCalled();
    expect((editor as HTMLTextAreaElement).value).toBe(draft);
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);

    fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', isComposing: true });
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', shiftKey: true });
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    expect((editor as HTMLTextAreaElement).value).toBe(draft);
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);

    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(threadId, draft, [], null, [], expect.any(String), expect.any(AbortSignal)));
    expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe(''));
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBeNull();
  });

  it('does not save a composing message edit or replace the separate chat draft', async () => {
    const mine = { ...message, authorUserId: 7, authorName: 'Я', text: 'Моё сообщение' };
    chatApiMock.getMessages.mockResolvedValue({ items: [mine], hasMore: false });
    chatApiMock.editMessage.mockImplementation(async (_id: number, text: string) => ({ ...mine, text }));
    render(<InternalMessenger />);
    await screen.findByText(mine.text);
    const editor = screen.getByPlaceholderText('Напишите сообщение…');
    const draft = 'Отдельный черновик\nНе отправлять';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    const edited = 'Исправленное сообщение\n入力中';
    fireEvent.change(editor, { target: { value: edited } });
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: 'Enter', isComposing: true });
    expect(chatApiMock.editMessage).not.toHaveBeenCalled();
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    expect((editor as HTMLTextAreaElement).value).toBe(edited);
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe(draft);

    fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(chatApiMock.editMessage).toHaveBeenCalledWith(mine.id, edited));
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe(draft));
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe(draft);
  });

  const renderOwnMessageEdit = async (host: 'messenger' | 'task' = 'messenger', withSecondMessage = false) => {
    const threadId = host === 'task' ? 44 : thread.id;
    const mine = { ...message, threadId, authorUserId: 7, authorName: 'Я', text: 'Моё редактируемое сообщение' };
    const second = { ...mine, id: mine.id + 1, text: 'Моё второе сообщение' };
    chatApiMock.getMessages.mockResolvedValue({ items: withSecondMessage ? [mine, second] : [mine], hasMore: false });
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    const view = render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText(mine.text);
    const editor = screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    const draft = 'Отдельный черновик перед правкой';
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.click(within(screen.getByText(mine.text).closest('article')!).getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    return { view, editor, mine, second, draft, threadId };
  };

  it.each(['messenger', 'task'] as const)('preserves the original draft when switching edit targets during a pending save: %s', async (host) => {
    const { editor, mine, second, draft, threadId } = await renderOwnMessageEdit(host, true);
    let finish: (value: typeof mine) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(() => new Promise<typeof mine>((resolve) => { finish = resolve; }));
    fireEvent.change(editor, { target: { value: 'Правка первого сообщения' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.click(within(screen.getByText(second.text).closest('article')!).getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    expect(editor.value).toBe(second.text);
    fireEvent.change(editor, { target: { value: 'Продолжение правки второго сообщения' } });
    await act(async () => { finish({ ...mine, text: 'Правка первого сообщения' }); });
    expect(editor.value).toBe('Продолжение правки второго сообщения');
    fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ или редактирование' }));
    expect(editor.value).toBe(draft);
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);
    expect(chatApiMock.editMessage).toHaveBeenCalledExactlyOnceWith(mine.id, 'Правка первого сообщения');
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['messenger', 'task'] as const)('keeps later edit text and ignores repeated Enter while the edit is saving: %s', async (host) => {
    const { editor, mine, draft, threadId } = await renderOwnMessageEdit(host);
    let finish: (value: typeof mine) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(async (_id: number, text: string) => ({ ...mine, text }));
    chatApiMock.editMessage.mockImplementationOnce(() => new Promise<typeof mine>((resolve) => { finish = resolve; }));
    fireEvent.change(editor, { target: { value: 'Первая правка' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.editMessage).toHaveBeenCalledWith(mine.id, 'Первая правка');
    fireEvent.change(editor, { target: { value: 'Более новая правка' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ...mine, text: 'Первая правка' }); });
    expect(screen.getByText('Первая правка')).toBeTruthy();
    expect(editor.value).toBe('Более новая правка');
    expect(screen.getByText('Редактирование сообщения')).toBeTruthy();
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(chatApiMock.editMessage).toHaveBeenCalledTimes(2));
    expect(chatApiMock.editMessage).toHaveBeenLastCalledWith(mine.id, 'Более новая правка');
    await waitFor(() => expect(editor.value).toBe(draft));
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps a new composer draft after an edit was cancelled before its acknowledgement', async () => {
    const { editor, mine } = await renderOwnMessageEdit();
    let finish: (value: typeof mine) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(() => new Promise<typeof mine>((resolve) => { finish = resolve; }));
    fireEvent.change(editor, { target: { value: 'Сохранённая правка' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ или редактирование' }));
    fireEvent.change(editor, { target: { value: 'Новый отдельный черновик' } });
    await act(async () => { finish({ ...mine, text: 'Сохранённая правка' }); });
    expect(screen.getByText('Сохранённая правка')).toBeTruthy();
    expect(editor.value).toBe('Новый отдельный черновик');
    expect(screen.queryByText('Редактирование сообщения')).toBeNull();
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Новый отдельный черновик');
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps a reopened edit of the same message even when its text matches the old request', async () => {
    const { editor, mine, draft } = await renderOwnMessageEdit();
    let finish: (value: typeof mine) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(() => new Promise<typeof mine>((resolve) => { finish = resolve; }));
    fireEvent.change(editor, { target: { value: 'Совпадающий текст' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ или редактирование' }));
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать' }));
    fireEvent.change(editor, { target: { value: 'Совпадающий текст' } });
    await act(async () => { finish({ ...mine, text: 'Совпадающий текст' }); });
    expect(editor.value).toBe('Совпадающий текст');
    expect(screen.getByText('Редактирование сообщения')).toBeTruthy();
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe(draft);
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it.each(['messenger', 'task'] as const)('ignores the previous actor edit acknowledgement after logout and another login: %s', async (host) => {
    const { view, editor, mine, draft, threadId } = await renderOwnMessageEdit(host);
    let finish: (value: typeof mine) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(() => new Promise<typeof mine>((resolve) => { finish = resolve; }));
    fireEvent.change(editor, { target: { value: 'Правка прежнего сотрудника' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    authState.userId = null;
    view.rerender(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    expect(screen.queryByPlaceholderText('Напишите сообщение…')).toBeNull();
    const next = { ...mine, authorUserId: 8, authorName: 'Анна', text: 'Сообщение нового сотрудника' };
    chatApiMock.getMessages.mockResolvedValue({ items: [next], hasMore: false });
    sessionStorage.setItem(`payplanner.chatDraft.v1.8.${threadId}`, 'Личный черновик Анны');
    authState.userId = 8;
    view.rerender(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText(next.text);
    const nextEditor = screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    expect(nextEditor.value).toBe('Личный черновик Анны');
    fireEvent.change(nextEditor, { target: { value: 'Продолжение черновика Анны' } });
    await act(async () => { finish({ ...mine, text: 'Правка прежнего сотрудника' }); });
    expect(nextEditor.value).toBe('Продолжение черновика Анны');
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.8.${threadId}`)).toBe('Продолжение черновика Анны');
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe(draft);
    expect(screen.getByText(next.text)).toBeTruthy();
    expect(screen.queryByText('Правка прежнего сотрудника')).toBeNull();
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps failed edit input and retries explicitly without creating another message', async () => {
    const { editor, mine, draft } = await renderOwnMessageEdit();
    let reject: (error: Error) => void = () => undefined;
    chatApiMock.editMessage.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    fireEvent.change(editor, { target: { value: 'Не терять после ошибки' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    await act(async () => { reject(new Error('Не удалось сохранить правку')); });
    expect(toastMock.error).toHaveBeenCalledWith('Не удалось сохранить правку');
    expect(editor.value).toBe('Не терять после ошибки');
    expect(screen.getByText('Редактирование сообщения')).toBeTruthy();
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe(draft);
    chatApiMock.editMessage.mockResolvedValue({ ...mine, text: 'Не терять после ошибки' });
    fireEvent.keyDown(editor, { key: 'Enter' });
    await waitFor(() => expect(chatApiMock.editMessage).toHaveBeenCalledTimes(2));
    expect(chatApiMock.editMessage).toHaveBeenLastCalledWith(mine.id, 'Не терять после ошибки');
    await waitFor(() => expect(editor.value).toBe(draft));
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('does not show the previous actor edit failure in the next actor conversation', async () => {
    const { view, editor } = await renderOwnMessageEdit();
    let reject: (error: Error) => void = () => undefined;
    chatApiMock.editMessage.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
    fireEvent.change(editor, { target: { value: 'Правка сотрудника 7' } });
    fireEvent.keyDown(editor, { key: 'Enter' });
    authState.userId = 8;
    sessionStorage.setItem('payplanner.chatDraft.v1.8.12', 'Черновик сотрудника 8');
    view.rerender(<InternalMessenger />);
    const nextEditor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    expect(nextEditor.value).toBe('Черновик сотрудника 8');
    await act(async () => { reject(new Error('Ошибка прежнего сотрудника')); });
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(nextEditor.value).toBe('Черновик сотрудника 8');
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.8.12')).toBe('Черновик сотрудника 8');
    expect(chatApiMock.editMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps reply, text, files and identity while copies wait, including a failed exact retry', async () => {
    chatApiMock.sendMessage.mockImplementationOnce(async (...args) => ({ clientRequestId: args[5], status: 'waiting',
      automaticRecovery: true, description: 'Подготавливаются копии файлов.' }));
    const { container } = render(<InternalMessenger />);
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ответить' }));
    const editor = screen.getByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Проверено @[8]' } });
    const input = container.querySelector('input[type=file]')!;
    const first = new File(['original'], 'proof.txt', { type: 'text/plain', lastModified: 1 });
    fireEvent.change(input, { target: { files: [first] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    expect((await screen.findByRole('status')).textContent).toContain('Подготавливаются копии файлов.');
    expect(screen.getByDisplayValue('Проверено @[8]')).toBeTruthy();
    expect(screen.getByText('proof.txt')).toBeTruthy();
    const key = chatApiMock.sendMessage.mock.calls[0][5];
    expect(chatApiMock.sendMessage.mock.calls[0][3]).toBe(22);
    expect(JSON.parse(sessionStorage.getItem('payplanner.chatSend.v1.7.12')!).managed).toBe(true);
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    const reselected = new File(['original'], 'proof.txt', { type: 'text/plain', lastModified: 2 });
    fireEvent.change(input, { target: { files: [reselected] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(chatApiMock.sendMessage.mock.calls[1][5]).toBe(key);
    expect(JSON.parse(sessionStorage.getItem('payplanner.chatSend.v1.7.12')!).managed).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect(chatApiMock.sendMessage.mock.calls[2][5]).toBe(key);
    expect((editor as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByText('proof.txt')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not erase a new draft or replacement file when the previous send completes late', async () => {
    let finish!: (value: typeof message) => void;
    chatApiMock.sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { container } = render(<InternalMessenger />);
    await screen.findByText('документ');
    const editor = screen.getByPlaceholderText('Напишите сообщение…');
    const input = container.querySelector('input[type=file]')!;
    fireEvent.change(editor, { target: { value: 'Первый текст' } });
    fireEvent.change(input, { target: { files: [new File(['first'], 'first.txt')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
    fireEvent.change(editor, { target: { value: 'Новый текст' } });
    fireEvent.change(input, { target: { files: [new File(['next'], 'next.txt')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ответить' }));
    await act(async () => { finish({ ...message, id: 23, text: 'Первый текст' }); });
    expect(screen.getByDisplayValue('Новый текст')).toBeTruthy();
    expect(screen.getByText('next.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(2));
    expect(chatApiMock.sendMessage.mock.calls[1][3]).toBe(22);
    expect(chatApiMock.sendMessage.mock.calls[1][5]).not.toBe(chatApiMock.sendMessage.mock.calls[0][5]);
  });

  it.each(['messenger', 'task'] as const)('keeps an edited-back draft after a delayed send acknowledgement: %s', async (host) => {
    const threadId = host === 'task' ? 44 : 12;
    if (host === 'task') chatApiMock.openTask.mockResolvedValue({ ...thread, id: threadId, kind: 'task', taskJournalItemId: 101 });
    let finish!: (value: typeof message) => void;
    chatApiMock.sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
    fireEvent.change(editor, { target: { value: 'Новый текст' } });
    fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
    await act(async () => { finish({ ...message, threadId, id: 23, text: 'Текст сообщения' }); });
    expect(editor.value).toBe('Текст сообщения');
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${threadId}`)).toBe('Текст сообщения');
  });

  it('keeps an edited-back draft after a recovered published send', async () => {
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    let finish!: (value: unknown) => void;
    chatApiMock.getSendStatus.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.getSendStatus).toHaveBeenCalledTimes(1));
    const key = chatApiMock.sendMessage.mock.calls[0][5];
    fireEvent.change(editor, { target: { value: 'Новый текст' } });
    fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
    await act(async () => { finish({ clientRequestId: key, status: 'published', automaticRecovery: false,
      description: 'Сообщение отправлено.', message: { ...message, id: 23, authorUserId: 7, text: 'Текст сообщения' } }); });
    expect(editor.value).toBe('Текст сообщения');
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Текст сообщения');
    expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull();
  });

  it.each([false, true])('checks the original send after a stalled request with attachments=%s', async (withAttachment) => {
    const created = { ...message, id: 23, authorUserId: 7, text: 'Отправленное сообщение' };
    let finishLate!: (value: unknown) => void;
    chatApiMock.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    const { container } = render(<InternalMessenger />);
    await screen.findByText('документ');
    const editor = screen.getByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…');
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Отправить' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.change(editor, { target: { value: created.text } });
    if (withAttachment) {
      const file = new File([new Uint8Array(128 * 1024)], 'proof.txt', { type: 'text/plain' });
      fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
    }
    fireEvent.click(send);
    const [, , , , , key, signal] = chatApiMock.sendMessage.mock.calls[0] as [number, string, File[], null, number[], string, AbortSignal];
    if (withAttachment) {
      chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'published', automaticRecovery: false,
        description: 'Сообщение отправлено.', message: created });
    } else {
      chatApiMock.getSendStatus.mockRejectedValue(new ApiHttpFailure(404, 'Отправка не найдена.'));
    }
    chatApiMock.getMessages.mockResolvedValue({ items: [message, created], hasMore: false });
    fireEvent.change(editor, { target: { value: 'Следующий черновик' } });

    await act(async () => { await vi.advanceTimersByTimeAsync((withAttachment ? 121_000 : 30_000) - 1); });
    expect(send.disabled).toBe(true);
    expect(chatApiMock.getSendStatus).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });

    expect(signal.aborted).toBe(true);
    expect(chatApiMock.getSendStatus).toHaveBeenCalledExactlyOnceWith(12, key, expect.any(AbortSignal));
    expect(chatApiMock.sendMessage).toHaveBeenCalledOnce();
    expect(send.disabled).toBe(false);
    expect(editor.value).toBe('Следующий черновик');
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Следующий черновик');
    const marker = sessionStorage.getItem('payplanner.chatSend.v1.7.12');
    if (withAttachment) expect(marker).toBeNull();
    else expect(JSON.parse(marker!).id).toBe(key);
    expect(within(screen.getByLabelText('Сообщения чата')).getByText(created.text)).toBeTruthy();

    await act(async () => { finishLate({ ...created, text: 'Запоздавший ответ' }); });
    expect(screen.queryByText('Запоздавший ответ')).toBeNull();
    expect(editor.value).toBe('Следующий черновик');
  });

  it('keeps an edited-back draft after reopening a pending send', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Текст сообщения');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Текст сообщения', replyToId: null, files: [], draftChanged: true }));
    chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'published', automaticRecovery: false,
      description: 'Сообщение отправлено.', message: { ...message, id: 23, authorUserId: 7, text: 'Текст сообщения' } });
    render(<InternalMessenger />);
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect((screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement).value).toBe('Текст сообщения');
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Текст сообщения');
  });

  it('keeps an edited-back draft if saving the pending marker fails', async () => {
    let finish!: (value: typeof message) => void;
    chatApiMock.sendMessage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
    const originalSet = Storage.prototype.setItem;
    const failure = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (name === 'payplanner.chatSend.v1.7.12') throw new DOMException('quota', 'QuotaExceededError');
      originalSet.call(this, name, value);
    });
    try {
      fireEvent.change(editor, { target: { value: 'Новый текст' } });
      fireEvent.change(editor, { target: { value: 'Текст сообщения' } });
      await act(async () => { finish({ ...message, id: 23, text: 'Текст сообщения' }); });
      expect(editor.value).toBe('Текст сообщения');
      expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe('Текст сообщения');
    } finally { failure.mockRestore(); }
  });

  it('keeps the draft when the server returns another send identity', async () => {
    chatApiMock.sendMessage.mockResolvedValueOnce({ clientRequestId: '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c',
      status: 'published', message: { ...message, id: 23 }, description: 'Отправлено.' });
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Не терять' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('идентификатор')));
    expect(screen.getByDisplayValue('Не терять')).toBeTruthy();
    expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).not.toBeNull();
  });

  it('continues a saved send after reopening without reselecting files', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Сохранённый текст');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Сохранённый текст',
      replyToId: null, files: [{ name: 'proof.txt', size: 8, lastModified: 1 }], managed: true }));
    chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'paused', automaticRecovery: false,
      description: 'Автоматическая отправка приостановлена.' });
    chatApiMock.resumeSend.mockResolvedValue({ clientRequestId: key, status: 'published', automaticRecovery: false,
      message: { ...message, id: 23, authorUserId: 7 }, description: 'Отправлено.' });
    render(<InternalMessenger />);
    expect(await screen.findByDisplayValue('Сохранённый текст')).toBeTruthy();
    fireEvent.click(await screen.findByText('Продолжить отправку'));
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect((screen.getByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement).value).toBe('');
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    expect(chatApiMock.resumeSend).toHaveBeenCalledWith(12, key, expect.any(AbortSignal));
  });

  it('recovers a lost continuation in the same chat while preserving newer text', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Новый черновик');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Прежнее сообщение',
      replyToId: null, files: [{ name: 'proof.txt', size: 8, lastModified: 1 }], managed: true }));
    chatApiMock.getSendStatus.mockResolvedValueOnce({ clientRequestId: key, status: 'paused', automaticRecovery: false,
      description: 'Отправка приостановлена.' }).mockResolvedValueOnce({ clientRequestId: key, status: 'published',
      automaticRecovery: false, message: { ...message, id: 23, authorUserId: 7, text: 'Прежнее сообщение' }, description: 'Отправлено.' });
    chatApiMock.resumeSend.mockRejectedValueOnce(new TypeError('Connection closed'));
    render(<InternalMessenger />);

    fireEvent.click(await screen.findByRole('button', { name: 'Продолжить отправку' }));
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect(screen.getByDisplayValue('Новый черновик')).toBeTruthy();
    expect(chatApiMock.getSendStatus).toHaveBeenCalledTimes(2);
    expect(chatApiMock.getSendStatus).toHaveBeenLastCalledWith(12, key, expect.any(AbortSignal));
    expect(chatApiMock.resumeSend).toHaveBeenCalledTimes(1);
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });

  it('preserves a changed draft when a saved send publishes during recovery', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Новый текст');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Прежний текст',
      replyToId: null, files: [], managed: true }));
    chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'published', automaticRecovery: false,
      message: { ...message, id: 23, authorUserId: 7 }, description: 'Отправлено.' });
    render(<InternalMessenger />);
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatSend.v1.7.12')).toBeNull());
    expect(screen.getByDisplayValue('Новый текст')).toBeTruthy();
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    expect(chatApiMock.resumeSend).not.toHaveBeenCalled();
  });

  it('restores the frozen reply identity when missing originals must be reselected after reopening', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Сохранённый ответ');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Сохранённый ответ',
      replyToId: 15, files: [{ name: 'proof.txt', size: 8, lastModified: 1 }] }));
    chatApiMock.getSendStatus.mockResolvedValue({ clientRequestId: key, status: 'needsInput', automaticRecovery: false,
      description: 'Нужны исходные файлы.' });
    const { container } = render(<InternalMessenger />);
    expect(await screen.findByText('Ответ на сообщение №15 · сохранённый черновик')).toBeTruthy();
    await screen.findByText('Нужны исходные файлы.');
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['original'], 'proof.txt', { lastModified: 2 })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(12, 'Сохранённый ответ', expect.any(Array), 15, [], key, expect.any(AbortSignal)));
  });

  it('reuses the same send key after a failed response and starts a new key for another draft', async () => {
    chatApiMock.sendMessage.mockRejectedValueOnce(new Error('Связь прервана'));
    const view = render(<InternalMessenger />);
    await screen.findByText('документ');
    const editor = screen.getByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Готово' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    const firstKey = chatApiMock.sendMessage.mock.calls[0][5] as string;
    expect(firstKey).toMatch(/^[0-9a-f-]{36}$/i);
    view.unmount();
    render(<InternalMessenger />);
    expect(await screen.findByDisplayValue('Готово')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(2));
    expect(chatApiMock.sendMessage.mock.calls[1][5]).toBe(firstKey);
    await screen.findByText('Готово');

    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Другое сообщение' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(3));
    expect(chatApiMock.sendMessage.mock.calls[2][5]).not.toBe(firstKey);
  });

  it('shows a newly created conversation when a colleague sends its first message', async () => {
    chatApiMock.getThreads.mockResolvedValueOnce([]).mockResolvedValueOnce([thread]);
    render(<InternalMessenger />);
    expect(await screen.findByText('Чатов здесь пока нет.')).toBeTruthy();

    const refresh = connectionMock.on.mock.calls.find(([event]) => event === 'taskJournalChanged')?.[1];
    expect(refresh).toBeTypeOf('function');
    act(() => { refresh(); });

    expect((await screen.findAllByText('Судебная команда')).length).toBeGreaterThan(0);
    expect(chatApiMock.getThreads.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('finishes the active chat refresh and coalesces further publication events without missing a message', async () => {
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    let finish!: (value: unknown) => void;
    const refreshed = { ...message, id: 23, text: 'Последнее сообщение' };
    chatApiMock.getMessages.mockClear();
    chatApiMock.getMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    chatApiMock.getMessages.mockResolvedValue({ items: [message, refreshed], hasMore: false });

    await act(async () => { handlers.forEach(handler => handler()); });
    const signal = chatApiMock.getMessages.mock.calls[0][1].signal;
    await act(async () => { handlers.forEach(handler => { handler(); handler(); }); });
    expect(signal.aborted).toBe(false);
    expect(chatApiMock.getMessages).toHaveBeenCalledTimes(1);

    await act(async () => { finish({ items: [message], hasMore: false }); });
    expect(await within(screen.getByLabelText('Сообщения чата')).findByText('Последнее сообщение')).toBeTruthy();
    expect(chatApiMock.getMessages).toHaveBeenCalledTimes(2);
  });

  it('does not duplicate a sent message when realtime loads it before the send request returns', async () => {
    const created = { ...message, id: 23, authorUserId: 7, authorName: 'Я', text: 'Готово' };
    let finishSend: (value: typeof created) => void = () => undefined;
    chatApiMock.sendMessage.mockImplementation(() => new Promise((resolve) => { finishSend = resolve; }));
    render(<InternalMessenger />);
    await screen.findByText('документ');

    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Готово' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalled());
    chatApiMock.getMessages.mockResolvedValue({ items: [message, created], hasMore: false });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    expect(await within(screen.getByLabelText('Сообщения чата')).findByText('Готово')).toBeTruthy();

    await act(async () => { finishSend(created); });
    expect(within(screen.getByLabelText('Сообщения чата')).getAllByText('Готово')).toHaveLength(1);
  });

  it('lets an author enable and disable a daily no-reply reminder in the shared chat', async () => {
    const ownMessage = { ...message, authorUserId: 7, authorName: 'Я', noReplyReminderEnabled: false };
    chatApiMock.getMessages.mockResolvedValue({ items: [ownMessage], hasMore: false });
    chatApiMock.setNoReplyReminder.mockResolvedValueOnce({ ...ownMessage, noReplyReminderEnabled: true })
      .mockResolvedValueOnce(ownMessage);
    render(<InternalMessenger />);
    await screen.findByText('документ');
    expect(screen.getByRole('button', { name: 'Действия' }).className).not.toContain('hidden');

    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Напомнить, если нет ответа' }));
    await waitFor(() => expect(chatApiMock.setNoReplyReminder).toHaveBeenCalledWith(22, true));
    expect(await screen.findByText('Напомнить, если нет ответа')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отключить напоминание' }));
    await waitFor(() => expect(chatApiMock.setNoReplyReminder).toHaveBeenCalledWith(22, false));
  });

  const startReply = async (text: string) => {
    await screen.findByText('документ');
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ответить' }));
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: text } });
  };

  it.each(['messenger', 'task'] as const)('restores the unsent reply target with its draft and clears both on success: %s', async host => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, kind: 'task', taskJournalItemId: 101 });
    const open = () => render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    const first = open();
    await startReply('Уточню срок');
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
    first.unmount();

    const second = open();
    await screen.findByDisplayValue('Уточню срок');
    expect(screen.getByText('Ответ на сообщение №22 · сохранённый черновик')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledExactlyOnceWith(12, 'Уточню срок', [], 22, [], expect.any(String), expect.any(AbortSignal)));
    await waitFor(() => expect(screen.queryByDisplayValue('Уточню срок')).toBeNull());
    second.unmount();
    open();
    await screen.findByText('документ');
    expect(screen.queryByRole('button', { name: 'Отменить ответ или редактирование' })).toBeNull();
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…').value).toBe('');
  });

  it('does not reattach the cancelled reply target of a pending send on reopening', async () => {
    const key = '9914bb8f-e85a-4cc8-a4a1-b6d8eef2cc1c';
    sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Без цитаты');
    sessionStorage.setItem('payplanner.chatSend.v1.7.12', JSON.stringify({ id: key, text: 'Без цитаты', replyToId: 22, files: [] }));
    const first = render(<InternalMessenger />);
    fireEvent.click(await screen.findByRole('button', { name: 'Отменить ответ или редактирование' }));
    first.unmount();
    render(<InternalMessenger />);
    await screen.findByDisplayValue('Без цитаты');
    expect(screen.queryByRole('button', { name: 'Отменить ответ или редактирование' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(12, 'Без цитаты', [], null, [], expect.any(String), expect.any(AbortSignal)));
    expect(chatApiMock.sendMessage.mock.calls[0][5]).not.toBe(key);
  });

  it('keeps the reply target of a new draft when the previous answer is confirmed late', async () => {
    let finish!: (result: unknown) => void;
    chatApiMock.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = render(<InternalMessenger />);
    await startReply('Первый ответ');
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Второй ответ' } });
    await act(async () => { finish({ ...message, id: 23, authorUserId: 7, text: 'Первый ответ' }); });
    first.unmount();
    render(<InternalMessenger />);
    await screen.findByDisplayValue('Второй ответ');
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenLastCalledWith(12, 'Второй ответ', [], 22, [], expect.any(String), expect.any(AbortSignal)));
  });

  it('keeps a full-length draft intact when formatting and mention insertion would exceed the limit', async () => {
    const draft = 'А'.repeat(7999) + 'Я';
    const first = render(<InternalMessenger />);
    await screen.findByText('документ');
    const editor = screen.getByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: draft } });
    fireEvent.click(screen.getByTitle('Маркированный список'));
    fireEvent.click(screen.getByTitle('Курсив'));
    fireEvent.click(screen.getByRole('button', { name: 'Анна' }));
    expect(editor.value).toBe(draft);
    expect(toastMock.error).toHaveBeenCalledTimes(3);
    first.unmount();
    render(<InternalMessenger />);
    expect((await screen.findByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…')).value).toBe(draft);
  });

  it('keeps an unfinished message in this tab across a chat remount and clears it after sending', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101 });
    const first = render(<TaskChatPanel taskId={101} />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…');
    fireEvent.change(editor, { target: { value: 'Важный незаконченный текст' } });
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.44')).toBe('Важный незаконченный текст');
    first.unmount();

    render(<TaskChatPanel taskId={101} />);
    expect(await screen.findByDisplayValue('Важный незаконченный текст')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.44')).toBeNull());
  });

  it.each(['messenger', 'task'] as const)('keeps a multiline draft and cursor during a chat update: %s', async (host) => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101 });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    const draft = Array.from({ length: 18 }, (_, index) => `Длинная строка ${index} для проверки ввода и прокрутки`).join('\n');
    expect(editor.rows).toBeGreaterThanOrEqual(3);
    fireEvent.change(editor, { target: { value: draft } });
    editor.focus();
    editor.setSelectionRange(27, 27);
    editor.scrollTop = 65;
    chatApiMock.getMessages.mockResolvedValue({ items: [message, { ...message, id: 23, text: 'Новое событие' }], hasMore: false });
    const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { handlers.forEach((handler) => handler()); });
    await screen.findByText('Новое событие');
    expect(editor.value).toBe(draft);
    expect(editor.selectionStart).toBe(27);
    expect(editor.selectionEnd).toBe(27);
    expect(editor.scrollTop).toBe(65);
    expect(sessionStorage.getItem(`payplanner.chatDraft.v1.7.${host === 'task' ? 44 : 12}`)).toBe(draft);
  });

  it('keeps the reading position and draft when a realtime message arrives', async () => {
    render(<InternalMessenger />);
    expect(await screen.findByText('документ')).toBeTruthy();
    const conversation = screen.getByLabelText('Сообщения чата');
    let scrollHeight = 1000;
    Object.defineProperty(conversation, 'scrollHeight', { configurable: true, get: () => scrollHeight });
    Object.defineProperty(conversation, 'clientHeight', { configurable: true, get: () => 400 });
    conversation.scrollTop = 300;
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Пишу ответ' } });
    scrollHeight = 1200;
    chatApiMock.getMessages.mockResolvedValue({ items: [message, { ...message, id: 23, text: 'Новое сообщение' }], hasMore: false });
    const realtimeHandlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    expect(realtimeHandlers.length).toBeGreaterThanOrEqual(2);
    await act(async () => { realtimeHandlers.forEach((handler) => handler()); });
    expect(await screen.findByText('Новое сообщение')).toBeTruthy();
    expect(conversation.scrollTop).toBe(300);
    expect(screen.getByDisplayValue('Пишу ответ')).toBeTruthy();
  });

  it('copies the source message into task description and lets the author enter a short title', async () => {
    chatApiMock.createTask.mockResolvedValue({ ...message, id: 24, kind: 'taskLink', text: 'Создана задача' });
    render(<InternalMessenger />);
    expect(await screen.findByText('документ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Описание') as HTMLTextAreaElement).value).toBe(message.text);
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Проверить документ' } });
    fireEvent.change(screen.getByLabelText('Срок'), { target: { value: '2027-01-01T11:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    await waitFor(() => expect(chatApiMock.createTask).toHaveBeenCalledWith(22, expect.objectContaining({
      title: 'Проверить документ', description: message.text,
    })));
  });

  it('hides task creation from messages when the user cannot create tasks', async () => {
    permissionState.canCreateTasks = false;
    render(<InternalMessenger />);

    expect(await screen.findByText('документ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Действия' }));
    expect(screen.queryByRole('button', { name: 'Создать задачу' })).toBeNull();
  });

  it('opens the task chat through the same protected API', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101', lastReadMessageId: 20, firstUnreadMessageId: 22 });
    chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false, nextBeforeId: null });

    render(<TaskChatPanel taskId={101} />);

    expect(await screen.findByText('Задача №101')).toBeTruthy();
    expect(chatApiMock.openTask).toHaveBeenCalledWith(101, expect.any(AbortSignal));
    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledWith(44, expect.objectContaining({ afterId: 21 })));
  });

  describe('MSG-01 task message from a case', () => {
    const task = { ...thread, id: 44, kind: 'task', taskJournalItemId: 101, firstUnreadMessageId: 5 };
    const target = { ...message, threadId: 44, text: 'Выбранный фрагмент' };
    const latest = { ...target, id: 62, text: 'Последнее сообщение' };
    const located = { name: 'Сообщение из переписки дела' };
    const unavailable = 'Выбранное сообщение недоступно. Показана доступная переписка.';
    const realtime = async () => {
      const handler = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').at(-1)?.[1];
      expect(handler).toBeTypeOf('function');
      await act(async () => { handler(); });
    };

    beforeEach(() => { chatApiMock.openTask.mockResolvedValue(task); });

    it('focuses the exact message ahead of unread, preserves both cursors and waits for an explicit jump before marking read', async () => {
      const older = { ...target, id: 21, text: 'Предыдущее сообщение' };
      const newer = { ...target, id: 23, text: 'Следующее сообщение' };
      chatApiMock.getMessages
        .mockResolvedValueOnce({ items: [target], hasMore: true, hasNewer: true, historyVisibilityRevision: 0 })
        .mockResolvedValueOnce({ items: [older], hasMore: false, historyVisibilityRevision: 0 })
        .mockResolvedValueOnce({ items: [newer], hasMore: true, hasNewer: false, historyVisibilityRevision: 0 })
        .mockResolvedValueOnce({ items: [latest], hasMore: true, historyVisibilityRevision: 0 });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      const article = await screen.findByRole('article', located);
      expect(article.getAttribute('data-message-id')).toBe('22');
      expect(document.activeElement).toBe(article);
      expect(chatApiMock.getMessages).toHaveBeenCalledExactlyOnceWith(44, expect.objectContaining({ afterId: 21 }));
      fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));
      await screen.findByText(older.text);
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(44, expect.objectContaining({ beforeId: 22, afterId: undefined }));
      fireEvent.click(screen.getByRole('button', { name: 'Показать более новые' }));
      await screen.findByText(newer.text);
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(44, expect.objectContaining({ beforeId: undefined, afterId: 22 }));
      await realtime();
      expect(chatApiMock.getHistoryVisibility).toHaveBeenCalledWith(44);
      expect(chatApiMock.getMessages).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('article', located)).toBe(article);
      expect(screen.getByText(older.text)).toBeTruthy();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'К последним сообщениям' }));
      await screen.findByText(latest.text);
      expect(screen.queryByRole('article', located)).toBeNull();
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(44, expect.objectContaining({ afterId: undefined }));
      await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledWith(44, latest.id, expect.any(AbortSignal)));
    });

    it.each(['missing', 'deleted', 'hidden', 'foreign'])('only shows normal visible history when the target is %s', async state => {
      const rejected = { ...target, id: state === 'missing' ? 23 : 22, threadId: state === 'foreign' ? 99 : 44,
        deletedAt: state === 'deleted' ? '2026-09-22T10:00:00Z' : null };
      const visibility = { historyVisibilityRevision: 2, historyHiddenThroughMessageId: state === 'hidden' ? 22 : null };
      chatApiMock.getMessages
        .mockResolvedValueOnce({ items: [rejected], hasMore: true, ...visibility })
        .mockResolvedValueOnce({ items: [latest], hasMore: false, ...visibility });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      await screen.findByText(unavailable);
      expect(screen.getByText(latest.text)).toBeTruthy();
      expect(screen.queryByText(target.text)).toBeNull();
      expect(screen.queryByRole('article', located)).toBeNull();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      expect(chatApiMock.getMessages).toHaveBeenCalledTimes(2);
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(44, expect.objectContaining({ afterId: undefined }));
    });

    it('retries the requested first message with cursor zero and a fresh signal after a temporary failure', async () => {
      chatApiMock.getMessages.mockRejectedValueOnce(new TypeError('Чат не отвечает'))
        .mockResolvedValueOnce({ items: [{ ...target, id: 1 }], hasMore: false });
      render(<TaskChatPanel taskId={101} initialMessageId={1} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку сообщений' }));
      await screen.findByRole('article', located);
      expect(chatApiMock.getMessages.mock.calls.map(([, params]) => params.afterId)).toEqual([0, 0]);
      expect(chatApiMock.getMessages.mock.calls[1][1].signal).not.toBe(chatApiMock.getMessages.mock.calls[0][1].signal);
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
    });

    it('rejects an earlier visibility revision on fallback without publishing either response', async () => {
      chatApiMock.getMessages.mockResolvedValueOnce({ items: [], hasMore: false, historyVisibilityRevision: 6 })
        .mockResolvedValueOnce({ items: [target], hasMore: false, historyVisibilityRevision: 5 });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      await screen.findByRole('button', { name: 'Повторить загрузку сообщений' });
      expect(screen.queryByText(target.text)).toBeNull();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
    });

    it.each([401, 403])('hides the conversation on HTTP %s during fallback and rechecks the requested target', async status => {
      chatApiMock.getMessages.mockResolvedValueOnce({ items: [latest], hasMore: false })
        .mockRejectedValueOnce(new ApiHttpFailure(status, 'Нет доступа'))
        .mockResolvedValueOnce({ items: [target], hasMore: false });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      await screen.findByText('Доступ к чату закрыт.');
      expect(screen.queryByText(latest.text)).toBeNull();
      expect(screen.queryByPlaceholderText('Напишите сообщение…')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Проверить доступ' }));
      const restored = await screen.findByRole('article', located);
      expect(document.activeElement).toBe(restored);
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(44, expect.objectContaining({ afterId: 21 }));
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
    });

    it('drops a previous page and a late prepend when realtime reports a new visibility revision', async () => {
      let finish!: (page: unknown) => void;
      const hidden = { items: [latest], hasMore: false, historyVisibilityRevision: 2, historyHiddenThroughMessageId: 22 };
      chatApiMock.getMessages
        .mockResolvedValueOnce({ items: [target], hasMore: true, historyVisibilityRevision: 1 })
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValue(hidden);
      chatApiMock.getHistoryVisibility.mockResolvedValue({ hiddenThroughMessageId: 22, revision: 2, latestMessageId: 62 });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      await screen.findByRole('article', located);
      fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));
      const earlier = chatApiMock.getMessages.mock.calls[1][1].signal as AbortSignal;
      await realtime();
      await screen.findByText(unavailable);
      expect(earlier.aborted).toBe(true);
      await act(async () => { finish({ items: [{ ...target, id: 21 }], hasMore: false, historyVisibilityRevision: 1 }); });
      expect(screen.queryByText(target.text)).toBeNull();
      expect(screen.getByText(latest.text)).toBeTruthy();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
    });

    it.each(['task', 'actor', 'message'])('cancels the pending lookup after changing %s and ignores its late result', async change => {
      let finish!: (page: unknown) => void;
      chatApiMock.getMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const view = render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledTimes(1));
      const first = chatApiMock.getMessages.mock.calls[0][1].signal as AbortSignal;
      const taskId = change === 'task' ? 102 : 101;
      const threadId = change === 'task' ? 45 : 44;
      if (change === 'actor') authState.userId = 8;
      chatApiMock.openTask.mockResolvedValue({ ...task, taskJournalItemId: taskId, id: threadId });
      chatApiMock.getMessages.mockResolvedValueOnce({ items: [{ ...latest, threadId }], hasMore: false });
      view.rerender(<TaskChatPanel taskId={taskId} initialMessageId={62} />);
      await screen.findByText(latest.text);
      expect(first.aborted).toBe(true);
      expect(chatApiMock.openTask).toHaveBeenCalledTimes(change === 'message' ? 1 : 2);
      expect(chatApiMock.getMessages).toHaveBeenCalledTimes(2);
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(threadId, expect.objectContaining({ afterId: 61 }));
      await act(async () => { finish({ items: [target], hasMore: false }); });
      expect(screen.queryByText(target.text)).toBeNull();
      expect(screen.getByRole('article', located).getAttribute('data-message-id')).toBe('62');
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
    });

    it('does not read messages if the opened chat belongs to a different task', async () => {
      chatApiMock.openTask.mockResolvedValue({ ...task, taskJournalItemId: 202 });
      render(<TaskChatPanel taskId={101} initialMessageId={22} />);
      expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подтвердить чат задачи.');
      expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    });
  });

  it('shows task chat participants and resolves stored mention IDs to names', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    chatApiMock.getMessages.mockResolvedValue({
      items: [{ ...message, threadId: 44, text: 'Посмотрите @[8] и @8, пожалуйста', mentionUserIds: [8] }],
      hasMore: false,
      nextBeforeId: 22,
    });

    render(<TaskChatPanel taskId={101} />);

    expect(await screen.findByText('Чат задачи · Участники: Анна')).toBeTruthy();
    expect((await screen.findAllByText('@Анна')).length).toBe(2);
    expect(screen.queryByText('@[8]')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '@Анна' })[0]);
    const profile = screen.getByRole('dialog', { name: 'Профиль: Анна' });
    expect(within(profile).getByText('anna@example.test')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Профиль: Анна' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '@Анна' })[1]);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Профиль: Анна' })).getByRole('button', { name: 'Закрыть профиль' }));
    expect(screen.queryByRole('dialog', { name: 'Профиль: Анна' })).toBeNull();
  });

  it('does not open a profile for a mention whose user is unavailable', async () => {
    chatApiMock.getMessages.mockResolvedValue({
      items: [{ ...message, text: 'Проверьте @[999]' }],
      hasMore: false,
    });
    render(<InternalMessenger />);

    expect(await screen.findByText('@участник #999')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '@участник #999' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: /Профиль:/ })).toBeNull();
  });

  it('renders bulleted and numbered lists with inline formatting without interpreting HTML', async () => {
    chatApiMock.getMessages.mockResolvedValue({
      items: [{ ...message, text: 'План:\n- Проверить **иск**\n- Написать @[8]\n1. Подготовить *отзыв*\n2. Изучить `акт`\n<script>не код</script>' }],
      hasMore: false,
    });
    const { container } = render(<InternalMessenger />);

    expect(await screen.findByText('План:')).toBeTruthy();
    expect([...container.querySelectorAll('ul.list-disc li')].map((item) => item.textContent)).toEqual([
      'Проверить иск',
      'Написать @Анна',
    ]);
    expect([...container.querySelectorAll('ol.list-decimal li')].map((item) => item.textContent)).toEqual([
      'Подготовить отзыв',
      'Изучить акт',
    ]);
    expect(screen.getByText('иск').tagName).toBe('STRONG');
    expect(screen.getByText('отзыв').tagName).toBe('EM');
    expect(screen.getByText('акт').tagName).toBe('CODE');
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText('<script>не код</script>')).toBeTruthy();
  });

  it('preserves an intentional gap in numbered list items', async () => {
    chatApiMock.getMessages.mockResolvedValue({
      items: [{ ...message, text: '1. Первый шаг\n3. Третий шаг' }],
      hasMore: false,
    });
    const { container } = render(<InternalMessenger />);

    expect(await screen.findByText('Первый шаг')).toBeTruthy();
    expect([...container.querySelectorAll<HTMLOListElement>('ol.list-decimal')].map((list) => list.start)).toEqual([1, 3]);
  });

  it('adds list markers at the current line and keeps toolbar edits in the chat draft', async () => {
    render(<InternalMessenger />);
    const editor = await screen.findByPlaceholderText('Напишите сообщение…') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Первая строка\nВторая' } });
    editor.setSelectionRange('Первая строка\n'.length, 'Первая строка\n'.length);
    fireEvent.click(screen.getByTitle('Маркированный список'));
    expect(editor.value).toBe('Первая строка\n- Вторая');

    fireEvent.click(screen.getByTitle('Жирный'));
    expect(editor.value).toContain('**');
    editor.setSelectionRange(0, 0);
    fireEvent.click(screen.getByTitle('Нумерованный список'));
    expect(editor.value.startsWith('1. Первая строка')).toBe(true);
    const savedDrafts = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.getItem(sessionStorage.key(index)!));
    expect(savedDrafts).toContain(editor.value);
  });

  it('links task references and the task chat title to the task card', async () => {
    const onOpenTask = vi.fn();
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, kind: 'task', taskJournalItemId: 101, name: 'Сверка по делу' }]);
    chatApiMock.getMessages.mockResolvedValue({ items: [{ ...message, text: 'Проверьте задачу №102 и #103' }], hasMore: false });
    render(<InternalMessenger onOpenTask={onOpenTask} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Открыть задачу' }));
    fireEvent.click(screen.getByRole('button', { name: '№102' }));
    fireEvent.click(screen.getByRole('button', { name: '#103' }));
    expect(onOpenTask.mock.calls).toEqual([[101], [102], [103]]);
  });

  it('shows unread markers by chat type and archives without deleting the colleague conversation', async () => {
    chatApiMock.getThreads.mockResolvedValue([
      thread,
      { ...thread, id: 13, kind: 'task', name: 'Задача №13', unreadCount: 2 },
      { ...thread, id: 14, kind: 'direct', name: 'Личный диалог', isArchived: true, unreadCount: 3 },
    ]);
    render(<InternalMessenger />);

    expect(await screen.findByRole('button', { name: 'Задачи2 непрочитанных' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Архив3 непрочитанных' }));
    expect(screen.getByText('Личный диалог')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Все3 непрочитанных' }));
    fireEvent.click(screen.getByRole('button', { name: 'Действия с чатом Судебная команда' }));
    fireEvent.click(screen.getByRole('button', { name: 'В архив' }));
    await waitFor(() => expect(chatApiMock.setPersonalState).toHaveBeenCalledWith(12, 'archived'));
  });

  it('allows the task owner to invite a chat guest without changing task participants', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    chatApiMock.getPeople.mockResolvedValue([
      { id: 7, name: 'Постановщик', email: 'author@example.test' },
      { id: 8, name: 'Участник задачи', email: 'member@example.test' },
      { id: 9, name: 'Бухгалтер', email: 'accountant@example.test' },
    ]);
    render(<TaskChatPanel taskId={101} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Участники чата' }));
    const memberCheckbox = screen.getByRole('checkbox', { name: /Участник задачи/ });
    expect((memberCheckbox as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Бухгалтер/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить участников' }));
    await waitFor(() => expect(chatApiMock.updateTaskGuests).toHaveBeenCalledWith(44, [9]));
  });

  it('does not mark filtered search results as read and restores the conversation on closing search', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    render(<TaskChatPanel taskId={101} />);

    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledWith(44, 22, expect.any(AbortSignal)));
    chatApiMock.markRead.mockClear();
    chatApiMock.getMessages.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    fireEvent.change(screen.getByPlaceholderText('Текст сообщения'), { target: { value: 'документ' } });
    expect(chatApiMock.getMessages).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledWith(44, expect.objectContaining({ search: 'документ' })));
    expect(chatApiMock.markRead).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledWith(44, expect.not.objectContaining({ search: 'документ' })));
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText('Текст сообщения')).toBeNull();
  });

  it.each(['messenger', 'task'] as const)('retries a timed-out read marker on the next scroll: %s', async (host) => {
    let finish!: () => void;
    chatApiMock.markRead.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await act(async () => {});
    expect(chatApiMock.markRead).toHaveBeenCalledOnce();
    const firstSignal = chatApiMock.markRead.mock.calls[0][2] as AbortSignal;
    const messages = screen.getByLabelText('Сообщения чата');
    fireEvent.scroll(messages);
    expect(chatApiMock.markRead).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(firstSignal.aborted).toBe(true);
    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Не удалось подтвердить отметку'));
    await act(async () => { fireEvent.scroll(messages); });
    expect(chatApiMock.markRead).toHaveBeenCalledTimes(2);
    expect(chatApiMock.markRead).toHaveBeenLastCalledWith(host === 'task' ? 44 : 12, 22, expect.any(AbortSignal));
    await act(async () => { finish(); });
    expect(chatApiMock.markRead).toHaveBeenCalledTimes(2);
  });

  it('hides the open conversation when the mark-read request loses access', async () => {
    chatApiMock.markRead.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ закрыт'));
    render(<InternalMessenger />);
    expect(await screen.findByRole('button', { name: 'Проверить доступ' })).toBeTruthy();
    expect(screen.queryByText('документ')).toBeNull();
    fireEvent(window, new Event('online'));
    expect(chatApiMock.markRead).toHaveBeenCalledOnce();
  });

  it.each(['messenger', 'task'] as const)('retries a failed read marker on the next scroll: %s', async (host) => {
    chatApiMock.markRead.mockRejectedValueOnce(new Error('Сеть недоступна'));
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    fireEvent.scroll(screen.getByLabelText('Сообщения чата'));
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledTimes(2));
    expect(chatApiMock.markRead).toHaveBeenLastCalledWith(host === 'task' ? 44 : 12, 22, expect.any(AbortSignal));
  });

  it.each(['messenger', 'task'] as const)('retries a failed read marker when network returns: %s', async (host) => {
    chatApiMock.markRead.mockRejectedValueOnce(new Error('Сеть недоступна'));
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledTimes(2));
    expect(chatApiMock.markRead).toHaveBeenLastCalledWith(host === 'task' ? 44 : 12, 22, expect.any(AbortSignal));
  });

  it('does not retry a read marker on reconnect while viewing older messages', async () => {
    chatApiMock.markRead.mockRejectedValueOnce(new Error('Сеть недоступна'));
    render(<InternalMessenger />);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    const conversation = screen.getByLabelText('Сообщения чата');
    Object.defineProperty(conversation, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(conversation, 'clientHeight', { configurable: true, value: 300 });
    conversation.scrollTop = 100;
    fireEvent(window, new Event('online'));
    expect(chatApiMock.markRead).toHaveBeenCalledTimes(1);
  });

  it('waits for the chat tab to become visible before retrying after reconnect', async () => {
    chatApiMock.markRead.mockRejectedValueOnce(new Error('Сеть недоступна'));
    render(<InternalMessenger />);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      fireEvent(window, new Event('online'));
      expect(chatApiMock.markRead).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledTimes(2));
    } finally {
      visibility.mockRestore();
    }
  });

  it.each(['messenger', 'task'] as const)('does not mark messages read while the chat tab is hidden: %s', async (host) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      expect(await screen.findByText('документ')).toBeTruthy();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledWith(host === 'task' ? 44 : 12, 22, expect.any(AbortSignal)));
    } finally {
      visibility.mockRestore();
    }
  });

  it('keeps a new message unread when realtime refresh occurs in a hidden tab', async () => {
    render(<InternalMessenger />);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledWith(12, 22, expect.any(AbortSignal)));
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      visibility.mockReturnValue('hidden');
      chatApiMock.getMessages.mockResolvedValue({ items: [message, { ...message, id: 23, text: 'Новое фоновое сообщение' }], hasMore: false });
      const handlers = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
      await act(async () => { handlers.forEach((handler) => handler()); });
      expect(await screen.findByText('Новое фоновое сообщение')).toBeTruthy();
      expect(chatApiMock.markRead).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(chatApiMock.markRead).toHaveBeenLastCalledWith(12, 23, expect.any(AbortSignal)));
    } finally {
      visibility.mockRestore();
    }
  });

  it.each(['messenger', 'task'] as const)('marks the last message only when it enters the viewport: %s', async (host) => {
    let notify!: IntersectionObserverCallback;
    const observed: Element[] = [];
    class Observer {
      constructor(callback: IntersectionObserverCallback) { notify = callback; }
      observe(target: Element) { observed.push(target); }
      disconnect() { /* Test observer has no external resources. */ }
      unobserve() { /* Not needed in this scenario. */ }
    }
    vi.stubGlobal('IntersectionObserver', Observer);
    try {
      chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
      render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
      expect(await screen.findByText('документ')).toBeTruthy();
      await waitFor(() => expect(observed.length).toBeGreaterThan(0));
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      await act(async () => notify([{ target: observed.at(-1)!, isIntersecting: false, intersectionRatio: 0 } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      await act(async () => notify([{ target: observed.at(-1)!, isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], {} as IntersectionObserver));
      await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledWith(host === 'task' ? 44 : 12, 22, expect.any(AbortSignal)));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores a late read-marker failure after the account changes', async () => {
    let failOld!: (error: Error) => void;
    chatApiMock.markRead.mockImplementationOnce(() => new Promise((_resolve, reject) => { failOld = reject; }));
    const view = render(<InternalMessenger />);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledTimes(1));
    authState.userId = 8;
    view.rerender(<InternalMessenger />);
    await screen.findByPlaceholderText('Напишите сообщение…');
    await act(async () => failOld(new Error('Ошибка прошлого сотрудника')));
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it('opens a long unread conversation at the first unread page without marking the latest page read', async () => {
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, lastReadMessageId: 4, firstUnreadMessageId: 5, unreadCount: 56 }]);
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [{ ...message, id: 5, text: 'Первое непрочитанное' }], hasMore: true, hasNewer: true });
    render(<InternalMessenger />);

    expect(await screen.findByText('Первое непрочитанное')).toBeTruthy();
    expect(chatApiMock.getMessages).toHaveBeenCalledWith(12, expect.objectContaining({ afterId: 4 }));
    expect(await screen.findByRole('button', { name: 'Показать более новые' })).toBeTruthy();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Ответ из середины истории' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledWith(12, 'Ответ из середины истории', [], null, [], expect.any(String), expect.any(AbortSignal)));
    expect(screen.queryByText('Готово')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Показать более новые' }));
    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledWith(12, expect.objectContaining({ afterId: 5 })));
  });

  it('offers a jump to the latest messages while reading earlier ones', async () => {
    render(<InternalMessenger />);
    expect(await screen.findByText('документ')).toBeTruthy();
    const conversation = screen.getByLabelText('Сообщения чата');
    Object.defineProperty(conversation, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(conversation, 'clientHeight', { configurable: true, get: () => 300 });
    conversation.scrollTop = 100;
    fireEvent.scroll(conversation);
    fireEvent.click(screen.getByRole('button', { name: 'К последним сообщениям' }));
    expect(conversation.scrollTop).toBe(1000);
  });

  describe('MSG-02 draft replies and older messages', () => {
    function mount(kind: 'general' | 'task') {
      chatApiMock.getThreads.mockResolvedValue([{ ...thread, unreadCount: 0, lastReadMessageId: 61 }]);
      chatApiMock.openTask.mockResolvedValue({ ...thread, kind: 'task', taskJournalItemId: 101, unreadCount: 0, lastReadMessageId: 61 });
      return render(kind === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    }

    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({
      ...message, id: from + i, text: 'Строка ' + (from + i),
    }));

    const notify = async () => {
      const updates = connectionMock.on.mock.calls.filter(([name]) => name === 'taskJournalChanged');
      expect(updates.length).toBeGreaterThan(0);
      await act(async () => { updates.at(-1)![1](); });
    };

    it.each(['general', 'task'] as const)('restores an unsent reply in %s and clears the target after send', async kind => {
      const first = mount(kind);
      fireEvent.click(await screen.findByRole('button', { name: 'Действия' }));
      fireEvent.click(screen.getByRole('button', { name: 'Ответить' }));
      fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Черновик до отправки' } });
      first.unmount();
      expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12.reply')).not.toContain(message.text);
      mount(kind);
      expect(await screen.findByText(/Ответ на сообщение №22/)).toBeTruthy();
      expect(screen.getByDisplayValue('Черновик до отправки')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
      await waitFor(() => expect(chatApiMock.sendMessage).toHaveBeenCalledTimes(1));
      expect(chatApiMock.sendMessage.mock.calls[0][3]).toBe(22);
      await waitFor(() => expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12.reply')).toBeNull());
    });

    it.each(['cancel', 'change', 'clear', 'hide'] as const)('does not carry the old reply across %s', async action => {
      const visibility = { historyVisibilityRevision: 0, historyHiddenThroughMessageId: null };
      chatApiMock.getMessages.mockResolvedValue({ ...visibility, items: [message], hasMore: false });
      const view = mount('general');
      fireEvent.click(await screen.findByRole('button', { name: 'Действия' }));
      fireEvent.click(screen.getByRole('button', { name: 'Ответить' }));
      const editor = screen.getByPlaceholderText('Напишите сообщение…');
      fireEvent.change(editor, { target: { value: 'Текст' } });
      if (action === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ или редактирование' }));
      if (action === 'clear') fireEvent.change(editor, { target: { value: '' } });
      if (action === 'hide') {
        chatApiMock.getMessages.mockResolvedValue({ items: [], hasMore: false, historyVisibilityRevision: 1, historyHiddenThroughMessageId: 22 });
        await notify();
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Отменить ответ или редактирование' })).toBeNull());
      }
      view.unmount();
      if (action === 'change') sessionStorage.setItem('payplanner.chatDraft.v1.7.12', 'Другой текст');
      mount('general');
      expect(await screen.findByPlaceholderText('Напишите сообщение…')).toHaveProperty('value',
        action === 'clear' ? '' : action === 'change' ? 'Другой текст' : 'Текст');
      expect(screen.queryByText(/Ответ на сообщение №22/)).toBeNull();
      expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12.reply')).toBeNull();
    });

    it('keeps the draft text without a target hidden before reopening the chat', async () => {
      const key = 'payplanner.chatDraft.v1.7.12';
      sessionStorage.setItem(key, 'Ответ');
      sessionStorage.setItem(key + '.reply', JSON.stringify({ text: 'Ответ', id: 22 }));
      chatApiMock.getMessages.mockResolvedValue({ items: rows(23, 24), hasMore: false,
        historyHiddenThroughMessageId: 22, historyVisibilityRevision: 5 });
      mount('general');
      await screen.findByText('Строка 23');
      expect(screen.getByDisplayValue('Ответ')).toBeTruthy();
      expect(screen.queryByText(/Ответ на сообщение №22/)).toBeNull();
      expect(sessionStorage.getItem(key + '.reply')).toBeNull();
    });

    it('does not bridge a gap when more than a page arrives while reading', async () => {
      const visibility = { historyVisibilityRevision: 0, historyHiddenThroughMessageId: null };
      chatApiMock.getMessages.mockResolvedValueOnce({ ...visibility, items: rows(1, 50), hasMore: false });
      mount('general');
      await screen.findByText('Строка 1');
      chatApiMock.getMessages.mockResolvedValue({ ...visibility, items: rows(52, 101), hasMore: true });
      await notify();
      const next = await screen.findByRole('button', { name: 'Показать более новые' });
      expect(screen.getByText('Строка 1')).toBeTruthy();
      expect(screen.queryByText('Строка 101')).toBeNull();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      chatApiMock.getMessages.mockResolvedValueOnce({ ...visibility, items: rows(51, 100), hasMore: true, hasNewer: true });
      fireEvent.click(next);
      expect(await screen.findByText('Строка 51')).toBeTruthy();
      expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(12, expect.objectContaining({ afterId: 50 }));
    });

    it.each(['general', 'task'] as const)('refreshes the tail without losing the first page, scroll or draft in %s', async kind => {
      const visibility = { historyVisibilityRevision: 0, historyHiddenThroughMessageId: null };
      chatApiMock.getMessages.mockResolvedValueOnce({ ...visibility, items: rows(12, 61), hasMore: true })
        .mockResolvedValueOnce({ ...visibility, items: rows(1, 11), hasMore: false });
      mount(kind);
      fireEvent.click(await screen.findByRole('button', { name: 'Показать более ранние' }));
      await screen.findByText('Строка 1');
      const view = screen.getByLabelText('Сообщения чата');
      Object.defineProperty(view, 'scrollHeight', { configurable: true, value: 1400 });
      Object.defineProperty(view, 'clientHeight', { configurable: true, value: 300 });
      view.scrollTop = 160;
      fireEvent.scroll(view);
      fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: 'Продолжу позже' } });
      const incoming = rows(13, 62);
      incoming[0].text = 'Уточнено';
      chatApiMock.getMessages.mockResolvedValue({ ...visibility, items: incoming, hasMore: true });
      await notify();
      expect(await screen.findByText('Строка 62')).toBeTruthy();
      expect(screen.getByText('Уточнено')).toBeTruthy();
      expect(screen.queryByText('Строка 13')).toBeNull();
      expect(screen.getByText('Строка 1')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Показать более ранние' })).toBeNull();
      expect(view.querySelectorAll('[data-message-id]')).toHaveLength(62);
      expect(view.scrollTop).toBe(160);
      expect(screen.getByDisplayValue('Продолжу позже')).toBeTruthy();
      expect(chatApiMock.markRead).not.toHaveBeenCalled();
      chatApiMock.getMessages.mockResolvedValue({ items: rows(63, 112), hasMore: true,
        historyVisibilityRevision: 1, historyHiddenThroughMessageId: 60 });
      await notify();
      expect(await screen.findByText('Строка 112')).toBeTruthy();
      expect(screen.queryByText('Строка 1')).toBeNull();
      expect(view.querySelectorAll('[data-message-id]')).toHaveLength(50);
    });
  });

  it.each(['general', 'task'] as const)('preserves the reading position when loading a long history in the %s chat', async (kind) => {
    const items = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => ({
      ...message, id: first + index, text: `История ${first + index}`,
    }));
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, unreadCount: 0, lastReadMessageId: 61 }]);
    chatApiMock.openTask.mockResolvedValue({ ...thread, kind: 'task', taskJournalItemId: 101, unreadCount: 0, lastReadMessageId: 61 });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: items(12, 61), hasMore: true });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: items(1, 11), hasMore: false });
    render(kind === 'general' ? <InternalMessenger /> : <TaskChatPanel taskId={101} />);

    await screen.findByText('История 12');
    const conversation = screen.getByLabelText('Сообщения чата');
    Object.defineProperty(conversation, 'scrollHeight', {
      configurable: true,
      get: () => conversation.querySelectorAll('[data-message-id]').length * 20,
    });
    Object.defineProperty(conversation, 'clientHeight', { configurable: true, value: 300 });
    conversation.scrollTop = 100;
    fireEvent.scroll(conversation);
    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));

    await screen.findByText('История 1');
    expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(12, expect.objectContaining({ beforeId: 12 }));
    expect(conversation.querySelectorAll('[data-message-id]')).toHaveLength(61);
    expect(conversation.scrollTop).toBe(320);
    expect(screen.queryByRole('button', { name: 'Показать более ранние' })).toBeNull();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  const historyRows = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) => ({
    ...message, id: first + index, text: `Строка ${first + index}`,
  }));

  const openPagedHistory = async (host: 'messenger' | 'task') => {
    const readThread = { ...thread, unreadCount: 0, lastReadMessageId: 61 };
    chatApiMock.getThreads.mockResolvedValue([readThread]);
    chatApiMock.openTask.mockResolvedValue({ ...readThread, kind: 'task', taskJournalItemId: 101 });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(12, 61), hasMore: true, historyVisibilityRevision: 0 });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(1, 11), hasMore: false, historyVisibilityRevision: 0 });
    const view = render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText('Строка 12');
    const history = screen.getByLabelText('Сообщения чата');
    Object.defineProperty(history, 'scrollHeight', {
      configurable: true, get: () => history.querySelectorAll('[data-message-id]').length * 20,
    });
    Object.defineProperty(history, 'clientHeight', { configurable: true, value: 300 });
    history.scrollTop = 100;
    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));
    await screen.findByText('Строка 1');
    const refresh = connectionMock.on.mock.calls.filter(([event]) => event === 'taskJournalChanged').at(-1)![1];
    return { view, history, refresh };
  };

  it.each(['messenger', 'task'] as const)('keeps the older page and updates an overlapping live page once: %s', async host => {
    const { history, refresh } = await openPagedHistory(host);
    const latest = historyRows(13, 62);
    latest[2].text = 'Исправленная строка';
    chatApiMock.getMessages.mockResolvedValue({ items: latest, hasMore: true, historyVisibilityRevision: 0 });
    await act(async () => { refresh(); });
    expect(history.querySelectorAll('[data-message-id]')).toHaveLength(62);
    expect(screen.getByText('Строка 1')).toBeTruthy();
    expect(screen.getByText('Исправленная строка')).toBeTruthy();
    expect(screen.queryByText('Строка 15')).toBeNull();
    expect(screen.getByText('Строка 62')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Показать более ранние' })).toBeNull();
    expect(history.scrollTop).toBe(320);
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    history.scrollTop = 940;
    fireEvent.scroll(history);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledExactlyOnceWith(12, 62, expect.any(AbortSignal)));
  });

  it.each(['messenger', 'task'] as const)('keeps a gap explicit when the live page no longer overlaps: %s', async host => {
    const { history, refresh } = await openPagedHistory(host);
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(80, 129), hasMore: true, historyVisibilityRevision: 0 });
    await act(async () => { refresh(); });
    expect(screen.getByText('Строка 1')).toBeTruthy();
    expect(screen.queryByText('Строка 129')).toBeNull();
    expect(history.scrollTop).toBe(320);
    history.scrollTop = 920;
    fireEvent.scroll(history);
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(62, 111), hasMore: true, hasNewer: true, historyVisibilityRevision: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Показать более новые' }));
    await screen.findByText('Строка 62');
    expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(12, expect.objectContaining({ afterId: 61 }));
    expect(history.querySelectorAll('[data-message-id]')).toHaveLength(111);
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(80, 129), hasMore: true, historyVisibilityRevision: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'К последним сообщениям' }));
    await screen.findByText('Строка 129');
    expect(history.querySelectorAll('[data-message-id]')).toHaveLength(50);
    await waitFor(() => expect(chatApiMock.markRead).toHaveBeenCalledExactlyOnceWith(12, 129, expect.any(AbortSignal)));
  });

  const rememberReadingPosition = async (host: 'messenger' | 'task') => {
    const { view, history } = await openPagedHistory(host);
    history.scrollTop = 325;
    const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const viewport = this.closest<HTMLElement>('[aria-label="Сообщения чата"]');
      if (!viewport || this === viewport) return new DOMRect(0, 0, 300, 300);
      const firstId = Number(viewport.querySelector<HTMLElement>('[data-message-id]')?.dataset.messageId);
      return new DOMRect(0, (Number(this.dataset.messageId) - firstId) * 20 - viewport.scrollTop, 300, 20);
    });
    onTestFinished(() => { geometry.mockRestore(); });
    fireEvent.scroll(history);
    view.unmount();
    chatApiMock.getMessages.mockClear();
  };

  it.each(['messenger', 'task'] as const)('resumes reading from the visible row with one cursor request: %s', async host => {
    await rememberReadingPosition(host);
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(17, 61), hasMore: true, historyVisibilityRevision: 0 });
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText('Строка 17');
    expect(chatApiMock.getMessages).toHaveBeenCalledExactlyOnceWith(12, expect.objectContaining({ afterId: 16 }));
    expect(screen.getByLabelText('Сообщения чата').scrollTop).toBe(5);
    expect(screen.getByRole('button', { name: 'Показать более ранние' })).toBeTruthy();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  it('gives unread messages priority over the previous reading position', async () => {
    await rememberReadingPosition('messenger');
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, unreadCount: 55, firstUnreadMessageId: 62, lastReadMessageId: 61 }]);
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(62, 111), hasMore: true, hasNewer: true, historyVisibilityRevision: 0 });
    render(<InternalMessenger />);
    await screen.findByText('Строка 62');
    expect(chatApiMock.getMessages).toHaveBeenCalledExactlyOnceWith(12, expect.objectContaining({ afterId: 61 }));
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  it('discards a saved reading position after a history revision and fetches the current page', async () => {
    await rememberReadingPosition('messenger');
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(25, 61), hasMore: false,
      historyVisibilityRevision: 1, historyHiddenThroughMessageId: 24 });
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(25, 62), hasMore: false,
      historyVisibilityRevision: 1, historyHiddenThroughMessageId: 24 });
    render(<InternalMessenger />);
    await screen.findByText('Строка 62');
    expect(chatApiMock.getMessages.mock.calls.map(([, query]) => query.afterId)).toEqual([16, undefined]);
    expect(screen.queryByText('Строка 17')).toBeNull();
  });

  it('does not borrow a reading position from another actor or thread', async () => {
    await rememberReadingPosition('messenger');
    const first = render(<InternalMessenger />);
    await screen.findByText('документ');
    authState.userId = 8;
    first.rerender(<InternalMessenger />);
    await screen.findByText('документ');
    authState.userId = 7;
    chatApiMock.getThreads.mockResolvedValue([{ ...thread, id: 55 }]);
    first.rerender(<InternalMessenger />);
    await screen.findByText('документ');
    expect(chatApiMock.getMessages.mock.calls.map(([id, query]) => [id, query.afterId])).toEqual([
      [12, 16], [12, undefined], [12, undefined], [55, undefined],
    ]);
  });

  it('discards the older page as soon as history visibility changes during a live refresh', async () => {
    const { history, refresh } = await openPagedHistory('messenger');
    chatApiMock.getMessages.mockResolvedValueOnce({ items: historyRows(13, 62), hasMore: true,
      historyVisibilityRevision: 1, historyHiddenThroughMessageId: 10 });
    await act(async () => { refresh(); });
    expect(screen.queryByText('Строка 1')).toBeNull();
    expect(history.querySelectorAll('[data-message-id]')).toHaveLength(50);
    expect(screen.getByRole('button', { name: 'Показать более ранние' })).toBeTruthy();
  });

  it.each(['messenger', 'task'] as const)('returns from a search to the unread cursor without reading its last result: %s', async host => {
    const unread = { ...thread, unreadCount: 56, lastReadMessageId: 4, firstUnreadMessageId: 5 };
    chatApiMock.getThreads.mockResolvedValue([unread]);
    chatApiMock.openTask.mockResolvedValue({ ...unread, kind: 'task', taskJournalItemId: 101 });
    const page = { items: [{ ...message, id: 5, text: 'Начало чтения' }], hasMore: true, hasNewer: true };
    chatApiMock.getMessages.mockResolvedValueOnce(page);
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [{ ...message, id: 60, text: 'Конец поиска' }], hasMore: false });
    let finish!: (page: unknown) => void;
    chatApiMock.getMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(host === 'task' ? <TaskChatPanel taskId={101} /> : <InternalMessenger />);
    await screen.findByText('Начало чтения');
    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    fireEvent.change(screen.getByPlaceholderText('Текст сообщения'), { target: { value: 'Конец' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    await screen.findByText('Конец поиска');
    expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(12, expect.objectContaining({ search: 'Конец', afterId: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    fireEvent(window, new Event('online'));
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
    expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(12, expect.objectContaining({ search: undefined, afterId: 4 }));
    await act(async () => { finish(page); });
    expect(screen.getByText('Начало чтения')).toBeTruthy();
    expect(screen.queryByText('Конец поиска')).toBeNull();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  it('ignores an older conversation response after a search result arrives', async () => {
    chatApiMock.openTask.mockResolvedValue({ ...thread, id: 44, kind: 'task', taskJournalItemId: 101, name: 'Задача №101' });
    let resolveInitial: (value: unknown) => void = () => undefined;
    chatApiMock.getMessages.mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }));
    chatApiMock.getMessages.mockResolvedValue({
      items: [{ ...message, id: 23, text: 'Найдено' }], hasMore: false, nextBeforeId: 23,
    });
    render(<TaskChatPanel taskId={101} />);

    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    fireEvent.change(screen.getByPlaceholderText('Текст сообщения'), { target: { value: 'Найдено' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    expect(await screen.findByText('Найдено')).toBeTruthy();
    expect(chatApiMock.getMessages.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { resolveInitial({ items: [{ ...message, text: 'Старое' }], hasMore: false, nextBeforeId: 22 }); });
    expect(screen.queryByText('Старое')).toBeNull();
    expect(chatApiMock.markRead).not.toHaveBeenCalled();
  });

  it('retries the same earlier page after a timeout and keeps the open history', async () => {
    const older = { ...message, id: 21, text: 'Предыдущее сообщение' };
    let finishPrevious!: (value: unknown) => void;
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [message], hasMore: true });
    chatApiMock.getMessages.mockImplementationOnce(() => new Promise(resolve => { finishPrevious = resolve; }));
    chatApiMock.getMessages.mockResolvedValueOnce({ items: [older], hasMore: false });
    render(<InternalMessenger />);
    await screen.findByText('документ');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(9_999); });
    expect(screen.queryByRole('button', { name: 'Повторить загрузку сообщений' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const [threadId, previous] = chatApiMock.getMessages.mock.calls[1];
    expect(previous.signal.aborted).toBe(true);
    expect(screen.getByText('Чат долго не отвечает.')).toBeTruthy();
    expect(screen.getByText('документ')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку сообщений' })); });
    expect(chatApiMock.getMessages).toHaveBeenLastCalledWith(threadId, { ...previous, signal: expect.any(AbortSignal) });
    expect(chatApiMock.getMessages.mock.calls[2][1].signal).not.toBe(previous.signal);
    expect(screen.getByText(older.text)).toBeTruthy();
    expect(screen.getByText('документ')).toBeTruthy();

    await act(async () => { finishPrevious({ items: [{ ...older, text: 'Запоздавшая история' }], hasMore: false }); });
    expect(screen.queryByText('Запоздавшая история')).toBeNull();
  });

  it('aborts a pending history read when opening a different chat', async () => {
    const next = { ...thread, id: 13, name: 'Другой канал' };
    chatApiMock.getThreads.mockResolvedValue([thread, next]);
    let finishPrevious!: (value: unknown) => void;
    chatApiMock.getMessages.mockImplementationOnce(() => new Promise(resolve => { finishPrevious = resolve; }));
    chatApiMock.getMessages.mockResolvedValue({ items: [{ ...message, threadId: 13, text: 'Другой разговор' }], hasMore: false });
    render(<InternalMessenger />);
    await waitFor(() => expect(chatApiMock.getMessages).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: /^Другой канал/ }));
    await screen.findByText('Другой разговор');
    expect(chatApiMock.getMessages.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { finishPrevious({ items: [message], hasMore: false }); });
    expect(screen.queryByText('документ')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Повторить загрузку сообщений' })).toBeNull();
  });

  it.each([401, 403])('hides the open conversation after HTTP %s and restores the draft when allowed again', async (status) => {
    const attachment = { id: 81, fileName: 'Снимок.png', contentType: 'image/png', size: 16 };
    const restored = { ...message, text: 'Актуальная переписка' };
    let finishOlder!: (value: unknown) => void;
    chatApiMock.getAttachmentBlob.mockImplementation(() => new Promise(() => {}));
    chatApiMock.getMessages
      .mockResolvedValueOnce({ items: [{ ...message, attachments: [attachment] }], hasMore: true })
      .mockImplementationOnce(() => new Promise(resolve => { finishOlder = resolve; }))
      .mockRejectedValueOnce(new ApiHttpFailure(status, 'Доступ запрещён'))
      .mockResolvedValueOnce({ items: [restored], hasMore: false });
    render(<InternalMessenger />);
    await screen.findByText('документ');
    const draft = 'Мой черновик';
    fireEvent.change(screen.getByPlaceholderText('Напишите сообщение…'), { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: 'Показать более ранние' }));
    const earlier = chatApiMock.getMessages.mock.calls[1][1].signal as AbortSignal;
    const image = chatApiMock.getAttachmentBlob.mock.calls[0][1] as AbortSignal;

    const historyRefresh = connectionMock.on.mock.calls
      .filter(([name]) => name === 'taskJournalChanged').map(([, handler]) => handler);
    await act(async () => { historyRefresh.forEach(handler => handler()); });
    expect(screen.getByText('Доступ к чату закрыт.')).toBeTruthy();
    expect(earlier.aborted).toBe(true);
    expect(image.aborted).toBe(true);
    expect(screen.queryByText('документ')).toBeNull();
    expect(screen.queryByPlaceholderText('Напишите сообщение…')).toBeNull();
    expect(sessionStorage.getItem('payplanner.chatDraft.v1.7.12')).toBe(draft);

    await act(async () => { finishOlder({ items: [{ ...message, text: 'Запоздавшая переписка' }], hasMore: false }); });
    expect(screen.queryByText('Запоздавшая переписка')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Проверить доступ' }));
    await screen.findByText(restored.text);
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Напишите сообщение…').value).toBe(draft);
    expect(screen.queryByText('Снимок.png')).toBeNull();
    expect(chatApiMock.sendMessage).not.toHaveBeenCalled();
  });
});
