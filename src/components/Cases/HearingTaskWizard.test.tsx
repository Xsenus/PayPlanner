import { Profiler } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { HearingTaskReview } from '../../types/courtTaskRules';
import { apiService } from '../../services/api';
import { HearingTaskWizard } from './HearingTaskWizard';

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: { id: 4 } } }) }));
vi.mock('../../services/api', () => ({ apiService: { getHearingTaskReview: vi.fn(), resolveHearingTask: vi.fn(), getTaskJournalAssignees: vi.fn() } }));
let session: ReturnType<typeof documentCopyTestSession>;
const hearingAt = '2099-10-15T04:00:00Z';
const row = { key: 'attendance-court-event-1', kind: 'attendance' as const, status: 'missing' as const, taskId: null,
  hearingAt, dueAt: hearingAt, allDay: false, sourceTitle: 'Тестовое заседание', courtCaseNumber: '1-23/2099', courtInstance: 'first',
  canCreate: false, candidates: [{ id: 43, version: 'snapshot', title: 'Ручная задача', dueAt: hearingAt }] };
const review: HearingTaskReview = { caseId: 6, showHearingWizard: true, suggestHigherCourt: true, items: [row] };
const props = { caseId: 6, canView: true, canWrite: true, autoOpen: true, revision: '1', onReviewed: vi.fn(), timeZoneId: 'Asia/Novosibirsk' };
beforeEach(() => {
  session = documentCopyTestSession();
  vi.resetAllMocks();
  vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(review);
});
afterEach(() => session.restore());

