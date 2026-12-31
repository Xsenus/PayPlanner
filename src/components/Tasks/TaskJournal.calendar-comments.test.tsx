import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TaskJournalComment } from '../../utils/taskJournalStore';
import {
  apiMock, authState, createTask, dialogMock, openNewTaskFormAsGlobalInternal, permissionsState,
  renderJournal, setupTaskJournalTests, toastMock, todayAt,
} from './TaskJournal.test-support';
import { TaskJournal } from './TaskJournal';

const previewName = 'Предпросмотр комментариев в календаре';
const regionName = 'Комментарии в описании события';
const revokeName = 'Отозвать разрешение';
const comment = (changes: Partial<TaskJournalComment> = {}): TaskJournalComment => ({
  id: 501, taskJournalItemId: 101, authorUserId: 7, authorName: 'Автор комментария',
  text: 'Разрешённый комментарий', createdAt: todayAt(12), kind: 'comment',
  isExternalCalendarVisible: true, externalSource: 'crm', ...changes,
});

describe.each(['legacy', 'modern'] as const)('CAL-05 external comments in the %s task card', taskCardWindowMode => {
  setupTaskJournalTests();

  const open = async (task = createTask()) => {
    const journal = await renderJournal([task], { settings: { taskCardWindowMode } });
    fireEvent.click(screen.getByTitle('Просмотр'));
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    expect(apiMock.getTaskCalendarCommentPreview).not.toHaveBeenCalled();
    return { journal, card, show: () => fireEvent.click(card.getByRole('button', { name: previewName })) };
  };

  it('explains visibility, space and revocation for an unchecked draft without calling the preview API', async () => {
    await renderJournal([], { waitForTitle: null, settings: { taskCardWindowMode } });
    await openNewTaskFormAsGlobalInternal();
    const card = within(await screen.findByTestId(`task-${taskCardWindowMode}-card-window`));
    const checkbox = card.getByRole('checkbox', { name: 'Показать комментарий во внешнем календаре' });
    expect(checkbox).toHaveProperty('checked', false);
    const help = document.getElementById(checkbox.getAttribute('aria-describedby')!)?.textContent;
    expect(help).toMatch(/все, у кого есть доступ.*места не хватит.*после отзыва.*синхронизации/i);
    fireEvent.click(checkbox);
    expect(card.queryByRole('button', { name: previewName })).toBeNull();
    expect(apiMock.getTaskCalendarCommentPreview).not.toHaveBeenCalled();
  });

  it('renders only whole entries selected by the server as plain text, with author, time and limit warning', async () => {
    const visible = comment({ text: '<b>Документ</b>\n📎 Готово', authorUserId: 8 });
    apiMock.getTaskJournalComments.mockResolvedValueOnce([
      comment({ id: 502, text: 'Не поместился' }),
      comment({ id: 503, text: 'Только в CRM', isExternalCalendarVisible: false }),
      comment({ id: 504, kind: 'system', text: 'Системная запись' }),
    ]);
    apiMock.getTaskCalendarCommentPreview.mockResolvedValueOnce({ comments: [visible], truncated: true });
    const { card, show } = await open();
    await card.findByText('Не поместился');
    show();
    const section = await card.findByRole('region', { name: regionName });
    expect(apiMock.getTaskCalendarCommentPreview).toHaveBeenCalledExactlyOnceWith(101);
    expect(within(section).getByText('Комментариев в описании события — 1')).toBeTruthy();
    expect(within(section).getByRole('status').textContent).toContain('7000');
    expect(within(section).getByText(visible.authorName)).toBeTruthy();
    expect(section.querySelector('time')?.getAttribute('datetime')).toBe(visible.createdAt);
    expect(section.textContent).toContain(visible.text);
    expect(section.querySelector('b')).toBeNull();
    expect(section.textContent).not.toMatch(/Не поместился|Только в CRM|Системная запись/);
    expect(within(section).queryByRole('button', { name: revokeName })).toBeNull();
    expect(card.getAllByRole('button', { name: revokeName })).toHaveLength(1);
  });

  it('distinguishes a full description from no permissions and clears stale data on failed refresh', async () => {
    apiMock.getTaskCalendarCommentPreview
      .mockResolvedValueOnce({ comments: [comment()], truncated: false })
      .mockRejectedValueOnce(new Error('HTTP 403 - закрытые сведения'))
      .mockResolvedValueOnce({ comments: [comment({ taskJournalItemId: 999, text: 'Чужая задача' })], truncated: false })
      .mockResolvedValueOnce({ comments: [], truncated: true })
      .mockResolvedValueOnce({ comments: [], truncated: false });
    const { card, show } = await open();
    const refresh = () => fireEvent.click(card.getByRole('button', { name: 'Обновить предпросмотр' }));
    show();
    await card.findByText('Разрешённый комментарий');
    refresh();
    await card.findByText(/Не удалось загрузить предпросмотр/);
    expect(card.queryByText('Разрешённый комментарий')).toBeNull();
    expect(card.queryByText(/закрытые сведения/)).toBeNull();
    refresh();
    await card.findByText(/Не удалось проверить состав/);
    expect(card.queryByText('Чужая задача')).toBeNull();
    refresh();
    await card.findByText(/Не все разрешённые комментарии поместились/);
    expect(card.getByText('Комментариев в описании события — 0')).toBeTruthy();
    refresh();
    await card.findByText('Нет комментариев, разрешённых для внешнего календаря.');
    expect(card.queryByText(/Не все разрешённые/)).toBeNull();
    expect(apiMock.revokeTaskCalendarComment).not.toHaveBeenCalled();
  });

  it('lets the author revoke from history without edit or post rights only after explicit confirmation', async () => {
    authState.isAdmin = false;
    permissionsState.taskCanEdit = false;
    permissionsState.taskCanEditOthers = false;
    window.localStorage.setItem('pp.task_journal.filters.v1.user:7', JSON.stringify({
      quickFilter: 'all', viewMode: 'list', periodMode: 'all', statusFilter: 'active',
    }));
    apiMock.getTaskJournalComments.mockResolvedValueOnce([comment()]);
    apiMock.revokeTaskCalendarComment.mockResolvedValueOnce(comment({ isExternalCalendarVisible: false }));
    dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { card } = await open(createTask({ assigneeUserId: 8, authorUserId: 8, participants: [] }));
    expect(card.queryByRole('button', { name: /^(Добавить|Отправить) комментарий$/ })).toBeNull();
    const button = await card.findByRole('button', { name: revokeName });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    expect(apiMock.revokeTaskCalendarComment).not.toHaveBeenCalled();
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(/после успешной синхронизации/) }));
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(card.queryByRole('button', { name: revokeName })).toBeNull());
    expect(apiMock.revokeTaskCalendarComment).toHaveBeenCalledExactlyOnceWith(101, 501);
    expect(card.queryByText('Разрешён показ в календаре')).toBeNull();
    expect(card.getByText('Разрешённый комментарий')).toBeTruthy();
    expect(apiMock.getTaskCalendarCommentPreview).not.toHaveBeenCalled();
  });

  it('merges a confirmed preview revocation into history even if the initial list arrives later', async () => {
    let resolveHistory!: (items: TaskJournalComment[]) => void;
    apiMock.getTaskJournalComments.mockReturnValueOnce(new Promise(resolve => { resolveHistory = resolve; }));
    apiMock.getTaskCalendarCommentPreview.mockResolvedValueOnce({ comments: [comment()], truncated: false });
    apiMock.revokeTaskCalendarComment.mockResolvedValueOnce(comment({ isExternalCalendarVisible: false }));
    const { card, show } = await open();
    show();
    const preview = within(await card.findByRole('region', { name: regionName }));
    fireEvent.click(preview.getByRole('button', { name: revokeName }));
    await waitFor(() => expect(card.queryByRole('region', { name: regionName })).toBeNull());
    await act(async () => resolveHistory([comment()]));
    expect(card.getAllByText('Разрешённый комментарий')).toHaveLength(1);
    expect(card.queryByRole('button', { name: revokeName })).toBeNull();
    expect(card.queryByText('Разрешён показ в календаре')).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith(expect.stringContaining('после успешной синхронизации'), 'Журнал задач');
    expect(apiMock.getTaskCalendarCommentPreview).toHaveBeenCalledTimes(1);
  });

  it('does not mark a comment revoked on denial or an unrelated response', async () => {
    apiMock.getTaskJournalComments.mockResolvedValueOnce([comment()]);
    apiMock.revokeTaskCalendarComment.mockRejectedValueOnce(new Error('HTTP 403 - закрытые сведения'))
      .mockResolvedValueOnce(comment({ id: 777, isExternalCalendarVisible: false, text: 'Чужое подтверждение' }));
    const { card } = await open();
    fireEvent.click(await card.findByRole('button', { name: revokeName }));
    await card.findByText(/Не удалось подтвердить отзыв/);
    fireEvent.click(card.getByRole('button', { name: revokeName }));
    await card.findByText(/Сервер не подтвердил отзыв/);
    expect(card.getByText('Разрешён показ в календаре')).toBeTruthy();
    expect(card.queryByText(/закрытые сведения|Чужое подтверждение/)).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('ignores a late response after closing and reopening the preview', async () => {
    let finish!: (result: unknown) => void;
    apiMock.getTaskCalendarCommentPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ comments: [comment()], truncated: false });
    const { card, show } = await open();
    show();
    fireEvent.click(card.getByRole('button', { name: 'Скрыть предпросмотр' }));
    show();
    await card.findByText('Разрешённый комментарий');
    await act(async () => finish({ comments: [comment({ text: 'Старый ответ' })], truncated: true }));
    expect(card.queryByText('Старый ответ')).toBeNull();
    expect(card.getByText('Разрешённый комментарий')).toBeTruthy();
    expect(apiMock.getTaskCalendarCommentPreview).toHaveBeenCalledTimes(2);
  });

  it('does not surface a delayed revocation receipt in a different task', async () => {
    let finish!: (result: TaskJournalComment) => void;
    apiMock.getTaskJournalComments.mockResolvedValueOnce([comment()]);
    apiMock.revokeTaskCalendarComment.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { journal, card } = await open();
    fireEvent.click(await card.findByRole('button', { name: revokeName }));
    await waitFor(() => expect(apiMock.revokeTaskCalendarComment).toHaveBeenCalledTimes(1));
    journal.unmount();
    const next = await open(createTask({ id: 102, title: 'Другая задача' }));
    await act(async () => finish(comment({ isExternalCalendarVisible: false })));
    expect(next.card.queryByText('Разрешённый комментарий')).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('invalidates a delayed preview when a new comment is confirmed', async () => {
    let finish!: (result: unknown) => void;
    apiMock.getTaskCalendarCommentPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    apiMock.createTaskJournalComment.mockResolvedValueOnce(comment({ id: 502, text: 'Новый комментарий' }));
    const { card, show } = await open();
    show();
    fireEvent.change(card.getByPlaceholderText(/^(Введите|Напишите) комментарий/), { target: { value: 'Новый комментарий' } });
    fireEvent.click(card.getByRole('checkbox', { name: 'Показать комментарий во внешнем календаре' }));
    fireEvent.click(card.getByRole('button', { name: /^(Добавить|Отправить) комментарий$/ }));
    await card.findByText('Новый комментарий', { selector: 'article *' });
    await act(async () => finish({ comments: [comment({ text: 'Устаревший фрагмент' })], truncated: false }));
    expect(card.queryByRole('region', { name: regionName })).toBeNull();
    expect(card.queryByText('Устаревший фрагмент')).toBeNull();
    expect(apiMock.getTaskCalendarCommentPreview).toHaveBeenCalledTimes(1);
  });

  it('discards the previous user’s preview and confirmation if the actor changes', async () => {
    let approve!: (answer: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise(resolve => { approve = resolve; }));
    apiMock.getTaskCalendarCommentPreview.mockResolvedValueOnce({ comments: [comment()], truncated: false });
    const { journal, card, show } = await open();
    show();
    fireEvent.click(await card.findByRole('button', { name: revokeName }));
    authState.user = { id: 8, fullName: 'Другой сотрудник', email: 'other@example.test' };
    journal.rerender(<TaskJournal />);
    await act(async () => approve(true));
    expect(screen.queryByRole('region', { name: regionName })).toBeNull();
    expect(apiMock.revokeTaskCalendarComment).not.toHaveBeenCalled();
  });
});
