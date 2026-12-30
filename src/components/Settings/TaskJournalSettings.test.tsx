import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TaskJournalSettingsDto } from '../../services/api';
import { cloneDefaultTaskStickerStyles } from '../../utils/taskStickerStyles';
import { TaskJournalSettings } from './TaskJournalSettings';

const apiMock = vi.hoisted(() => ({
  getTaskJournalSettings: vi.fn(),
  getTaskJournalAssignees: vi.fn(),
  getTaskObserverManagerRoles: vi.fn(),
  getDict: vi.fn(),
  getTaskJournalAutomationDiagnostics: vi.fn(),
  previewTaskJournalCaseAutomation: vi.fn(),
  getTaskJournalAutomationPreviewDetails: vi.fn(),
  updateTaskJournalSettings: vi.fn(),
}));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('../../services/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiService: apiMock,
}));
vi.mock('../../hooks/useToast', () => ({
  useToast: () => toastMock,
}));

const settings: TaskJournalSettingsDto = {
  restrictExecutorEditing: true,
  allowExecutorDeadlineChangeRequests: true,
  executorCompletionAllowedUserIds: [7],
  requireCompletionResult: true,
  dailyOverdueReminderEnabled: true,
  birthdayTaskAutomationEnabled: false,
  employeeBirthdayTaskAutomationEnabled: false,
  birthdayTaskLeadDays: 7,
  birthdayClientUseSelectedAssignee: false,
  birthdayTaskAssigneeUserId: null,
  birthdayTaskAssigneeUserName: '',
  caseFinalReportAssigneeUserId: null,
  caseFinalReportAssigneeUserName: '',
  courtEventLeaderUserId: null,
  courtEventLeaderUserName: '',
  allowAdminCompleteAnyTask: true,
  financialDocumentsResponsibleUserId: null,
  financialDocumentsResponsibleUserName: '',
  approvalDueDays: 5,
  taskCardWindowMode: 'modern',
  approvalQuickActionMode: 'completionButton',
  caseInactivityAutomationEnabled: false,
  caseInactivityDays: 14,
  caseInactivityLimit: 25,
  caseInactivityDefaultAssigneeUserId: null,
  caseInactivityEscalationDays: 30,
  caseInactivityEscalationUserId: null,
  caseInactivityFirstRepeatAfterDays: 2,
  caseInactivityCriticalRepeatAfterDays: 4,
  caseInactivityRunLocalTime: '09:00',
  caseInactivityScheduleTimeZone: 'Europe/Moscow',
  stickerStyles: cloneDefaultTaskStickerStyles(),
};

