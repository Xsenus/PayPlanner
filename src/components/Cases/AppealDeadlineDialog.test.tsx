import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentCopyTestSession } from '../../test/documentCopySession';
import { AppealDeadlineDialog } from './AppealDeadlineDialog';

const auth = vi.hoisted(() => ({ userId: 7, view: true, edit: true, tasks: true }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: auth.userId, role: { id: 4 } }, loading: false }),
}));
vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => ({ cases: { canView: auth.view, canEdit: auth.edit }, tasks: { canView: auth.tasks } }),
  useRolePermissionsLoaded: () => true,
}));

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<unknown>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

let session: ReturnType<typeof documentCopyTestSession>;

const apiMock = vi.hoisted(() => ({
  getExpiringCaseAppeals: vi.fn(),
  createCaseAppealTask: vi.fn(),
  remindCaseAppealAssignee: vi.fn(),
}));
vi.mock('../../services/api', () => ({ apiService: apiMock }));
vi.mock('../../hooks/useUserTimeZone', () => ({ useUserTimeZone: () => 'Asia/Novosibirsk' }));

const appeal = {
  caseId: 24,
  caseTitle: 'Спор клиента',
  caseNumber: 'А55-24/2026',
  courtDecisionAt: '2026-09-01T00:00:00',
  appealDeadlineAt: '2026-09-26T00:00:00',
  decisionSummary: 'Иск удовлетворён частично',
};