describe('HearingTaskWizard', () => {
  it('keeps a one-time picker opened at the first commit of an auto-opened dialog', async () => {
    const current = { ...review, canAssignOnCreate: true, canSetDefault: false, items: [{ ...row, canCreate: true, candidates: [] }] };
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(current);
    let finish!: () => void;
    vi.mocked(apiService.getTaskJournalAssignees).mockImplementation(() => new Promise(resolve => {
      finish = () => resolve([{ id: 9, name: 'Представитель', email: '' }]);
    }));
    // Reproduce an immediate click before React flushes the employee-loading effect.
    let clicked = false;
    const clickOnOpen = () => {
      if (clicked) return;
      const button = screen.queryByRole('button', { name: 'Создать с выбором исполнителя' });
      if (!button) return;
      clicked = true;
      button.click();
    };
    render(<Profiler id="hearing" onRender={clickOnOpen}><HearingTaskWizard {...props} /></Profiler>);
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(apiService.getTaskJournalAssignees).toHaveBeenCalledOnce());
    await act(async () => finish());
    expect(clicked).toBe(true);
    expect(dialog.getByRole('option', { name: 'Представитель' })).toBeTruthy();
    expect(dialog.queryByLabelText('Запомнить исполнителя для этого дела')).toBeNull();
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
  });

  it('allows a one-time assignment without permission to remember an executor', async () => {
    const current = { ...review, canAssignOnCreate: true, canSetDefault: false, items: [{ ...row, canCreate: true, candidates: [] }] };
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(current);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([{ id: 9, name: 'Представитель', email: '' }]);
    vi.mocked(apiService.resolveHearingTask).mockResolvedValue(current);
    render(<HearingTaskWizard {...props} />);
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Создать с выбором исполнителя' }));
    await dialog.findByRole('option', { name: 'Представитель' });
    expect(dialog.queryByLabelText('Запомнить исполнителя для этого дела')).toBeNull();
    expect(dialog.queryByText('Настроить исполнителя по делу')).toBeNull();
    fireEvent.change(dialog.getByRole('combobox'), { target: { value: '9' } });
    fireEvent.click(dialog.getByText('Создать и назначить'));
    await waitFor(() => expect(apiService.resolveHearingTask).toHaveBeenCalledWith(6, expect.objectContaining({
      key: row.key, assigneeUserId: 9, rememberAssignee: false,
    })));
  });

  it.each([true, false])('assigns the exact generated task without creating another one, remember=%s', async remember => {
    const current: HearingTaskReview = { ...review, canSetDefault: true, items: [{
      ...row, status: 'existing', taskId: 81, candidates: [], assigneeName: 'Ответственный', assignmentVersion: 'version',
    }] };
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(current);
    vi.mocked(apiService.getTaskJournalAssignees).mockResolvedValue([
      { id: 9, name: 'Представитель', email: '' }, { id: 10, name: 'Подрядчик', email: '', isExternalContractor: true },
    ]);
    vi.mocked(apiService.resolveHearingTask).mockResolvedValue({ ...current, defaultAssigneeId: remember ? 9 : null });
    render(<HearingTaskWizard {...props} />);
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Сменить исполнителя' }));
    await dialog.findByRole('option', { name: 'Представитель' });
    expect(dialog.queryByText('Подрядчик')).toBeNull();
    fireEvent.change(dialog.getByRole('combobox'), { target: { value: '9' } });
    if (remember) fireEvent.click(dialog.getByLabelText('Запомнить исполнителя для этого дела'));
    fireEvent.click(dialog.getByText('Сохранить исполнителя'));
    await dialog.findByText('Исполнитель обновлён.');
    expect(apiService.resolveHearingTask).toHaveBeenCalledExactlyOnceWith(6, {
      key: row.key, hearingAt, dueAt: hearingAt, taskId: 81, taskVersion: 'version',
      assigneeUserId: 9, rememberAssignee: remember, expectedDefaultId: null,
    });
    expect(dialog.queryByText('Создать задачу')).toBeNull();
  });

  it('does not fetch staff for read-only users', async () => {
    render(<HearingTaskWizard {...props} canWrite={false} />);
    fireEvent.click(await screen.findByRole('button', { name: /Задачи заседаний/ }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(apiService.getTaskJournalAssignees).not.toHaveBeenCalled();
  });

  it.each([45, null])('flags an outdated protected task for manual review without offering duplicates (%s)', async taskId => {
    const onOpenTask = vi.fn();
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue({ ...review,
      items: [{ ...row, status: 'mismatch', taskId, candidates: [], canCreate: false }] });
    render(<HearingTaskWizard {...props} onOpenTask={onOpenTask} />);
    const panel = within(await screen.findByRole('dialog'));
    expect(panel.getByText(/Срок задачи отличается/u)).toBeTruthy();
    expect(panel.getByText(/^Срок по заседанию /u)).toBeTruthy();
    expect(panel.queryByText(/Создать задачу|Связать №|Создавайте новую/u)).toBeNull();
    expect(screen.queryByText('Нет задач для разбора')).toBeNull();
    if (taskId) {
      fireEvent.click(panel.getByRole('button', { name: 'Другой срок у задачи №45' }));
      expect(onOpenTask).toHaveBeenCalledWith(taskId);
    } else {
      expect(panel.queryByText(/№45/u)).toBeNull();
      expect(panel.getByText('Другой срок у задачи')).toBeTruthy();
    }
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
  });

  it('distinguishes simultaneous events with identical titles, court and case number', async () => {
    const second = { ...row, key: 'attendance-court-event-2' };
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue({ ...review, items: [row, second] });
    vi.mocked(apiService.resolveHearingTask).mockResolvedValue({ ...review, items: [] });
    render(<HearingTaskWizard {...props} />);
    const target = await screen.findByRole('article', { name: 'Участие · Событие №2' });
    expect(within(target).getByText(/Событие №2 · Тестовое заседание/u)).toBeTruthy();
    expect(screen.getByRole('article', { name: 'Участие · Событие №1' })).toBeTruthy();
    fireEvent.click(within(target).getByText('Связать №43'));
    await waitFor(() => expect(apiService.resolveHearingTask).toHaveBeenCalledWith(6,
      { key: second.key, hearingAt, dueAt: hearingAt, taskId: 43, taskVersion: 'snapshot' }));
  });

  it('requires an explicit choice and sends the reviewed task version once', async () => {
    const onOpenTask = vi.fn();
    vi.mocked(apiService.resolveHearingTask).mockResolvedValue({ ...review, items: [{ ...row, status: 'existing', candidates: [], taskId: 43 }] });
    render(<HearingTaskWizard {...props} onOpenTask={onOpenTask} />);
    const link = await screen.findByText('Связать №43');
    expect(screen.queryByText('Создать задачу')).toBeNull();
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
    fireEvent.click(link); fireEvent.click(link);
    fireEvent.click(await screen.findByText('Есть задача №43'));
    expect(onOpenTask).toHaveBeenCalledWith(43);
    expect(apiService.resolveHearingTask).toHaveBeenCalledTimes(1);
    expect(apiService.resolveHearingTask).toHaveBeenCalledWith(6, { key: row.key, hearingAt, dueAt: hearingAt, taskId: 43, taskVersion: 'snapshot' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the list on demand with automatic prompting off and blocks repetition after conflicts', async () => {
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue({ ...review, showHearingWizard: false,
      items: [{ ...row, canCreate: true, candidates: [] }] });
    vi.mocked(apiService.resolveHearingTask).mockRejectedValue(new Error('Дата изменилась'));
    render(<HearingTaskWizard {...props} />);
    const open = await screen.findByText('Задачи заседаний');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(open);
    fireEvent.click(screen.getByText('Создать задачу'));
    const retry = await screen.findByText('Обновить список');
    expect((screen.getByText('Создать задачу') as HTMLButtonElement).disabled).toBe(true);
    expect(apiService.resolveHearingTask).toHaveBeenCalledWith(6, { key: row.key, hearingAt, dueAt: hearingAt });
    fireEvent.click(retry);
    await waitFor(() => expect((screen.getByText('Создать задачу') as HTMLButtonElement).disabled).toBe(false));
  });

  it('never offers a cancelled task for recreation', async () => {
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue({ ...review, items: [{ ...row, status: 'cancelled', canCreate: true }] });
    render(<HearingTaskWizard {...props} />);
    fireEvent.click(await screen.findByText('Задачи заседаний'));
    expect(screen.getByText('Отменена')).toBeTruthy();
    expect(screen.queryByText('Создать задачу')).toBeNull();
    expect(screen.queryByText('Связать №43')).toBeNull();
  });

  it('drops a late result after a case switch and does not leak a task after access loss', async () => {
    let done!: (result: HearingTaskReview) => void;
    vi.mocked(apiService.getHearingTaskReview).mockReturnValueOnce(new Promise(resolve => { done = resolve; }))
      .mockResolvedValueOnce({ ...review, caseId: 7, items: [] });
    const { rerender } = render(<HearingTaskWizard {...props} />);
    rerender(<HearingTaskWizard {...props} caseId={7} />);
    await act(async () => done(review));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<HearingTaskWizard {...props} />);
    await screen.findByRole('dialog');
    rerender(<HearingTaskWizard {...props} canView={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('rejects a mismatched response and cannot open another case task', async () => {
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue({ ...review, caseId: 8 });
    render(<HearingTaskWizard {...props} />);
    await screen.findByRole('alert');
    expect(screen.queryByText('Связать №43')).toBeNull();
  });
});