describe('TaskJournalSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.getTaskJournalSettings.mockResolvedValue(settings);
    apiMock.getTaskJournalAssignees.mockResolvedValue([
      { id: 7, name: 'Наталья Кузьминова', email: 'natalia@example.com' },
      { id: 8, name: 'Иван Петров', email: 'ivan@example.com' },
    ]);
    apiMock.getTaskJournalAutomationDiagnostics.mockResolvedValue(null);
    apiMock.previewTaskJournalCaseAutomation.mockResolvedValue({
      inactivityDays: 14,
      escalationDays: 30,
      dailyLimit: 5,
      trackedCaseCount: 40,
      candidateCount: 12,
      nextRunCandidateCount: 5,
      deferredByLimitCount: 7,
      escalationCandidateCount: 3,
      excludedByStatusCount: 8,
      pausedByVacationCount: 2,
      disabledCount: 4,
      activeTaskCount: 9,
      unassignedCount: 1,
      recentlyActiveCount: 5,
    });
    apiMock.getTaskJournalAutomationPreviewDetails.mockImplementation(async ({ category, offset = 0 }) => ({
      category,
      inactivityDays: 14,
      escalationDays: 30,
      totalCount: 1,
      offset,
      limit: 20,
      items: [{
        clientCaseId: 501,
        clientCaseTitle: 'Проверяемое дело',
        clientId: 41,
        clientName: 'Проверяемый клиент',
        legalEntityId: null,
        legalEntityName: '',
        responsibleName: 'Ответственный сотрудник',
        explanation: 'Точная причина попадания в категорию.',
        lastActivityAt: '2026-09-01T08:00:00Z',
        lastActivitySource: 'task',
      }],
    }));
    apiMock.updateTaskJournalSettings.mockImplementation(async (payload: TaskJournalSettingsDto) => payload);
  });

  it('navigates inside the settings without saving or changing the address and explains how to open the queue', async () => {
    const initialUrl = window.location.href;
    render(<TaskJournalSettings />);
    const nav = within(screen.getByRole('navigation', { name: 'Разделы настроек журнала задач' }));
    await screen.findByText(/Выберите «Для всех» или «Для выбранных сотрудников»/);
    for (const [name, control] of [
      ['Согласование результата', 'Обязательное согласование результата'],
      ['Перенос сроков', 'Руководитель по переносам'],
      ['Учёт задач', 'Изменение учёта договорных задач'],
    ]) {
      const target = screen.getByRole('region', { name });
      const scroll = vi.fn();
      target.scrollIntoView = scroll;
      const button = nav.getByRole('button', { name });
      expect(button.getAttribute('aria-controls')).toBe(target.id);
      fireEvent.click(button);
      expect(document.activeElement).toBe(target);
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
      expect(within(target).getByLabelText(control)).toBeTruthy();
    }
    expect(window.location.href).toBe(initialUrl);
    expect(apiMock.updateTaskJournalSettings).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Порядок этапов согласования')).toBeNull();
    fireEvent.change(screen.getByLabelText('Обязательное согласование результата'), { target: { value: 'all' } });
    expect(screen.queryByText(/Выберите «Для всех» или «Для выбранных сотрудников»/)).toBeNull();
    expect(screen.getByLabelText('Порядок этапов согласования')).toBeTruthy();
  });

  it('saves escalation for one department officer independently of the daily reminder', async () => {
    apiMock.getTaskJournalAssignees.mockResolvedValue([
      { id: 7, name: 'Ответственный', departmentId: 4 },
      { id: 8, name: 'Другой сотрудник', departmentId: 5 },
    ]);
    apiMock.getDict.mockResolvedValue([
      { id: 4, name: 'Юристы', isActive: true },
      { id: 5, name: 'Бухгалтерия', isActive: true },
      { id: 6, name: 'Закрытый отдел', isActive: false },
    ]);
    render(<TaskJournalSettings />);
    const escalation = await screen.findByRole('checkbox', { name: 'Эскалация просроченных задач' });
    await waitFor(() => expect(escalation).toHaveProperty("disabled", false));
    expect(apiMock.getDict).not.toHaveBeenCalled();
    fireEvent.click(escalation);
    fireEvent.change(screen.getByLabelText('Кому сообщать'), { target: { value: 'department' } });
    const department = await screen.findByLabelText('Отдел');
    await waitFor(() => expect(within(department).getByText('Юристы')).toBeTruthy());
    expect(within(department).queryByText('Закрытый отдел')).toBeNull();
    fireEvent.change(department, { target: { value: '4' } });
    const officer = screen.getByLabelText('Ответственный отдела');
    expect(within(officer).queryByText('Другой сотрудник')).toBeNull();
    fireEvent.change(officer, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      dailyOverdueReminderEnabled: true,
      taskCardWindowMode: 'modern',
      overdueEscalation: { enabled: true, recipientMode: 'department', departmentId: 4, recipientUserId: 7 },
    })));
  });

  it('lets an administrator choose employees who may complete assigned tasks', async () => {
    render(<TaskJournalSettings />);

    const accessList = await screen.findByTestId('executor-completion-access-list');
    const natalia = await within(accessList).findByRole('checkbox', { name: /Наталья Кузьминова/i });
    const ivan = await within(accessList).findByRole('checkbox', { name: /Иван Петров/i });
    expect(screen.getByText(/Исполнитель по-прежнему может добавлять комментарии и файлы/u)).toBeTruthy();
    expect(screen.getByText(/Все назначенные исполнители могут приложить результат и отправить задачу/u)).toBeTruthy();
    expect(screen.getByText(/напрямую, только если согласование не требуется/)).toBeTruthy();
    expect((natalia as HTMLInputElement).checked).toBe(true);
    expect((ivan as HTMLInputElement).checked).toBe(false);

    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(ivan);
    expect(await screen.findByText('Выбрано: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ executorCompletionAllowedUserIds: [7, 8] }),
    ));
  });

  it('lets an administrator choose how approval quick actions work', async () => {
    render(<TaskJournalSettings />);

    const separateButton = await screen.findByRole('radio', { name: /Отдельным значком согласования/i });
    expect(separateButton.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(separateButton);
    expect(separateButton.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ approvalQuickActionMode: 'separateButton' }),
    ));
  });

  it('lets an administrator appoint the employee responsible for financial documents', async () => {
    render(<TaskJournalSettings />);

    const responsible = await screen.findByLabelText('Ответственный за счета, акты и договоры');
    fireEvent.change(responsible, { target: { value: '8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ financialDocumentsResponsibleUserId: 8 }),
    ));
  });

  it('saves the selected employees separately from the fallback reviewer and direct completion access', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, completionApprovalMode: 'selected', completionApprovalReviewerUserId: 8,
      completionApprovalRequiredUserIds: [8],
    });
    apiMock.updateTaskJournalSettings.mockResolvedValueOnce({
      ...settings, completionApprovalMode: 'selected', completionApprovalReviewerUserId: 8,
      completionApprovalRequiredUserIds: [7],
    });
    render(<TaskJournalSettings />);

    const selection = within(await screen.findByRole('group', { name: 'Всегда согласовывать результат перед закрытием' }));
    const executor = await selection.findByRole('checkbox', { name: 'Наталья Кузьминова' });
    const reviewer = selection.getByRole('checkbox', { name: 'Иван Петров' });
    expect(reviewer).toHaveProperty('checked', true);
    expect(executor).toHaveProperty('checked', false);
    fireEvent.click(reviewer);
    fireEvent.click(executor);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      completionApprovalRequiredUserIds: [7],
      completionApprovalReviewerUserId: 8,
      executorCompletionAllowedUserIds: [7],
    })));
  });

  it('can turn approval off without resubmitting an unavailable reviewer', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, completionApprovalMode: 'all', completionApprovalReviewerUserId: 8, completionApprovalBackupUserId: 99,
      completionApprovalStageOrder: 'requiredFirst', completionApprovalOnRevision: 'restart',
    });
    render(<TaskJournalSettings />);
    await screen.findByLabelText('Резервный согласующий');
    fireEvent.click(screen.getByRole('combobox', { name: /Обязательное согласование результата/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Выключено' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledOnce());
    const sent = JSON.parse(JSON.stringify(apiMock.updateTaskJournalSettings.mock.calls[0][0]));
    expect(sent.completionApprovalMode).toBe('off');
    expect(sent).not.toHaveProperty('completionApprovalReviewerUserId');
    expect(sent).not.toHaveProperty('completionApprovalBackupUserId');
    expect(sent).not.toHaveProperty('completionApprovalStageOrder');
    expect(sent).not.toHaveProperty('completionApprovalOnRevision');
    expect(screen.queryByLabelText('Порядок этапов согласования')).toBeNull();
    expect(screen.queryByLabelText('После возврата на доработку')).toBeNull();
  });

  it('changes stage order and revision independently without losing participants or other rules', async () => {
    const enabled = {
      ...settings, completionApprovalMode: 'selected', completionApprovalReviewerUserId: 8,
      completionApprovalBackupUserId: 7, completionApprovalOrder: 'managerFirst', completionApprovalRequiredUserIds: [8],
    };
    apiMock.getTaskJournalSettings.mockResolvedValueOnce(enabled);
    render(<TaskJournalSettings />);
    const order = await screen.findByLabelText('Порядок этапов согласования');
    const revision = screen.getByLabelText('После возврата на доработку');
    expect(order).toHaveProperty('value', 'keepOrder');
    expect(revision).toHaveProperty('value', 'resume');
    expect(screen.getByText(/Если руководитель сдаёт работу за исполнителя/)).toBeTruthy();
    fireEvent.change(order, { target: { value: 'requiredFirst' } });
    expect(screen.getByText(/Порядок остальных этапов сохранится/)).toBeTruthy();
    expect(revision).toHaveProperty('value', 'resume');
    fireEvent.change(revision, { target: { value: 'restart' } });
    expect(screen.getByText(/все согласующие снова проверят результат/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Сохранить' });
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1));
    const expected = {
      completionApprovalMode: 'selected', completionApprovalRequiredUserIds: [8], completionApprovalReviewerUserId: 8,
      completionApprovalBackupUserId: 7, completionApprovalOrder: 'managerFirst', completionApprovalStageOrder: 'requiredFirst',
      completionApprovalOnRevision: 'restart', executorCompletionAllowedUserIds: [7], allowAdminCompleteAnyTask: true,
    };
    expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining(expected));
    expect(order).toHaveProperty('value', 'requiredFirst');
    expect(revision).toHaveProperty('value', 'restart');
    fireEvent.click(screen.getByRole('checkbox', { name: /Разрешить завершение без согласования/ }));
    fireEvent.click(save);
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...expected, allowAdminCompleteAnyTask: false })));
  });

  it('loads non-default rules and shows an unconfirmed save instead of reporting success', async () => {
    const enabled = { ...settings, completionApprovalMode: 'all', completionApprovalReviewerUserId: 8 };
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...enabled,
      completionApprovalStageOrder: 'requiredFirst', completionApprovalOnRevision: 'restart',
    });
    apiMock.updateTaskJournalSettings.mockResolvedValueOnce(enabled);
    render(<TaskJournalSettings />);
    const order = await screen.findByLabelText('Порядок этапов согласования');
    const revision = screen.getByLabelText('После возврата на доработку');
    expect(order).toHaveProperty('value', 'requiredFirst');
    expect(revision).toHaveProperty('value', 'restart');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('Сервер не подтвердил порядок'), 'Журнал задач'));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(order).toHaveProperty('value', 'keepOrder');
    expect(revision).toHaveProperty('value', 'resume');
  });

  it('allows removing one unavailable direct-completion user without losing other rights', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings,
      completionApprovalMode: 'selected', completionApprovalRequiredUserIds: [8, 99], completionApprovalReviewerUserId: 8,
      executorCompletionAllowedUserIds: [7, 99],
    });
    render(<TaskJournalSettings />);
    const list = within(await screen.findByTestId('executor-completion-access-list'));
    fireEvent.click(await list.findByRole('checkbox', { name: /Сотрудник №99 отсутствует/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      completionApprovalRequiredUserIds: [8, 99], executorCompletionAllowedUserIds: [7],
      completionApprovalStageOrder: 'keepOrder', completionApprovalOnRevision: 'resume',
    })));
  });

  it('keeps approval order independent of the backup and explicitly clears the backup', async () => {
    const enabled = { ...settings, completionApprovalMode: 'all', completionApprovalReviewerUserId: 8 };
    apiMock.getTaskJournalSettings.mockResolvedValueOnce(enabled);
    apiMock.updateTaskJournalSettings.mockImplementation(async (data) => ({ ...enabled, ...data }));
    render(<TaskJournalSettings />);
    const order = await screen.findByLabelText('Порядок выбора согласующего');
    const backup = await screen.findByLabelText('Резервный согласующий');
    expect(order).toHaveProperty('value', 'authorFirst');
    await waitFor(() => expect(within(backup).getByText('Иван Петров')).toHaveProperty('disabled', true));
    fireEvent.change(order, { target: { value: 'managerFirst' } });
    fireEvent.change(backup, { target: { value: '7' } });
    const save = screen.getByRole('button', { name: 'Сохранить' });
    fireEvent.click(save);
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      completionApprovalOrder: 'managerFirst', completionApprovalBackupUserId: 7, completionApprovalReviewerUserId: 8,
    })));
    await waitFor(() => expect(save).toHaveProperty('disabled', false));
    fireEvent.change(order, { target: { value: 'managerOnly' } });
    expect(screen.getByText(/относится только к автоматическому выбору/).textContent).toContain('Резервный согласующий и ручные этапы сохраняются');
    fireEvent.change(backup, { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      completionApprovalOrder: 'managerOnly', completionApprovalBackupUserId: 0, completionApprovalReviewerUserId: 8,
    })));
  });

  it('saves the independent deadline restriction and reviewer with requests available while editing is allowed', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings, restrictExecutorEditing: false });
    render(<TaskJournalSettings />);
    const restriction = await screen.findByRole('checkbox', { name: /Запретить исполнителям менять срок напрямую/ });
    await waitFor(() => expect(restriction).not.toHaveProperty('disabled', true));
    expect(screen.getByRole('checkbox', { name: /Разрешить запрос переноса срока/ })).not.toHaveProperty('disabled', true);

    fireEvent.click(restriction);
    expect(screen.getByRole('combobox', { name: /На кого действует запрет/ }).textContent).toContain('Все исполнители');
    fireEvent.click(screen.getByRole('combobox', { name: /Руководитель по переносам/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Иван Петров' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      restrictExecutorEditing: false, restrictExecutorDeadlineChanges: true, deadlineChangeReviewerUserId: 8,
      deadlineChangeRestrictionMode: 'all', deadlineChangeRestrictedUserIds: [],
      allowExecutorDeadlineChangeRequests: true,
    })));
  });

  it('explains the effective restriction if the saved selected list is empty', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, restrictExecutorDeadlineChanges: true,
      deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [],
    });
    render(<TaskJournalSettings />);
    const group = within(await screen.findByRole('group', { name: 'Сотрудники с запретом переноса срока' }));
    expect(group.getByText(/запрет действует для всех исполнителей/)).toBeTruthy();
    fireEvent.click(group.getByRole('checkbox', { name: /Иван Петров/ }));
    expect(group.queryByText(/запрет действует для всех исполнителей/)).toBeNull();
  });

  it('requires an active employee and saves the selected restriction independently of role exceptions and approval', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, restrictExecutorDeadlineChanges: true, deadlineChangeRestrictedUserIds: [99],
      deadlineChangeAdminExceptionRoleIds: [14], deadlineChangeAdminOtherAuthorRoleIds: [15],
      deadlineChangeReviewerUserId: 7, executorDeadlineRestrictionApplies: false,
    });
    render(<TaskJournalSettings />);
    fireEvent.click(await screen.findByRole('combobox', { name: /На кого действует запрет/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Только выбранные сотрудники' }));
    const group = screen.getByRole('group', { name: 'Сотрудники с запретом переноса срока' });
    const list = within(group);
    const save = screen.getByRole('button', { name: 'Сохранить' });
    expect(list.getByText('Выберите хотя бы одного действующего сотрудника.')).toBeTruthy();
    fireEvent.click(save);
    expect(apiMock.updateTaskJournalSettings).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(group);
    fireEvent.click(list.getByRole('checkbox', { name: /Недоступный сотрудник №99/ }));
    fireEvent.click(save);
    expect(apiMock.updateTaskJournalSettings).not.toHaveBeenCalled();
    fireEvent.click(list.getByRole('checkbox', { name: /Иван Петров/ }));
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
    const sent = apiMock.updateTaskJournalSettings.mock.calls[0][0];
    expect(sent).toMatchObject({
      restrictExecutorDeadlineChanges: true, deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [8],
      deadlineChangeAdminExceptionRoleIds: [14], deadlineChangeAdminOtherAuthorRoleIds: [15],
      deadlineChangeReviewerUserId: 7, allowExecutorDeadlineChangeRequests: true,
      restrictExecutorEditing: true, executorCompletionAllowedUserIds: [7],
    });
    expect(sent).not.toHaveProperty('executorDeadlineRestrictionApplies');
  });

  it('restores saved employees after switching to all executors or disabling the restriction', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, restrictExecutorDeadlineChanges: true,
      deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [8, 99],
    });
    render(<TaskJournalSettings />);
    const section = within(screen.getByRole('region', { name: 'Перенос сроков' }));
    const group = { name: 'Сотрудники с запретом переноса срока' };
    const list = within(await section.findByRole('group', group));
    expect(list.getByRole('checkbox', { name: /Иван Петров/ })).toHaveProperty('checked', true);
    fireEvent.click(list.getByRole('checkbox', { name: /Наталья Кузьминова/ }));
    const mode = section.getByRole('combobox', { name: /На кого действует запрет/ });
    fireEvent.click(mode);
    fireEvent.click(await screen.findByRole('option', { name: 'Все исполнители' }));
    expect(section.queryByRole('group', group)).toBeNull();
    const save = screen.getByRole('button', { name: 'Сохранить' });
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
    expect(apiMock.updateTaskJournalSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      restrictExecutorDeadlineChanges: true, deadlineChangeRestrictionMode: 'all', deadlineChangeRestrictedUserIds: [8, 99, 7],
    }));
    fireEvent.click(mode);
    fireEvent.click(await screen.findByRole('option', { name: 'Только выбранные сотрудники' }));
    const restriction = section.getByRole('checkbox', { name: /Запретить исполнителям менять срок напрямую/ });
    fireEvent.click(restriction);
    expect(section.queryByRole('group', group)).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(2));
    expect(apiMock.updateTaskJournalSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      restrictExecutorDeadlineChanges: false, deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [8, 99, 7],
    }));
    fireEvent.click(restriction);
    const restored = within(section.getByRole('group', group));
    expect(restored.getByRole('checkbox', { name: /Наталья Кузьминова/ })).toHaveProperty('checked', true);
    expect(restored.getByRole('checkbox', { name: /Иван Петров/ })).toHaveProperty('checked', true);
    expect(restored.getByRole('checkbox', { name: /Недоступный сотрудник №99/ })).toHaveProperty('checked', true);
  });

  it('saves unrelated changes with the existing selection during an employee lookup failure and restores it on retry', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, restrictExecutorDeadlineChanges: true,
      deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [8, 99],
    });
    apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('offline'));
    render(<TaskJournalSettings />);
    const group = within(await screen.findByRole('group', { name: 'Сотрудники с запретом переноса срока' }));
    expect(group.queryByRole('checkbox')).toBeNull();
    expect(group.getByText(/сервер проверит ранее выбранных сотрудников/)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Разрешить запрос переноса срока/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
    expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      restrictExecutorDeadlineChanges: true, deadlineChangeRestrictionMode: 'selected',
      deadlineChangeRestrictedUserIds: [8, 99], allowExecutorDeadlineChangeRequests: false,
    }));
    fireEvent.click(group.getByRole('button', { name: 'Повторить загрузку сотрудников' }));
    expect(await group.findByRole('checkbox', { name: /Иван Петров/ })).toHaveProperty('checked', true);
    expect(group.getByRole('checkbox', { name: /Недоступный сотрудник №99/ })).toHaveProperty('checked', true);
    expect(apiMock.getTaskJournalSettings).toHaveBeenCalledOnce();
    expect(apiMock.getTaskJournalAssignees).toHaveBeenCalledTimes(2);
  });

  it.each(['empty selection', 'empty directory', 'new restriction'] as const)(
    'does not bypass deadline validation for %s', async scenario => {
      apiMock.getTaskJournalSettings.mockResolvedValueOnce({
        ...settings, restrictExecutorDeadlineChanges: scenario !== 'new restriction',
        deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: scenario === 'empty selection' ? [] : [8],
      });
      if (scenario === 'empty directory') apiMock.getTaskJournalAssignees.mockResolvedValueOnce([]);
      else apiMock.getTaskJournalAssignees.mockRejectedValueOnce(new Error('offline'));
      render(<TaskJournalSettings />);
      const save = await screen.findByRole('button', { name: 'Сохранить' });
      await waitFor(() => expect(save).toHaveProperty('disabled', false));
      if (scenario === 'new restriction') {
        fireEvent.click(screen.getByRole('checkbox', { name: /Запретить исполнителям менять срок напрямую/ }));
      }
      const group = await screen.findByRole('group', { name: 'Сотрудники с запретом переноса срока' });
      fireEvent.click(save);
      expect(document.activeElement).toBe(group);
      expect(apiMock.updateTaskJournalSettings).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])('uses confirmed deadline settings unless the user restores their draft (%s)', async restore => {
    const selected = {
      ...settings, restrictExecutorDeadlineChanges: true,
      deadlineChangeRestrictionMode: 'selected', deadlineChangeRestrictedUserIds: [8],
    };
    apiMock.getTaskJournalSettings.mockResolvedValueOnce(selected);
    const confirmed = { ...selected, allowExecutorDeadlineChangeRequests: false };
    const expectedIds = restore ? [7, 8] : [8];
    apiMock.updateTaskJournalSettings.mockResolvedValueOnce(confirmed)
      .mockResolvedValueOnce({ ...confirmed, deadlineChangeRestrictedUserIds: expectedIds, allowExecutorDeadlineChangeRequests: !restore });
    render(<TaskJournalSettings />);
    const group = within(await screen.findByRole('group', { name: 'Сотрудники с запретом переноса срока' }));
    const employee = group.getByRole('checkbox', { name: /Наталья Кузьминова/ });
    fireEvent.click(employee);
    const save = screen.getByRole('button', { name: 'Сохранить' });
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('не подтвердил настройки запрета'), 'Журнал задач'));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(employee).toHaveProperty('checked', false);
    const allow = screen.getByRole('checkbox', { name: /Разрешить запрос переноса срока/ });
    expect(allow).toHaveProperty('checked', false);
    const retry = screen.getByRole('button', { name: 'Вернуть мой выбор сотрудников и режим' });
    if (restore) {
      fireEvent.click(retry);
      expect(employee).toHaveProperty('checked', true);
      expect(allow).toHaveProperty('checked', false);
    } else {
      fireEvent.click(allow);
    }
    fireEvent.click(save);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
    expect(apiMock.updateTaskJournalSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      deadlineChangeRestrictedUserIds: restore ? [8, 7] : [8],
      allowExecutorDeadlineChangeRequests: !restore,
    }));
    expect(screen.queryByRole('button', { name: 'Вернуть мой выбор сотрудников и режим' })).toBeNull();
  });

  it('saves the completion approval requirement and fallback reviewer', async () => {
    render(<TaskJournalSettings />);
    const approval = await screen.findByRole('combobox', { name: /Обязательное согласование результата/ });
    await waitFor(() => expect(approval).not.toHaveProperty('disabled', true));
    fireEvent.click(approval);
    fireEvent.click(await screen.findByRole('option', { name: 'Для всех' }));
    fireEvent.click(await screen.findByRole('combobox', { name: /Руководитель для согласования задач/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Иван Петров' }));
    apiMock.updateTaskJournalSettings.mockResolvedValueOnce({
      ...settings, requireCompletionApproval: true, completionApprovalMode: 'all', completionApprovalReviewerUserId: 8,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ requireCompletionApproval: true, completionApprovalMode: 'all', completionApprovalReviewerUserId: 8,
        executorCompletionAllowedUserIds: [7] }),
    ));
  });

  it.each([{ previous: [] }, { previous: [14] }])('saves only selected administrator roles for direct deadline moves, previous $previous', async ({ previous }) => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings, deadlineChangeAdminExceptionRoleIds: previous });
    apiMock.getTaskObserverManagerRoles.mockResolvedValue([{ id: 14, name: 'admin' }, { id: 92, name: 'Руководитель' }]);
    render(<TaskJournalSettings />);
    const title = await screen.findByText('Исключения для ролей администратора');
    fireEvent.click(title);
    const section = within(title.parentElement!);
    const admin = await section.findByRole('checkbox', { name: 'Администратор' });
    await waitFor(() => expect(admin).toHaveProperty('disabled', false));
    expect(admin).toHaveProperty('checked', previous.length === 1);
    expect(section.queryByRole('checkbox', { name: 'Руководитель' })).toBeNull();
    fireEvent.click(admin);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      deadlineChangeAdminExceptionRoleIds: previous.length ? [] : [14],
    })));
  });

  it.each([{ previous: [] }, { previous: [14] }])('changes the other-author exception independently, previous $previous', async ({ previous }) => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, deadlineChangeAdminExceptionRoleIds: [14], deadlineChangeAdminOtherAuthorRoleIds: previous,
    });
    apiMock.getTaskObserverManagerRoles.mockResolvedValue([{ id: 14, name: 'admin' }, { id: 92, name: 'Руководитель' }]);
    render(<TaskJournalSettings />);
    fireEvent.click(await screen.findByText('Исключения для ролей администратора'));
    const own = within(await screen.findByRole('group', { name: 'Поставил задачу себе' }));
    const other = within(await screen.findByRole('group', { name: 'Задачу поставил другой сотрудник' }));
    const admin = await other.findByRole('checkbox', { name: 'Администратор' });
    await waitFor(() => expect(admin).toHaveProperty('disabled', false));
    expect(admin).toHaveProperty('checked', previous.length === 1);
    expect(other.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(admin);
    expect(own.getByRole('checkbox', { name: 'Администратор' })).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      deadlineChangeAdminOtherAuthorRoleIds: previous.length ? [] : [14], deadlineChangeAdminExceptionRoleIds: [14],
    })));
  });

  it('preserves the employee selection when changing modes and saves the separate exception switch', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({
      ...settings, completionApprovalMode: 'selected', completionApprovalRequiredUserIds: [8],
      completionApprovalReviewerUserId: 7, allowAdminCompleteAnyTask: true,
    });
    render(<TaskJournalSettings />);
    const group = await screen.findByRole('group', { name: 'Всегда согласовывать результат перед закрытием' });
    expect(within(group).getByRole('checkbox', { name: 'Иван Петров' })).toHaveProperty('checked', true);
    const mode = screen.getByRole('combobox', { name: /Обязательное согласование результата/ });
    fireEvent.click(mode);
    fireEvent.click(await screen.findByRole('option', { name: 'Выключено' }));
    expect(screen.queryByRole('group', { name: 'Всегда согласовывать результат перед закрытием' })).toBeNull();
    fireEvent.click(mode);
    fireEvent.click(await screen.findByRole('option', { name: 'Для выбранных сотрудников' }));
    expect(screen.getByRole('group', { name: 'Всегда согласовывать результат перед закрытием' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Разрешить завершение без согласования/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(expect.objectContaining({
      completionApprovalMode: 'selected', completionApprovalRequiredUserIds: [8],
      completionApprovalReviewerUserId: 7, allowAdminCompleteAnyTask: false,
    })));
  });

  it.each([undefined, 'unknown-contract-policy'])('retains contractual tasks when the server mode is %s', async mode => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings, contractTaskBillingMode: mode });
    render(<TaskJournalSettings />);

    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    expect(control.textContent).toContain('Не менять учёт договорных задач');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ contractTaskBillingMode: 'retainContractTasks', financialDocumentsResponsibleUserId: null }),
    ));
  });

  it.each([
    ['legacy', 'Новая', 'modern'], ['modern', 'Старая', 'legacy'],
  ] as const)('saves the global task card switch from %s to %s', async (previous, label, next) => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings, taskCardWindowMode: previous });
    render(<TaskJournalSettings />);
    const switcher = within(await screen.findByRole('group', { name: 'Окно карточки задачи' }));
    const option = switcher.getByRole('button', { name: label });
    await waitFor(() => expect(option).toHaveProperty('disabled', false));
    expect(option.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(option);
    expect(option.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ taskCardWindowMode: next }),
    ));
  });

  describe('case task billing rules', () => {
    const hearing = 'При подготовке и ручном создании задачи «Судебное заседание»';
    const attendance = 'При создании задачи на участие в заседании';
    const report = 'При создании задачи на итоговый отчёт по делу';
    const cancellation = 'При отмене задачи';
    const paid = 'Платная задача';
    const internal = 'Внутренняя задача';
    const initial = {
      ...settings, contractTaskBillingMode: 'allowFutureClassification',
      courtHearingBillingClassification: 'billable', courtAttendanceBillingClassification: 'internal', cancelledTaskBillingClassification: 'internal',
      caseFinalReportBillingClassification: 'internal',
    } satisfies TaskJournalSettingsDto;
    const control = (label: string) => screen.getByRole('combobox', { name: name => name.startsWith(`${label}. Выбрано:`) });
    const save = () => screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement;
    const choose = (label: string, option: string) => {
      fireEvent.click(control(label));
      fireEvent.click(within(screen.getByRole('listbox', { name: label })).getByRole('option', { name: option }));
    };
    const open = async (response: unknown) => {
      apiMock.getTaskJournalSettings.mockResolvedValueOnce(response);
      render(<TaskJournalSettings />);
      await waitFor(() => expect(save().disabled).toBe(false));
    };

    it('changes the four rules independently without changing the contract policy or existing settings', async () => {
      await open(initial);
      expect(screen.getByText(/По умолчанию при закрытии дела задача на итоговый отчёт создаётся как внутренняя/u)).toBeTruthy();
      expect(control(hearing).textContent).toContain(paid);
      expect(control(cancellation).textContent).toContain(internal);
      expect(screen.getByText(/По умолчанию при закрытии дела задача на итоговый отчёт создаётся как внутренняя/u)).toBeTruthy();
      expect(screen.getByText(/Ручной выбор имеет приоритет/u)).toBeTruthy();
      expect(screen.getByText(/не пересчитывает существующие задачи и не создаёт счета/u)).toBeTruthy();
      expect(control(attendance).textContent).toContain(internal);
      choose(attendance, paid);
      expect(control(hearing).textContent).toContain(paid);
      choose(hearing, internal);
      expect(control(attendance).textContent).toContain(paid);
      expect(control(report).textContent).toContain(internal);
      choose(report, paid);
      expect(control(cancellation).textContent).toContain(internal);
      choose(cancellation, paid);
      fireEvent.click(save());
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
      expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        courtHearingBillingClassification: 'internal', courtAttendanceBillingClassification: 'billable', cancelledTaskBillingClassification: 'billable',
        caseFinalReportBillingClassification: 'billable',
        contractTaskBillingMode: 'allowFutureClassification', taskCardWindowMode: 'modern', executorCompletionAllowedUserIds: [7],
      }));
      expect(control(hearing).textContent).toContain(internal);
      expect(control(cancellation).textContent).toContain(paid);
      expect(control(report).textContent).toContain(paid);
    });

    it('leaves missing and unknown server rules unset when saving unrelated changes', async () => {
      await open({ ...settings, cancelledTaskBillingClassification: 'future-policy' });
      for (const label of [hearing, attendance, report, cancellation]) {
        expect(control(label).hasAttribute('disabled')).toBe(true);
        expect(control(label).textContent).toContain('Правило недоступно');
      }
      choose('Изменение учёта договорных задач', 'Разрешить менять учёт без изменения договора');
      fireEvent.click(save());
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
      const payload = apiMock.updateTaskJournalSettings.mock.calls[0][0];
      expect(payload.contractTaskBillingMode).toBe('allowFutureClassification');
      expect(payload).not.toHaveProperty('courtHearingBillingClassification');
      expect(payload).not.toHaveProperty('courtAttendanceBillingClassification');
      expect(payload).not.toHaveProperty('caseFinalReportBillingClassification');
      expect(payload).not.toHaveProperty('cancelledTaskBillingClassification');
    });

    it('does not claim success for a rule omitted from a PUT response or send it again', async () => {
      await open({ ...initial, courtHearingBillingClassification: 'BILLABLE' });
      expect(control(hearing).hasAttribute('disabled')).toBe(true);
      choose(cancellation, paid);
      apiMock.updateTaskJournalSettings.mockResolvedValueOnce({ ...settings, cancelledTaskBillingClassification: 'unsupported' });
      fireEvent.click(save());
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('не подтвердил'), 'Журнал задач'));
      expect(toastMock.success).not.toHaveBeenCalled();
      const sent = apiMock.updateTaskJournalSettings.mock.calls[0][0];
      expect(sent.cancelledTaskBillingClassification).toBe('billable');
      expect(sent).not.toHaveProperty('courtHearingBillingClassification');
      expect(control(cancellation).hasAttribute('disabled')).toBe(true);
      fireEvent.click(save());
      await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledTimes(2));
      expect(apiMock.updateTaskJournalSettings.mock.calls[1][0]).not.toHaveProperty('cancelledTaskBillingClassification');
    });

    it('retains choices after a denied update and retries the selected report rule', async () => {
      await open(initial);
      let fail!: (error: Error) => void;
      apiMock.updateTaskJournalSettings.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      choose(hearing, internal);
      choose(report, paid);
      fireEvent.click(save());
      expect(control(report).hasAttribute('disabled')).toBe(true);
      expect(control(cancellation).hasAttribute('disabled')).toBe(true);
      expect(control(hearing).hasAttribute('disabled')).toBe(true);
      await act(async () => { fail(new Error('HTTP 403: Настройки доступны администратору.')); });
      expect(toastMock.error).toHaveBeenCalledOnce();
      expect(toastMock.success).not.toHaveBeenCalled();
      expect(control(hearing).textContent).toContain(internal);
      expect(control(cancellation).textContent).toContain(internal);
      expect(control(report).textContent).toContain(paid);
      expect(save().disabled).toBe(false);
      fireEvent.click(save());
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledOnce());
      expect(apiMock.updateTaskJournalSettings.mock.calls[1][0].caseFinalReportBillingClassification).toBe('billable');
    });

    it('cannot overwrite stored settings with initial values after a failed load', async () => {
      apiMock.getTaskJournalSettings.mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValueOnce(initial);
      render(<TaskJournalSettings />);
      const retry = await screen.findByRole('button', { name: 'Повторить загрузку' });
      expect(save().disabled).toBe(true);
      fireEvent.click(save());
      expect(apiMock.updateTaskJournalSettings).not.toHaveBeenCalled();
      fireEvent.click(retry);
      await waitFor(() => expect(save().disabled).toBe(false));
      expect(control(hearing).textContent).toContain(paid);
      expect(control(cancellation).textContent).toContain(internal);
    });
  });

  it('saves an explicit contract-preserving opt-in with the other task settings', async () => {
    render(<TaskJournalSettings />);
    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(control);
    const listbox = screen.getByRole('listbox', { name: 'Изменение учёта договорных задач' });
    fireEvent.click(within(listbox).getByRole('option', { name: 'Разрешить менять учёт без изменения договора' }));
    expect(screen.getByText(/договор, его сумма, режим оплаты и прошлые начисления сохранятся/u)).toBeTruthy();
    expect(screen.getByText(/Задачи со счётом, оплатой или выплатой исполнителю сохраняются без изменений/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ contractTaskBillingMode: 'allowFutureClassification', taskCardWindowMode: 'modern', executorCompletionAllowedUserIds: [7] }),
    ));
  });

  it('loads the enabled contract mode and lets an administrator return to retaining tasks', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValueOnce({ ...settings, contractTaskBillingMode: 'allowFutureClassification' });
    render(<TaskJournalSettings />);
    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect(control.textContent).toContain('Разрешить менять учёт без изменения договора'));
    fireEvent.click(control);
    const listbox = screen.getByRole('listbox', { name: 'Изменение учёта договорных задач' });
    fireEvent.click(within(listbox).getByRole('option', { name: 'Не менять учёт договорных задач' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ contractTaskBillingMode: 'retainContractTasks' }),
    ));
  });

  it('preserves the chosen mode and reports a denied settings save without claiming success', async () => {
    apiMock.updateTaskJournalSettings.mockRejectedValueOnce(new Error('HTTP 403: Настройки доступны администратору.'));
    render(<TaskJournalSettings />);
    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(control);
    const listbox = screen.getByRole('listbox', { name: 'Изменение учёта договорных задач' });
    fireEvent.click(within(listbox).getByRole('option', { name: 'Разрешить менять учёт без изменения договора' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    expect(control.textContent).toContain('Разрешить менять учёт без изменения договора');
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledTimes(1);
  });

  it('uses the retaining mode if an unrecognised mode is returned after saving', async () => {
    apiMock.updateTaskJournalSettings.mockResolvedValueOnce({ ...settings, contractTaskBillingMode: 'unknown-after-save' });
    render(<TaskJournalSettings />);
    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(control);
    const listbox = screen.getByRole('listbox', { name: 'Изменение учёта договорных задач' });
    fireEvent.click(within(listbox).getByRole('option', { name: 'Разрешить менять учёт без изменения договора' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(control.textContent).toContain('Не менять учёт договорных задач');
  });

  it('keeps the contract mode disabled until the settings load completes', async () => {
    let finishLoad!: (value: TaskJournalSettingsDto) => void;
    apiMock.getTaskJournalSettings.mockReturnValueOnce(new Promise<TaskJournalSettingsDto>(resolve => { finishLoad = resolve; }));
    render(<TaskJournalSettings />);
    const control = screen.getByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    expect(control.hasAttribute('disabled')).toBe(true);
    await act(async () => { finishLoad(settings); });
    await waitFor(() => expect(control.hasAttribute('disabled')).toBe(false));
  });

  it('does not allow changing the contract mode while its save is pending', async () => {
    let finishSave!: (value: TaskJournalSettingsDto) => void;
    apiMock.updateTaskJournalSettings.mockReturnValueOnce(new Promise<TaskJournalSettingsDto>(resolve => { finishSave = resolve; }));
    render(<TaskJournalSettings />);
    const control = await screen.findByRole('combobox', { name: /^Изменение учёта договорных задач\. Выбрано:/u });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(control.hasAttribute('disabled')).toBe(true);
    await act(async () => { finishSave({ ...settings, contractTaskBillingMode: 'retainContractTasks' }); });
    await waitFor(() => expect(control.hasAttribute('disabled')).toBe(false));
    expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledTimes(1);
  });

  it('lets an administrator enable birthday greeting tasks', async () => {
    render(<TaskJournalSettings />);

    const toggle = await screen.findByRole('checkbox', { name: /Поздравлять клиентов/i });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ birthdayTaskAutomationEnabled: true }),
    ));
  });

  it('configures employee greetings and a shared assignee', async () => {
    render(<TaskJournalSettings />);

    fireEvent.click(await screen.findByRole('checkbox', { name: /Поздравлять сотрудников/i }));
    fireEvent.change(screen.getByLabelText('За сколько дней создать задачу'), { target: { value: '14' } });
    fireEvent.click(screen.getByRole('combobox', { name: /Ответственный за поздравления сотрудников и клиентов/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Иван Петров' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ employeeBirthdayTaskAutomationEnabled: true, birthdayTaskLeadDays: 14, birthdayTaskAssigneeUserId: 8 }),
    ));
  });

  it('lets an administrator appoint the owner of final court reports', async () => {
    render(<TaskJournalSettings />);

    fireEvent.click(await screen.findByRole('combobox', { name: /Ответственный за итоговые отчёты/u }));
    fireEvent.click(screen.getByRole('option', { name: 'Иван Петров' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ caseFinalReportAssigneeUserId: 8 }),
    ));
  });

  it('lets an administrator appoint a shared leader for court notifications', async () => {
    render(<TaskJournalSettings />);

    fireEvent.click(await screen.findByRole('combobox', { name: /Руководитель для судебных уведомлений/u }));
    fireEvent.click(screen.getByRole('option', { name: 'Иван Петров' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ courtEventLeaderUserId: 8 }),
    ));
  });

  it('lets an administrator customize task sticker labels and colors', async () => {
    render(<TaskJournalSettings />);

    const shortLabel = await screen.findByRole('textbox', { name: 'Обычный приоритет: короткое название' });
    fireEvent.change(shortLabel, { target: { value: 'СРЕДНИЙ' } });
    fireEvent.change(screen.getByLabelText('Обычный приоритет: фон'), { target: { value: '#fef3c7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        stickerStyles: expect.objectContaining({
          'priority.normal': expect.objectContaining({
            shortLabel: 'СРЕДНИЙ',
            backgroundColor: '#fef3c7',
          }),
        }),
      }),
    ));
  });

  it('lets an administrator configure the daily automation schedule', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValue({
      ...settings,
      caseInactivityAutomationEnabled: true,
    });
    render(<TaskJournalSettings />);

    const runTime = await screen.findByLabelText('Время автоматического запуска');
    expect(screen.getByRole('spinbutton', { name: /Дневной лимит новых задач/i })).toBeTruthy();
    fireEvent.change(runTime, { target: { value: '16:45' } });
    fireEvent.change(screen.getByLabelText('Часовой пояс запуска'), {
      target: { value: 'Asia/Novosibirsk' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => expect(apiMock.updateTaskJournalSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        caseInactivityRunLocalTime: '16:45',
        caseInactivityScheduleTimeZone: 'Asia/Novosibirsk',
      }),
    ));
  });

  it('shows the actual first, repeat and critical escalation rules', async () => {
    render(<TaskJournalSettings />);

    const stages = await screen.findByLabelText('Этапы автоконтроля');
    expect(within(stages).getByText('Через 14 дн. без активности')).toBeTruthy();
    expect(within(stages).getByText('Через 2 дн. после контроля')).toBeTruthy();
    expect(within(stages).getByText('Через 4 дн. или при 30 дн. тишины')).toBeTruthy();
  });

  it('shows diagnostics that match the daily limit and unavailable assignees', async () => {
    apiMock.getTaskJournalAutomationDiagnostics.mockResolvedValue({
      enabled: true,
      inactivityDays: 14,
      escalationDays: 30,
      limit: 10,
      defaultAssigneeUserId: 8,
      defaultAssigneeName: 'Иван Петров',
      defaultAssigneeAvailable: false,
      escalationUserId: null,
      escalationUserName: '',
      visibleCandidateCount: 12,
      nextRunCandidateCount: 10,
      deferredByLimitCount: 2,
      visibleUnassignedCount: 3,
      visibleEscalationCandidateCount: 4,
      createdTaskCountLast7Days: 6,
      scheduleDueNow: false,
      nextScheduledRunAt: '2026-09-18T02:00:00.000Z',
      lastCreatedAt: null,
      lastCreatedDescription: null,
    });
    render(<TaskJournalSettings />);

    const cards = await screen.findByTestId('case-inactivity-diagnostics-cards');
    expect(within(cards).getByText('Готово сейчас').parentElement?.textContent).toContain('12');
    expect(within(cards).getByText('Создаст за запуск').parentElement?.textContent).toContain('10');
    expect(within(cards).getByText('Создаст за запуск').parentElement?.textContent).toContain('С учётом дневного лимита');
    expect(within(cards).getByText('Останется в очереди').parentElement?.textContent).toContain('2');
    expect(within(cards).getByText('Без исполнителя').parentElement?.textContent).toContain('3');
    expect(cards.querySelectorAll('.pp-automation-diagnostics-card-warning')).toHaveLength(2);
    const unavailableAssignee = screen.getByText('Иван Петров — сейчас недоступен');
    expect(unavailableAssignee.classList.contains('pp-automation-diagnostics-warning-text')).toBe(true);
    expect(screen.getByText('Следующий плановый запуск')).toBeTruthy();
    expect(screen.getByText(/Europe\/Moscow/)).toBeTruthy();
  });

  it('previews how many cases will match unsaved inactivity thresholds', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValue({
      ...settings,
      caseInactivityAutomationEnabled: true,
      caseInactivityLimit: 5,
    });
    render(<TaskJournalSettings />);

    const inactivityDays = await screen.findByRole('spinbutton', { name: /Период без движения/i });
    fireEvent.change(inactivityDays, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Рассчитать влияние' }));

    await waitFor(() => expect(apiMock.previewTaskJournalCaseAutomation).toHaveBeenCalledWith(10, 30, 0, 5));
    const result = await screen.findByTestId('case-inactivity-preview-result');
    expect(result.textContent).toContain('12');
    expect(result.textContent).toContain('3');

    const breakdown = screen.getByTestId('case-inactivity-preview-breakdown');
    const runPlan = screen.getByTestId('case-inactivity-preview-run-plan');
    const panel = screen.getByTestId('case-inactivity-preview-panel');
    expect(panel.classList.contains('pp-automation-preview')).toBe(true);
    expect(panel.querySelectorAll('.pp-automation-preview-card')).toHaveLength(9);
    expect(within(panel).getByText('Безопасный расчёт: задачи не создаются, настройки не сохраняются')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Рассчитать влияние' }).classList.contains('pp-automation-preview-action')).toBe(true);
    expect(within(breakdown).getByText('Проверено дел')).toBeTruthy();
    expect(within(breakdown).getByText('40')).toBeTruthy();
    expect(within(breakdown).getByText('Есть активная задача')).toBeTruthy();
    expect(within(breakdown).getByText('9')).toBeTruthy();
    const unassignedCard = within(breakdown).getByRole('button', { name: 'Нет исполнителя: 1. Показать дела' });
    expect(unassignedCard.classList.contains('pp-automation-preview-card-warning')).toBe(true);
    expect(within(breakdown).getByRole('button', { name: 'Было недавнее движение: 5. Показать дела' })).toBeTruthy();
    expect(within(breakdown).getByText('Исключены по статусу')).toBeTruthy();
    expect(within(breakdown).getByText('8')).toBeTruthy();
    expect(within(breakdown).getByText('Автоконтроль выключен')).toBeTruthy();
    expect(within(breakdown).getByText('4')).toBeTruthy();
    expect(within(breakdown).getByText('Ответственный в отпуске')).toBeTruthy();
    expect(within(breakdown).getByText('2')).toBeTruthy();
    expect(within(runPlan).getByText('Ближайший запуск')).toBeTruthy();
    expect(within(runPlan).getByText('5')).toBeTruthy();
    expect(within(runPlan).getByText('Останется в очереди')).toBeTruthy();
    expect(within(runPlan).getByText('7')).toBeTruthy();
    expect(within(runPlan).getByText('Новых задач при дневном лимите 5')).toBeTruthy();
    const criticalCard = within(breakdown).getByRole('button', { name: 'Достигнут критический срок: 3. Показать дела' });
    expect(criticalCard.classList.contains('pp-automation-preview-card-critical')).toBe(true);
    fireEvent.click(criticalCard);
    await waitFor(() => expect(apiMock.getTaskJournalAutomationPreviewDetails).toHaveBeenCalledWith({
      inactivityDays: 14,
      escalationDays: 30,
      defaultAssigneeUserId: 0,
      category: 'criticalCandidate',
      offset: 0,
      limit: 20,
    }));

    fireEvent.change(inactivityDays, { target: { value: '11' } });
    expect(screen.queryByTestId('case-inactivity-preview-breakdown')).toBeNull();
  });

  it('includes the unsaved fallback assignee in preview and invalidates stale results', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValue({
      ...settings,
      caseInactivityAutomationEnabled: true,
    });
    render(<TaskJournalSettings />);

    const fallbackAssignee = await screen.findByRole('combobox', { name: /Резервный исполнитель/i });
    fireEvent.click(fallbackAssignee);
    fireEvent.click(screen.getByRole('option', { name: 'Иван Петров' }));
    fireEvent.click(screen.getByRole('button', { name: 'Рассчитать влияние' }));

    await waitFor(() => expect(apiMock.previewTaskJournalCaseAutomation).toHaveBeenCalledWith(14, 30, 8, 25));
    expect(await screen.findByTestId('case-inactivity-preview-breakdown')).toBeTruthy();

    fireEvent.click(fallbackAssignee);
    fireEvent.click(screen.getByRole('option', { name: 'Ответственный по делу' }));
    expect(screen.queryByTestId('case-inactivity-preview-breakdown')).toBeNull();
  });

  it('invalidates the preview when the unsaved daily limit changes', async () => {
    apiMock.getTaskJournalSettings.mockResolvedValue({
      ...settings,
      caseInactivityAutomationEnabled: true,
    });
    render(<TaskJournalSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Рассчитать влияние' }));
    expect(await screen.findByTestId('case-inactivity-preview-run-plan')).toBeTruthy();

    fireEvent.change(screen.getByRole('spinbutton', { name: /Дневной лимит новых задач/i }), {
      target: { value: '10' },
    });
    expect(screen.queryByTestId('case-inactivity-preview-run-plan')).toBeNull();
  });

  it('pages and searches case explanations before navigating to a case', async () => {
    const onOpenCase = vi.fn();
    apiMock.getTaskJournalAutomationPreviewDetails
      .mockResolvedValueOnce({
        category: 'activeTask',
        inactivityDays: 14,
        escalationDays: 30,
        totalCount: 2,
        offset: 0,
        limit: 20,
        items: [{
          clientCaseId: 601,
          clientCaseTitle: 'Дело с первой активной задачей',
          clientId: 51,
          clientName: 'Первый клиент',
          legalEntityId: null,
          legalEntityName: '',
          responsibleName: 'Анна Ответственная',
          explanation: 'По делу есть активные задачи: 1.',
          lastActivityAt: '2026-09-10T08:00:00Z',
          lastActivitySource: 'task',
          firstControlDueAt: '2026-09-24T08:00:00Z',
          criticalControlDueAt: '2026-10-10T08:00:00Z',
        }],
      })
      .mockResolvedValueOnce({
        category: 'activeTask',
        inactivityDays: 14,
        escalationDays: 30,
        totalCount: 2,
        offset: 1,
        limit: 20,
        items: [{
          clientCaseId: 602,
          clientCaseTitle: 'Дело со второй активной задачей',
          clientId: 52,
          clientName: 'Второй клиент',
          legalEntityId: null,
          legalEntityName: '',
          responsibleName: '',
          explanation: 'По делу есть активные задачи: 2.',
          lastActivityAt: '2026-09-11T09:00:00Z',
          lastActivitySource: 'taskComment',
        }],
      })
      .mockResolvedValueOnce({
        category: 'activeTask',
        inactivityDays: 14,
        escalationDays: 30,
        totalCount: 1,
        offset: 0,
        limit: 20,
        items: [{
          clientCaseId: 602,
          clientCaseTitle: 'Дело со второй активной задачей',
          clientId: 52,
          clientName: 'Второй клиент',
          legalEntityId: null,
          legalEntityName: '',
          responsibleName: '',
          explanation: 'По делу есть активные задачи: 2.',
          lastActivityAt: '2026-09-11T09:00:00Z',
          lastActivitySource: 'taskComment',
        }],
      })
      .mockRejectedValueOnce(new Error('Сервис временно недоступен'))
      .mockResolvedValueOnce({
        category: 'activeTask',
        inactivityDays: 14,
        escalationDays: 30,
        totalCount: 1,
        offset: 0,
        limit: 20,
        items: [{
          clientCaseId: 603,
          clientCaseTitle: 'Дело после восстановления запроса',
          clientId: 53,
          clientName: 'Третий клиент',
          legalEntityId: null,
          legalEntityName: '',
          responsibleName: 'Иван Ответственный',
          explanation: 'По делу есть активная задача после восстановления.',
          lastActivityAt: '2026-09-12T10:00:00Z',
          lastActivitySource: 'task',
        }],
      });
    render(<TaskJournalSettings onOpenCase={onOpenCase} />);

    await screen.findByRole('button', { name: 'Рассчитать влияние' });
    fireEvent.click(screen.getByRole('button', { name: 'Рассчитать влияние' }));
    await screen.findByTestId('case-inactivity-preview-breakdown');
    fireEvent.click(screen.getByRole('button', { name: 'Есть активная задача: 9. Показать дела' }));

    const details = await screen.findByTestId('case-inactivity-preview-details');
    expect(within(details).getByText('Дело с первой активной задачей')).toBeTruthy();
    expect(within(details).getByText('По делу есть активные задачи: 1.')).toBeTruthy();
    expect(within(details).getByText(/Порог первого контроля:/).textContent).not.toContain('—');
    expect(within(details).getByText(/Критический порог:/).textContent).not.toContain('—');
    expect(within(details).getByText(/Последняя контрольная точка:.*задача/)).toBeTruthy();
    expect(apiMock.getTaskJournalAutomationPreviewDetails).toHaveBeenNthCalledWith(1, {
      inactivityDays: 14,
      escalationDays: 30,
      defaultAssigneeUserId: 0,
      category: 'activeTask',
      offset: 0,
      limit: 20,
    });

    fireEvent.click(within(details).getByRole('button', { name: 'Показать ещё' }));
    expect(await within(details).findByText('Дело со второй активной задачей')).toBeTruthy();
    expect(apiMock.getTaskJournalAutomationPreviewDetails).toHaveBeenNthCalledWith(2, {
      inactivityDays: 14,
      escalationDays: 30,
      defaultAssigneeUserId: 0,
      category: 'activeTask',
      offset: 1,
      limit: 20,
    });

    fireEvent.change(within(details).getByRole('searchbox', { name: 'Поиск дел в выбранной категории' }), {
      target: { value: '  Второй клиент  ' },
    });
    fireEvent.click(within(details).getByRole('button', { name: 'Найти' }));

    await waitFor(() => expect(apiMock.getTaskJournalAutomationPreviewDetails).toHaveBeenNthCalledWith(3, {
      inactivityDays: 14,
      escalationDays: 30,
      defaultAssigneeUserId: 0,
      category: 'activeTask',
      search: 'Второй клиент',
      offset: 0,
      limit: 20,
    }));
    expect(await within(details).findByText('По запросу показано 1 из 1')).toBeTruthy();
    expect(within(details).queryByText('Дело с первой активной задачей')).toBeNull();
    expect(within(details).getByText('Дело со второй активной задачей')).toBeTruthy();

    fireEvent.click(within(details).getByRole('button', { name: 'Открыть дело' }));
    expect(onOpenCase).toHaveBeenCalledWith(602, 52);

    fireEvent.change(within(details).getByRole('searchbox', { name: 'Поиск дел в выбранной категории' }), {
      target: { value: 'Недоступный запрос' },
    });
    fireEvent.click(within(details).getByRole('button', { name: 'Найти' }));

    const inlineError = await within(details).findByRole('alert');
    expect(inlineError.textContent).toContain('Сервис временно недоступен');
    expect(inlineError.classList.contains('pp-automation-preview-error')).toBe(true);
    expect(within(details).getByText('Дело со второй активной задачей')).toBeTruthy();
    expect(within(details).getByText('По запросу показано 1 из 1')).toBeTruthy();
    expect(within(details).queryByText(/По запросу «Недоступный запрос»/)).toBeNull();

    fireEvent.click(within(details).getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(apiMock.getTaskJournalAutomationPreviewDetails).toHaveBeenNthCalledWith(5, {
      inactivityDays: 14,
      escalationDays: 30,
      defaultAssigneeUserId: 0,
      category: 'activeTask',
      search: 'Недоступный запрос',
      offset: 0,
      limit: 20,
    }));
    expect(await within(details).findByText('Дело после восстановления запроса')).toBeTruthy();
    expect(within(details).queryByRole('alert')).toBeNull();
    expect(within(details).queryByText('Дело со второй активной задачей')).toBeNull();
  });
});