describe('AppealDeadlineDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    Object.assign(auth, { userId: 7, view: true, edit: true, tasks: true });
    session = documentCopyTestSession();
    apiMock.getExpiringCaseAppeals.mockResolvedValue([appeal]);
    apiMock.createCaseAppealTask.mockResolvedValue({ id: 7, caseId: 24, choice: 'appeal', taskId: 81, decidedAt: '2026-09-23T00:00:00' });
    apiMock.remindCaseAppealAssignee.mockResolvedValue({ sent: true, recipientUserId: 5 });
  });

  afterEach(() => session.restore());

  it('shows a visible case, sends a reminder and creates a linked task', async () => {
    const onOpenTask = vi.fn();
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} onOpenTask={onOpenTask} />);

    expect(await screen.findByRole('dialog', { name: 'Срок обжалования истекает' })).toBeTruthy();
    expect(screen.getByText(/А55-24\/2026 · Спор клиента/)).toBeTruthy();
    expect(screen.getByText(/Решение: 01\.09\.2026/)).toBeTruthy();
    expect(screen.getByText('26.09.2026')).toBeTruthy();
    expect(screen.getByText('Иск удовлетворён частично')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Напомнить исполнителю' }));
    await waitFor(() => expect(apiMock.remindCaseAppealAssignee).toHaveBeenCalledWith(24, {
      courtDecisionAt: appeal.courtDecisionAt,
      appealDeadlineAt: appeal.appealDeadlineAt,
    }));
    expect(await screen.findByRole('button', { name: 'Напоминание отправлено' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Создать задачу на обжалование' }));
    await waitFor(() => expect(apiMock.createCaseAppealTask).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'К задаче' }));
    expect(onOpenTask).toHaveBeenCalledWith(81);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not query without edit access or reopen after dismissal on the same day', async () => {
    const denied = render(<AppealDeadlineDialog userId={7} enabled={false} onOpenCase={vi.fn()} />);
    expect(apiMock.getExpiringCaseAppeals).not.toHaveBeenCalled();
    denied.unmount();

    const first = render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Позже' }));
    first.unmount();
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(apiMock.getExpiringCaseAppeals).toHaveBeenCalledTimes(2);
  });

  it('opens the case and shows an actionable server error', async () => {
    const onOpenCase = vi.fn();
    apiMock.createCaseAppealTask.mockRejectedValueOnce(new Error('Даты дела изменились'));
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={onOpenCase} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать задачу на обжалование' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'К делу' }));
    expect(onOpenCase).toHaveBeenCalledWith(24);
  });

  it('keeps the reminder available after sent=false without claiming success or retrying automatically', async () => {
    apiMock.remindCaseAppealAssignee.mockResolvedValueOnce({ sent: false, recipientUserId: 5 });
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    const remind = await screen.findByRole('button', { name: 'Напомнить исполнителю' });
    fireEvent.click(remind);
    expect((await screen.findByRole('alert')).textContent).toContain('Новое напоминание не отправлено');
    expect(screen.queryByText('Напоминание отправлено')).toBeNull();
    expect(remind.hasAttribute('disabled')).toBe(false);
    expect(apiMock.remindCaseAppealAssignee).toHaveBeenCalledTimes(1);
    fireEvent.click(remind);
    expect((await screen.findByRole('button', { name: 'Напоминание отправлено' })).hasAttribute('disabled')).toBe(true);
    expect(apiMock.remindCaseAppealAssignee).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([{ sent: 'true', recipientUserId: 5 }, { sent: true, recipientUserId: 7 }, { sent: true, recipientUserId: 0 }])(
    'requires confirmation for another recipient, got %o', async response => {
      apiMock.remindCaseAppealAssignee.mockResolvedValueOnce(response);
      render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Напомнить исполнителю' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Не удалось подтвердить отправку');
      expect(screen.queryByText('Напоминание отправлено')).toBeNull();
    },
  );

  it('rejects another case’s task and never navigates to it', async () => {
    apiMock.createCaseAppealTask.mockResolvedValueOnce({ id: 7, caseId: 99, choice: 'appeal', taskId: 81 });
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} onOpenTask={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать задачу на обжалование' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Проверьте карточку дела');
    expect(screen.queryByRole('button', { name: 'К задаче' })).toBeNull();
    expect(screen.queryByText('Задача на жалобу создана.')).toBeNull();
  });

  it('blocks both outdated actions after a conflict while keeping other cases available', async () => {
    apiMock.getExpiringCaseAppeals.mockResolvedValueOnce([appeal, { ...appeal, caseId: 25, caseTitle: 'Другое дело' }]);
    apiMock.remindCaseAppealAssignee.mockRejectedValueOnce(new Error('HTTP 409 - {"message":"Изменился срок"}'));
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    const reminders = await screen.findAllByRole('button', { name: 'Напомнить исполнителю' });
    fireEvent.click(reminders[0]);
    expect((await screen.findByRole('alert')).textContent).toBe('Изменился срок');
    const create = screen.getAllByRole('button', { name: 'Создать задачу на обжалование' });
    expect(reminders[0].hasAttribute('disabled')).toBe(true);
    expect(create[0].hasAttribute('disabled')).toBe(true);
    expect(reminders[1].hasAttribute('disabled')).toBe(false);
    expect(create[1].hasAttribute('disabled')).toBe(false);
    expect(apiMock.remindCaseAppealAssignee).toHaveBeenCalledTimes(1);
  });

  it('hides the previously visible case after a server denial', async () => {
    apiMock.remindCaseAppealAssignee.mockRejectedValueOnce({ status: 403 });
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Напомнить исполнителю' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Доступ к делам изменился');
    expect(screen.queryByText(/Спор клиента/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'К делу' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Позже' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('checks case permissions and only offers task navigation with task view access', async () => {
    const props = { userId: 7, enabled: true, onOpenCase: vi.fn(), onOpenTask: vi.fn() };
    auth.view = false;
    const view = render(<AppealDeadlineDialog {...props} />);
    auth.view = true;
    auth.edit = false;
    view.rerender(<AppealDeadlineDialog {...props} />);
    expect(apiMock.getExpiringCaseAppeals).not.toHaveBeenCalled();
    auth.edit = true;
    auth.tasks = false;
    view.rerender(<AppealDeadlineDialog {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать задачу на обжалование' }));
    expect(await screen.findByText('Задача на жалобу создана.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'К задаче' })).toBeNull();
  });

  it('aborts the previous list and ignores its late answer after a user change', async () => {
    const old = deferred();
    apiMock.getExpiringCaseAppeals.mockReturnValueOnce(old.promise);
    const view = render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    const signal = apiMock.getExpiringCaseAppeals.mock.calls[0][0].signal as AbortSignal;
    auth.userId = 8;
    session.replace('actor');
    view.rerender(<AppealDeadlineDialog userId={8} enabled onOpenCase={vi.fn()} />);
    expect(signal.aborted).toBe(true);
    expect(await screen.findByText(/Спор клиента/)).toBeTruthy();
    await act(async () => { old.resolve([{ ...appeal, caseTitle: 'Чужой ответ' }]); });
    expect(screen.queryByText(/Чужой ответ/)).toBeNull();
    expect(screen.getByText(/Спор клиента/)).toBeTruthy();
  });

  it.each(['remind', 'create', 'failure'])('discards a late %s response after access is revoked and restored', async action => {
    const old = deferred();
    const props = { userId: 7, enabled: true, onOpenCase: vi.fn(), onOpenTask: vi.fn() };
    const mock = action === 'create' ? apiMock.createCaseAppealTask : apiMock.remindCaseAppealAssignee;
    mock.mockReturnValueOnce(old.promise);
    const view = render(<AppealDeadlineDialog {...props} />);
    const button = await screen.findByRole('button', { name: action === 'create' ? 'Создать задачу на обжалование' : 'Напомнить исполнителю' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mock).toHaveBeenCalledTimes(1);
    auth.edit = false;
    view.rerender(<AppealDeadlineDialog {...props} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    auth.edit = true;
    view.rerender(<AppealDeadlineDialog {...props} />);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    await act(async () => {
      if (action === 'failure') old.reject(new Error('Чужая ошибка'));
      else old.resolve(action === 'create' ? { id: 7, caseId: 24, taskId: 81, choice: 'appeal' } : { sent: true, recipientUserId: 5 });
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Напоминание отправлено')).toBeNull();
    expect(screen.queryByRole('button', { name: 'К задаче' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Напомнить исполнителю' }).hasAttribute('disabled')).toBe(false);
  });

  it('does not start actions, mark seen or navigate from a replaced login before rerender', async () => {
    const props = { userId: 7, enabled: true, onOpenCase: vi.fn() };
    const view = render(<AppealDeadlineDialog {...props} />);
    const remind = await screen.findByRole('button', { name: 'Напомнить исполнителю' });
    session.replace();
    fireEvent.click(remind);
    fireEvent.click(screen.getByRole('button', { name: 'К делу' }));
    expect(props.onOpenCase).not.toHaveBeenCalled();
    expect(apiMock.remindCaseAppealAssignee).not.toHaveBeenCalled();
    view.rerender(<AppealDeadlineDialog {...props} />);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(apiMock.getExpiringCaseAppeals).toHaveBeenCalledTimes(2);
  });

  it('shows a revised deadline despite an earlier same-day dismissal', async () => {
    const view = render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Позже' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    apiMock.getExpiringCaseAppeals.mockResolvedValueOnce([{ ...appeal, appealDeadlineAt: '2026-09-27T00:00:00' }]);
    render(<AppealDeadlineDialog userId={7} enabled onOpenCase={vi.fn()} />);
    expect(await screen.findByText('27.09.2026')).toBeTruthy();
  });
});
