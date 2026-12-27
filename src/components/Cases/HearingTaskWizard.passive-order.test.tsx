import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentCopyTestSession } from '../../test/documentCopySession';
import type { HearingTaskReview } from '../../types/courtTaskRules';
import { apiService } from '../../services/api';
import { HearingTaskWizard } from './HearingTaskWizard';

// Simulate a delayed passive roster effect without changing React's real hooks or any app timers.
// This controlled interleaving tests the reset boundary, not the likelihood of an OS/browser schedule.
const gate = vi.hoisted(() => ({
  fixtureReview: null as unknown, captured: 0, release: null as (() => void) | null,
}));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useEffect(effect: Parameters<typeof actual.useEffect>[0], deps?: Parameters<typeof actual.useEffect>[1]) {
      return actual.useEffect(() => {
        if (!gate.fixtureReview || deps?.length !== 4 || deps[0] !== true || deps[1] !== true
          || deps[2] !== gate.fixtureReview || typeof deps[3] !== 'function') return effect();
        if (++gate.captured !== 1) throw new Error('Expected exactly one deferred roster effect');
        let cancelled = false;
        let released = false;
        let cleanup: ReturnType<typeof effect>;
        gate.release = () => {
          if (cancelled || released) throw new Error('Deferred roster effect already closed or released');
          released = true;
          cleanup = effect();
        };
        return () => { cancelled = true; if (typeof cleanup === 'function') cleanup(); };
      }, deps);
    },
  };
});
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
afterEach(() => {
  gate.fixtureReview = null; gate.captured = 0; gate.release = null;
  session.restore();
});

describe('HearingTaskWizard roster and picker lifetime', () => {
  it('keeps an explicit one-time selection open while the initial passive roster effect is deferred', async () => {
    const second = { ...row, key: 'attendance-court-event-2', canCreate: true, candidates: [] };
    const current: HearingTaskReview = { ...review, canAssignOnCreate: true, canSetDefault: false,
      items: [{ ...row, canCreate: true, candidates: [] }, second] };
    gate.fixtureReview = current;
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(current);
    let roster!: (value: { id: number; name: string; email: string }[]) => void;
    vi.mocked(apiService.getTaskJournalAssignees).mockImplementation(() => new Promise(resolve => { roster = resolve; }));
    vi.mocked(apiService.resolveHearingTask).mockResolvedValue(current);
    render(<HearingTaskWizard {...props} />);
    const first = within(await screen.findByRole('article', { name: 'Участие · Событие №1' }));
    const neighbour = within(screen.getByRole('article', { name: 'Участие · Событие №2' }));
    await waitFor(() => { expect(gate.captured).toBe(1); expect(gate.release).toBeTypeOf('function'); });
    const opener = first.getByRole('button', { name: 'Создать с выбором исполнителя' }) as HTMLButtonElement;
    expect(opener.disabled).toBe(false);
    expect(apiService.getTaskJournalAssignees).not.toHaveBeenCalled();
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
    fireEvent.click(opener);
    expect(first.getByRole('combobox')).toBeTruthy();
    expect((first.getByRole('button', { name: 'Создать и назначить' }) as HTMLButtonElement).disabled).toBe(true);
    expect(first.queryByLabelText('Запомнить исполнителя для этого дела')).toBeNull();
    expect(neighbour.queryByRole('combobox')).toBeNull();
    await act(async () => gate.release!());
    // Regression: a late passive effect must not erase a choice opened for the current review.
    expect(first.getByRole('combobox')).toBeTruthy();
    expect(apiService.getTaskJournalAssignees).toHaveBeenCalledTimes(1);
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
    await act(async () => roster([{ id: 9, name: 'Представитель', email: '' }]));
    expect(first.getByRole('option', { name: 'Представитель' })).toBeTruthy();
    expect(neighbour.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Настроить исполнителя по делу')).toBeNull();
    fireEvent.change(first.getByRole('combobox'), { target: { value: '9' } });
    fireEvent.click(first.getByRole('button', { name: 'Создать и назначить' }));
    await waitFor(() => expect(apiService.resolveHearingTask).toHaveBeenCalledExactlyOnceWith(6, {
      key: row.key, hearingAt, dueAt: hearingAt, assigneeUserId: 9, rememberAssignee: false, expectedDefaultId: null,
    }));
  });

  it('discards a late roster from the closed chooser and uses the fresh roster after reopening', async () => {
    const current: HearingTaskReview = { ...review, canAssignOnCreate: true, canSetDefault: false,
      items: [{ ...row, canCreate: true, candidates: [] }] };
    vi.mocked(apiService.getHearingTaskReview).mockResolvedValue(current);
    const resolutions: Array<(value: { id: number; name: string; email: string }[]) => void> = [];
    vi.mocked(apiService.getTaskJournalAssignees).mockImplementation(() => new Promise(resolve => { resolutions.push(resolve); }));
    render(<HearingTaskWizard {...props} />);
    await waitFor(() => expect(apiService.getTaskJournalAssignees).toHaveBeenCalledTimes(1));
    let dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Создать с выбором исполнителя' }));
    expect(dialog.getByRole('combobox')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Закрыть задачи заседаний' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Задачи заседаний/ }));
    dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(apiService.getTaskJournalAssignees).toHaveBeenCalledTimes(2));
    expect(dialog.queryByRole('combobox')).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Создать с выбором исполнителя' }));
    expect((dialog.getByRole('button', { name: 'Создать и назначить' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolutions[0]([{ id: 8, name: 'Старый сотрудник', email: '' }]));
    expect(dialog.queryByRole('option', { name: 'Старый сотрудник' })).toBeNull();
    expect((dialog.getByRole('button', { name: 'Создать и назначить' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolutions[1]([{ id: 9, name: 'Новый сотрудник', email: '' }]));
    expect(dialog.getByRole('option', { name: 'Новый сотрудник' })).toBeTruthy();
    expect(dialog.queryByRole('option', { name: 'Старый сотрудник' })).toBeNull();
    expect(apiService.getTaskJournalAssignees).toHaveBeenCalledTimes(2);
    expect(apiService.resolveHearingTask).not.toHaveBeenCalled();
  });
});
