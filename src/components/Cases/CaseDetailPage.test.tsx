import { ToastProvider } from '../../contexts/ToastContext';
import * as csv from '../../utils/csv';
import * as uploadStatusPanel from './CaseDocumentUploadStatusPanel';
import * as downloads from '../../utils/downloadBlob';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { documentCopyTestSession } from '../../test/documentCopySession';
import { captureAuthSessionIdentity } from '../../services/authService';
import { USER_NOTIFICATIONS_EVENT } from '../../utils/userNotifications';
import { StrictMode, useState } from 'react';

function detailViewStateKey(caseId: number) {
  return `pp.case-detail.${caseId}.view.v2.${encodeURIComponent(captureAuthSessionIdentity().actor!)}`;
}
import { ApiHttpFailure, apiService, type CaseYandexDiskListingDto, type ContactDirectoryItemDto } from '../../services/api';
import type { ClientCase, ClientCaseRelatedParty, ClientCaseCourtEvent, ClientCaseDocument, ClientCaseWorkOrder, ClientCaseCourtComplaint, ExternalWorkOrderApprovalPreview, ExternalWorkOrderApprovalStatus } from '../../types';
import type { TaskJournalItem } from '../../utils/taskJournalStore';
import { CaseDetailPage, CourtSourceProvenance, type CaseDetailNavigation } from './CaseDetailPage';
const detailAuth = vi.hoisted(() => ({ user: { id: 7, role: { id: 10 } } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => detailAuth }));

function mockWorkOrderPrintTab() {
  const tab = {
    opener: window as Window | null,
    document: document.implementation.createHTMLDocument(),
    location: { replace: vi.fn() },
    close: vi.fn(),
    closed: false,
  };
  const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  onTestFinished(() => open.mockRestore());
  return { tab, open };
}

function createJournalEvent(overrides: Partial<ClientCaseCourtEvent> = {}): ClientCaseCourtEvent {
  return { id: 80, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание', title: 'Заседание',
    scheduledAt: '2026-10-12T09:30:00Z', allDay: false, courtInstance: 'first', courtInstanceLabel: 'Первая инстанция',
    movementStatus: 'scheduled', movementStatusLabel: 'Назначено', sourceType: 'manual',
    createdAt: '2026-10-01T00:00:00Z', isOverdue: false, canRecordHearingOutcome: false, ...overrides };
}

function createCaseDocument(overrides: Partial<ClientCaseDocument> = {}): ClientCaseDocument {
  return { id: 7, clientCaseId: 15, documentKey: 'claim', version: 1,
    documentType: 'Заявление', status: 'Готово', originalFileName: 'Заявление.docx',
    contentType: 'application/pdf', sizeBytes: 1024, uploadedByName: 'Синтетический автор',
    uploadedAt: '2026-05-02T10:00:00Z', isLatestVersion: true, ...overrides };
}

function mockCaseTaskServer(items: TaskJournalItem[]) {
  const active = items.filter((item) => item.status !== 'done' && item.status !== 'cancelled');
  const overdue = active.filter((item) => Date.parse(item.dueAt) < Date.now());
  const completed = items.filter((item) => item.status === 'done' || item.status === 'cancelled');
  vi.mocked(apiService.getTaskJournalSummary).mockResolvedValue({
    total: items.length, completed: completed.length, active: active.length, overdue: overdue.length,
    today: 0, highPriority: 0, unbilled: 0,
  });
  vi.mocked(apiService.getTaskJournalItems).mockImplementation(async (query) => {
    const selected = query?.status === 'active' ? active : query?.status === 'overdue' ? overdue
      : query?.status === 'completed' ? completed : items;
    const page = query?.page ?? 1;
    const pageSize = query?.pageSize ?? 50;
    return { items: selected.slice((page - 1) * pageSize, page * pageSize), total: selected.length, page, pageSize };
  });
}

async function openDocumentDetails(fileName = 'Заявление.docx') {
  const name = `Сведения и действия документа ${fileName}`;
  const toggle = await screen.findByRole('button', { name });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return screen.getByRole('region', { name });
}

function setupDocumentUser() {
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  onTestFinished(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  });
  return userEvent.setup();
}

const dialogMock = vi.hoisted(() => ({
  confirm: vi.fn(),
  prompt: vi.fn(),
}));

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  getAuthToken: () => 'owned-form-session',
  apiService: {
    getCaseV2: vi.fn(),
    updateCaseV2: vi.fn(),
    reviewCasePosition: vi.fn(),
    getCasePositionTemplates: vi.fn(),
    createCasePositionTemplate: vi.fn(),
    updateCasePositionTemplate: vi.fn(),
    archiveCasePositionTemplate: vi.fn(),
    confirmNextHearing: vi.fn(),
    getCurrentCaseAppealDecision: vi.fn(),
    createCaseAppealTask: vi.fn(),
    getActResponsibles: vi.fn(),
    getTaskJournalItems: vi.fn(),
    getTaskJournalSummary: vi.fn(),
    bulkUpdateTaskJournalItems: vi.fn(),
    getTaskJournalSettings: vi.fn(),
    getTaskJournalAssignees: vi.fn(),
    getCaseRelatedParties: vi.fn(),
    getClients: vi.fn(),
    getClientsV2: vi.fn(),
    getLegalEntitiesPaged: vi.fn(),
    getLegalEntityDirectoryPage: vi.fn(),
    getContacts: vi.fn(),
    createExternalContact: vi.fn(),
    getLegalEntities: vi.fn(),
    getCaseDocument: vi.fn(),
    getCaseDocuments: vi.fn(),
    getCaseJournal: vi.fn(),
    saveCaseJournal: vi.fn(),
    getCaseYandexDiskFolder: vi.fn(),
    getCaseYandexDiskBindingOptions: vi.fn(),
    bindCaseYandexDiskFolder: vi.fn(),
    listCaseYandexDiskFolder: vi.fn(),
    downloadCaseYandexDiskFile: vi.fn(),
    getPendingCaseDocumentUploads: vi.fn(),
    retireCaseDocumentUpload: vi.fn(),
    getCaseDocumentUploadStates: vi.fn(),
    getCaseHearingPreparation: vi.fn(),
    updateCaseHearingPreparation: vi.fn(),
    getCaseDocumentTemplates: vi.fn(),
    getCaseDocumentTypes: vi.fn(),
    getDocumentStatuses: vi.fn(),
    createTaskJournalCaseAutomationTask: vi.fn(),
    getTaskBillingContext: vi.fn(async (params: { clientCaseId: number; clientId?: number; legalEntityId?: number }) => ({ ...params, clientCaseTitle: 'Дело', contracts: [] })),
    createTaskJournalItem: vi.fn(),
    bulkUpdateCases: vi.fn(),
    generateCaseDocumentTemplate: vi.fn(),
    uploadCaseDocument: vi.fn(),
    uploadCaseDocumentVersion: vi.fn(),
    downloadCaseDocument: vi.fn(),
    uploadCaseDocumentToYandexDisk: vi.fn(),
    getMessengerDocumentDeliveryConfiguration: vi.fn(),
    updateCaseDocument: vi.fn(),
    deleteCaseDocument: vi.fn(),
    addCaseHistoryEntry: vi.fn(),
    getCaseConversation: vi.fn(),
    getCaseConversationFeed: vi.fn(),
    getCaseTaskConversation: vi.fn(),
    addCaseConversationEntry: vi.fn(),
    getHearingTaskReview: vi.fn(async (caseId: number) => ({ caseId, showHearingWizard: false, suggestHigherCourt: true, items: [] })),
    runCaseCourtSync: vi.fn(),
    searchCaseCourtSyncCases: vi.fn(),
    bindCaseCourtSyncCase: vi.fn(),
    detachCaseCourtSyncCase: vi.fn(),
    getCaseCourtSyncLogs: vi.fn(),
    getCourtMonitoringStatus: vi.fn(),
    setCourtSyncMonitoring: vi.fn(),
    getCaseCourtDirectory: vi.fn(),
    getCaseCourtInstances: vi.fn(),
    updateCaseCourtInstance: vi.fn(),
    createCaseCourtComplaint: vi.fn(),
    updateCaseCourtComplaint: vi.fn(),
    archiveCaseCourtComplaint: vi.fn(),
    getCaseCourtEvents: vi.fn(),
    recordCaseHearingOutcome: vi.fn(),
    createCaseCourtEvent: vi.fn(),
    updateCaseCourtEvent: vi.fn(),
    getCaseCourtEventHistory: vi.fn(),
    getCaseCourtParties: vi.fn(),
    createCaseCourtParty: vi.fn(),
    archiveCaseCourtParty: vi.fn(),
    getCaseProceduralDeadlines: vi.fn(),
    calculateCaseProceduralDeadline: vi.fn(),
    createCaseProceduralDeadline: vi.fn(),
    updateCaseProceduralDeadline: vi.fn(),
    closeCaseProceduralDeadline: vi.fn(),
    getCaseTimeline: vi.fn(),
    getCaseFinance: vi.fn(),
    getCaseFinanceRegistry: vi.fn(),
    exportCaseFinanceRegistry: vi.fn(),
    getInvoices: vi.fn(),
    exportCaseFinanceCsv: vi.fn(),
    getCourtRecoveries: vi.fn(),
    setCourtRecoveryPayment: vi.fn(),
    removeCourtRecoveryPayment: vi.fn(),
    getClientCaseFinanceSummaries: vi.fn(),
    getLegalEntityCaseFinanceSummaries: vi.fn(),
    getCaseWorkOrder: vi.fn(),
    getFeatureFlags: vi.fn(),
    getExternalWorkOrderApproval: vi.fn(),
    previewExternalWorkOrderApproval: vi.fn(),
    getExternalWorkOrderApprovalHistory: vi.fn(),
    createExternalWorkOrderApproval: vi.fn(),
    revokeExternalWorkOrderApproval: vi.fn(),
    createCaseWorkOrder: vi.fn(),
    updateCaseWorkOrder: vi.fn(),
    deleteCaseWorkOrder: vi.fn(),
    addCaseWorkOrderItem: vi.fn(),
    updateCaseWorkOrderItem: vi.fn(),
    deleteCaseWorkOrderItem: vi.fn(),
    createCaseWorkOrderInvoice: vi.fn(),
    createCaseWorkOrderAct: vi.fn(),
    createCaseWorkOrderContract: vi.fn(),
    submitCaseWorkOrderApproval: vi.fn(),
    approveCaseWorkOrder: vi.fn(),
    requestCaseWorkOrderRevision: vi.fn(),
    getCaseWorkOrderPrintHtml: vi.fn(),
    generateCaseWorkOrderDocument: vi.fn(),
    getObjectAuditHistory: vi.fn(),
    addCaseRelatedParty: vi.fn(),
    deleteCaseRelatedParty: vi.fn(),
    requestCaseAccess: vi.fn(),
    markCaseActivity: vi.fn(),
    getUserSetting: vi.fn(),
  },
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => dialogMock,
}));

function createCase(overrides: Partial<ClientCase> = {}): ClientCase {
  return {
    id: 15,
    clientId: 12,
    legalEntityId: null,
    client: {
      id: 12,
      name: 'Земцов Виктор Александрович',
      email: '',
      phone: '',
      company: '',
      address: '',
      notes: '',
      createdAt: '2026-05-01T00:00:00Z',
      isActive: true,
    },
    caseNumber: '2026-015',
    title: 'ЗЕМЦОВ - банкротство',
    description: 'Подготовка дела',
    status: 'Open',
    priority: 'high',
    caseType: 'Банкротство',
    stage: 'Судебное производство',
    responsibleUserName: 'Кожеваткин Андрей Владимирович',
    responsibleUserId: 7,
    dueDate: '2026-06-15',
    nextHearingAt: '2026-05-20T09:30:00Z',
    courtName: 'Арбитражный суд Самарской области',
    courtCaseNumber: 'А55-12345/2026',
    courtUrl: 'https://kad.arbitr.ru/card',
    appealDeadlineAt: '2026-07-01',
    feeAmount: 150000,
    incomeTotal: 50000,
    incomePaid: 35000,
    incomeOutstanding: 15000,
    incomeCount: 2,
    expenseTotal: 10000,
    expensePaid: 5000,
    expenseOutstanding: 5000,
    taskSummaryVisibility: 'full',
    openTaskCount: 1,
    completedTaskCount: 1,
    overdueTaskCount: 1,
    taskProgressPercent: 50,
    claimant: 'Истец',
    defendant: 'Ответчик',
    strategy: 'План действий',
    documentsSummary: 'Есть заявление',
    eventHistory: 'Создано дело\nМассовое изменение',
    createdAt: '2026-05-01T10:00:00Z',
    ...overrides,
  } as ClientCase;
}

function createTask(overrides: Partial<TaskJournalItem> = {}): TaskJournalItem {
  return {
    id: 101,
    clientId: 12,
    clientCaseId: 15,
    objectName: 'ЗЕМЦОВ - банкротство',
    title: 'Проверить движение по делу',
    description: '',
    assigneeName: 'Кожеваткин Андрей Владимирович',
    authorName: 'Администратор',
    dueAt: '2026-05-20T10:00:00Z',
    plannedDurationMinutes: 60,
    type: 'control',
    priority: 'high',
    status: 'inProgress',
    result: '',
    reminders: [],
    channels: [],
    tags: [],
    createdAt: '2026-05-10T10:00:00Z',
    updatedAt: '2026-05-10T10:00:00Z',
    ...overrides,
  };
}

describe('CourtSourceProvenance', () => {
  it('shows the official source, check time and a safe source link', () => {
    render(
      <CourtSourceProvenance
        item={{
          sourceType: 'sudrf',
          sourceUrl: 'https://example.sudrf.ru/modules.php?name=sud_delo',
          sourceCheckedAt: '2026-07-29T12:30:00Z',
          sourceConfidence: 'official-source',
        }}
      />,
    );

    expect(screen.getByText('ГАС «Правосудие»')).toBeTruthy();
    expect(screen.getByText('официальный источник')).toBeTruthy();
    expect(screen.getByText(/проверено/u)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Открыть источник' }).getAttribute('href'))
      .toBe('https://example.sudrf.ru/modules.php?name=sud_delo');
  });

  it('does not render provenance for a regular manual object', () => {
    const { container } = render(<CourtSourceProvenance item={{ sourceType: 'manual' }} />);
    expect(container.innerHTML).toBe('');
  });

  it('shows a user-facing label for a deadline linked to a court event', () => {
    render(<CourtSourceProvenance item={{ sourceType: 'court-event', sourceConfidence: 'manual' }} />);

    expect(screen.getByText('Судебное событие')).toBeTruthy();
    expect(screen.getByText('внесено вручную')).toBeTruthy();
    expect(screen.queryByText('court-event')).toBeNull();
  });
});

describe('CaseDetailPage', () => {

  async function prepareCourtWrite(action: 'instance' | 'complaint' | 'event' | 'party' | 'archive-party' | 'deadline' | 'close-deadline') {
    await openCourtCommands();
    const section = (name: string) => within(screen.getByRole('heading', { name }).closest('section')!);
    if (action === 'instance') return { request: vi.mocked(apiService.updateCaseCourtInstance), button: screen.getByRole('button', { name: 'Сохранить инстанцию' }) };
    if (action === 'complaint') {
      fireEvent.change(section('Жалобы и частные жалобы').getByLabelText('Название'), { target: { value: 'Current complaint' } });
      return { request: vi.mocked(apiService.createCaseCourtComplaint), button: screen.getByRole('button', { name: 'Добавить жалобу' }) };
    }
    if (action === 'event') {
      const date = screen.getByLabelText('Дата и время');
      fireEvent.change(date, { target: { value: '2026-12-01T10:00' } });
      return { request: vi.mocked(apiService.createCaseCourtEvent), button: within(date.closest('section')!).getAllByRole('button', { name: 'Добавить' }).at(-1)! };
    }
    if (action === 'party') {
      const parties = section('Стороны процесса');
      fireEvent.change(parties.getByLabelText('Сторона'), { target: { value: 'Current party' } });
      return { request: vi.mocked(apiService.createCaseCourtParty), button: within(parties.getByLabelText('Сторона').closest('.grid') as HTMLElement).getByRole('button', { name: 'Добавить' }) };
    }
    if (action === 'archive-party') return { request: vi.mocked(apiService.archiveCaseCourtParty), button: section('Стороны процесса').getByRole('button', { name: 'Архив' }) };
    if (action === 'deadline') {
      const deadlines = section('Процессуальные сроки 2.0');
      fireEvent.change(deadlines.getByLabelText('Дата', { exact: true }), { target: { value: '2026-12-10' } });
      return { request: vi.mocked(apiService.createCaseProceduralDeadline), button: deadlines.getByRole('button', { name: 'Добавить' }) };
    }
    dialogMock.prompt.mockResolvedValue('Current closure');
    return { request: vi.mocked(apiService.closeCaseProceduralDeadline), button: section('Процессуальные сроки 2.0').getAllByRole('button', { name: 'Закрыть' })[0] };
  }

  const courtWriteCases = ['instance', 'complaint', 'event', 'party', 'archive-party', 'deadline', 'close-deadline'] as const;

  it.each(courtWriteCases)('court write owner: cached %s control cannot write for a replaced login', async action => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { request, button } = await prepareCourtWrite(action);
    session.replace(); fireEvent.click(button);
    await act(async () => {});
    expect(request).not.toHaveBeenCalled();
    expect(dialogMock.prompt).not.toHaveBeenCalled();
  });

  it.each(courtWriteCases)('court write owner: pending %s excludes a duplicate and header save', async action => {
    const { request, button } = await prepareCourtWrite(action);
    request.mockReturnValue(new Promise<never>(() => {}));
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Сохранить' }).matches(':disabled')).toBe(true);
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Проверить суд по делу' }).matches(':disabled')).toBe(true);
  });

  it.each(courtWriteCases)('court write owner: late %s failure remains outside a replaced login', async action => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { request, button } = await prepareCourtWrite(action);
    let reject!: (error: Error) => void;
    request.mockReturnValue(new Promise<never>((_, fail) => { reject = fail; }));
    fireEvent.click(button);
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    session.replace();
    await act(async () => { reject(new Error('Private old court write')); });
    expect(document.body.textContent).not.toContain('Private old court write');
  });


  it.each(['login', 'actor', 'logout'] as const)('court prompt owner: %s cancels manual confirmation before the sync request', async mode => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    await openCourtCommands();
    let finish!: (value: string | null) => void;
    dialogMock.prompt.mockReturnValue(new Promise<string | null>(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /Зафиксировать вручную/u }));
    session.replace(mode);
    await act(async () => { finish('Old manual comment'); });
    expect(apiService.runCaseCourtSync).not.toHaveBeenCalled();
  });

  it.each(['login', 'actor', 'logout'] as const)('court prompt owner: %s cancels a pending deadline closure', async mode => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { button } = await prepareCourtWrite('close-deadline');
    let finish!: (value: string | null) => void;
    dialogMock.prompt.mockReturnValue(new Promise<string | null>(resolve => { finish = resolve; }));
    fireEvent.click(button); session.replace(mode);
    await act(async () => { finish('Old closure'); });
    expect(apiService.closeCaseProceduralDeadline).not.toHaveBeenCalled();
  });

  it('court prompt owner: cancellation releases the form for one explicit deadline retry', async () => {
    const { button } = await prepareCourtWrite('close-deadline');
    dialogMock.prompt.mockResolvedValueOnce(null).mockResolvedValueOnce(' Current closure ');
    fireEvent.click(button); await act(async () => {});
    expect(apiService.closeCaseProceduralDeadline).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Сохранить' }).matches(':disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(apiService.closeCaseProceduralDeadline).toHaveBeenCalledExactlyOnceWith(15, 31, 'Current closure'));
  });

  it.each(['instance', 'complaint', 'event', 'party', 'deadline'] as const)('court response owner: %s cannot adopt a response belonging to another case', async action => {
    const { request, button } = await prepareCourtWrite(action);
    // The foreign owner must be rejected before any remaining response fields are read.
    request.mockReturnValue(Promise.resolve({ id: 999, clientCaseId: 16 }) as Promise<never>);
    fireEvent.click(button);
    await screen.findByText('Не удалось подтвердить данные текущего дела.');
    expect(screen.queryByText('Сторона процесса добавлена.')).toBeNull();
    expect(screen.queryByText('Жалоба добавлена.')).toBeNull();
    expect(screen.queryByText('Судебное событие добавлено.')).toBeNull();
    expect(screen.queryByText('Процессуальный срок добавлен.')).toBeNull();
  });

  it.each(['party', 'event', 'deadline', 'complaint'] as const)('court current command: %s sends the existing payload once and reports success', async action => {
    const { request, button } = await prepareCourtWrite(action);
    fireEvent.click(button);
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    const success = { party: 'Сторона процесса добавлена.', event: 'Судебное событие добавлено.', deadline: 'Процессуальный срок добавлен.', complaint: 'Жалоба добавлена.' };
    expect(await screen.findByText(success[action])).toBeTruthy();
  });



  it.each([401, 403])('court permission response: HTTP %s closes the unconfirmed case and rejects cached writes', async status => {
    const { request, button } = await prepareCourtWrite('party');
    request.mockRejectedValue(new Error(`HTTP ${status} Access denied`));
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText('ЗЕМЦОВ - банкротство')).toBeNull());
    fireEvent.click(button);
    expect(request).toHaveBeenCalledOnce();
  });

  it('saves an arbitration card for the selected instance only and does not offer UID search', async () => {
    await openCourtCommands();
    fireEvent.change(screen.getByLabelText('Тип судопроизводства'), { target: { value: 'kad' } });
    const source = screen.getByLabelText('Ссылка на источник');
    const link = 'https://kad.arbitr.ru/Card/11111111-1111-1111-1111-111111111111';
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить ссылку КАД в инстанции' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Найти' }).disabled).toBe(true);
    for (const value of [link.replace('kad.arbitr.ru', 'kad.arbitr.ru.example.test'), 'https://kad.arbitr.ru/', link.replace('https:', 'http:')]) {
      fireEvent.change(source, { target: { value } });
      expect(save.disabled).toBe(true);
    }
    fireEvent.change(source, { target: { value: link } });
    expect(save.disabled).toBe(false);
    const saved = { ...(await apiService.getCaseCourtInstances(15))[0], id: 81, instance: 'first', courtUrl: link };
    vi.mocked(apiService.updateCaseCourtInstance).mockResolvedValueOnce(saved);
    fireEvent.click(save);
    await waitFor(() => expect(apiService.updateCaseCourtInstance).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiService.updateCaseCourtInstance).mock.calls[0][2].courtUrl).toBe(link);
    expect(await screen.findByText('Инстанция «Первая инстанция» сохранена.')).toBeTruthy();
  });

  it('court current failure: source failure preserves entered data and allows one explicit retry', async () => {
    await openCourtCommands();
    const instanceForm = within(screen.getByRole('heading', { name: 'Инстанции судов' }).closest('section')!);
    const name = instanceForm.getByLabelText('Суд', { exact: true });
    fireEvent.change(name, { target: { value: 'Current entered court' } });
    vi.mocked(apiService.updateCaseCourtInstance).mockRejectedValueOnce(new Error('Temporary current court failure'));
    const saved = { ...(await apiService.getCaseCourtInstances(15))[0], id: 81, instance: 'first', courtName: 'Current entered court' };
    vi.mocked(apiService.updateCaseCourtInstance).mockResolvedValueOnce(saved);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить инстанцию' }));
    await screen.findByText('Temporary current court failure');
    expect(instanceForm.getByLabelText('Суд', { exact: true })).toHaveProperty('value', 'Current entered court');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить инстанцию' }));
    await waitFor(() => expect(apiService.updateCaseCourtInstance).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Инстанция «Первая инстанция» сохранена.')).toBeTruthy();
  });


  async function prepareCourtRowWrite(action: 'archive-complaint' | 'edit-complaint' | 'hearing') {
    if (action === 'hearing') {
      vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([createJournalEvent({ canRecordHearingOutcome: true })]);
      await openCourtCommands();
      fireEvent.click(screen.getByRole('button', { name: 'Зафиксировать результат' }));
      return { request: vi.mocked(apiService.recordCaseHearingOutcome), button: screen.getByRole('button', { name: 'Сохранить итог' }) };
    }
    const rows = await apiService.getCaseCourtInstances(15);
    const complaint: ClientCaseCourtComplaint = { id: 91, clientCaseId: 15, courtInstanceId: 81, complaintType: 'privateComplaint', complaintTypeLabel: 'Частная жалоба', title: 'Current row complaint', targetInstance: 'appeal', targetInstanceLabel: 'Апелляция', filedBy: 'opponent', status: 'accepted', statusLabel: 'Принята', isArchived: false, createdAt: '2026-05-21T00:00:00Z' };
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([{ ...rows[0], id: 81, complaints: [complaint] }, ...rows.slice(1)]);
    await openCourtCommands();
    const form = within(screen.getByRole('heading', { name: 'Жалобы и частные жалобы' }).closest('section')!);
    if (action === 'archive-complaint') return { request: vi.mocked(apiService.archiveCaseCourtComplaint), button: form.getByRole('button', { name: 'Архив' }) };
    fireEvent.click(form.getByRole('button', { name: 'Править' }));
    return { request: vi.mocked(apiService.updateCaseCourtComplaint), button: form.getByRole('button', { name: 'Сохранить жалобу' }) };
  }

  it.each(['archive-complaint', 'edit-complaint', 'hearing'] as const)('court row owner: cached %s requires its current login', async action => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { request, button } = await prepareCourtRowWrite(action);
    session.replace(); fireEvent.click(button); await act(async () => {});
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['archive-complaint', 'edit-complaint', 'hearing'] as const)('court row owner: pending %s excludes a duplicate', async action => {
    const { request, button } = await prepareCourtRowWrite(action);
    request.mockReturnValue(new Promise<never>(() => {}));
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(screen.getByRole('button', { name: 'Сохранить' }).matches(':disabled')).toBe(true);
  });

  it.each(['archive-complaint', 'edit-complaint', 'hearing'] as const)('court row owner: current %s reports the confirmed result once', async action => {
    const { request, button } = await prepareCourtRowWrite(action);
    if (action === 'hearing') vi.mocked(apiService.recordCaseHearingOutcome).mockResolvedValue(createJournalEvent({ canRecordHearingOutcome: false, hearingOutcome: 'considered' }));
    fireEvent.click(button); await waitFor(() => expect(request).toHaveBeenCalledOnce());
    const message = { 'archive-complaint': 'Жалоба архивирована.', 'edit-complaint': 'Жалоба обновлена.', hearing: 'Итог заседания сохранён. Открытая задача подготовки обновлена.' };
    expect(await screen.findByText(message[action])).toBeTruthy();
  });

  async function prepareCourtBinding() {
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValue([{
      providerKey: 'sudrf', sourceType: 'sudrf', sourceUrl: 'https://court.example.test/current', courtName: 'Current source court', courtCaseNumber: '2-2026', judicialUid: 'uid-current', instance: 'first', instanceLabel: 'Первая инстанция', title: 'Current source court', summary: 'Current source row', canFetch: true, requiresReview: true,
      differences: [{ field: 'courtName', label: 'Суд', currentValue: 'Old court', sourceValue: 'Current source court', kind: 'replace' }],
    }]);
    await openCourtCommands();
    fireEvent.change(screen.getByLabelText('Ссылка на источник'), { target: { value: 'https://court.example.test/current' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    return screen.findByRole('button', { name: 'Привязать' });
  }

  it.each(['login', 'actor', 'logout'] as const)('court binding owner: %s invalidates its replacement confirmation', async mode => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const button = await prepareCourtBinding();
    let finish!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    fireEvent.click(button); session.replace(mode);
    await act(async () => { finish(true); });
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
  });

  it('court binding owner: a source edit synchronously invalidates an old candidate', async () => {
    const button = await prepareCourtBinding();
    act(() => {
      fireEvent.change(screen.getByLabelText('Ссылка на источник'), { target: { value: 'https://court.example.test/replacement' } });
      fireEvent.click(button);
    });
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
  });


  const linkedCaseUrl = 'https://court.example.test/case/1';
  const otherInstanceUrl = 'https://court.example.test/case/2';
  function prepareCourtLinks(id: number, courtUrl: string | null, caseUrl: string | null) {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      status: 'Closed', courtUrl: caseUrl, courtSyncMonitoringEnabled: true,
    }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([{
      id, clientCaseId: 15, instance: 'first', instanceLabel: 'Первая инстанция',
      courtId: 17, courtName: 'Тестовый суд', courtCaseNumber: 'TEST-1', judicialUid: 'TEST-UID',
      courtUrl, createdAt: '2026-05-21T00:00:00Z', complaints: [],
    }]);
  }

  it('court detach: the overview reveals a source saved only on appeal without changing any link', async () => {
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    const first = (await apiService.getCaseCourtInstances(15))[0];
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      first,
      { ...first, id: 82, instance: 'appeal', instanceLabel: 'Апелляция', courtUrl: otherInstanceUrl },
      { ...first, id: 83, clientCaseId: 18, instance: 'cassation', courtUrl: 'https://court.example.test/other-case' },
    ]);
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    const sources = screen.getByRole('region', { name: 'Ссылки на судебные источники' });
    expect(within(sources).getByRole('button', { name: 'Показать ссылку: 1-я инстанция' }).getAttribute('aria-current')).toBe('true');
    expect(within(sources).queryByRole('button', { name: 'Показать ссылку: Кассация' })).toBeNull();
    const appeal = within(sources).getByRole('button', { name: 'Показать ссылку: Апелляция' });
    act(() => { appeal.focus(); fireEvent.click(appeal); });
    expect(document.activeElement).toBe(appeal);
    expect(appeal.getAttribute('aria-current')).toBe('true');
    expect(within(sources).getByText(otherInstanceUrl)).toBeTruthy();
    expect(within(sources).getByRole('button', { name: 'Открепить ссылку дела' })).toBeTruthy();
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();

    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(within(sources).getByRole('button', { name: 'Открепить ссылку инстанции' }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalled());
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('из инстанции «Апелляция»'),
    }));
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
  });

  it('court detach: a sole appeal link stays keyboard-focused and never offers a case detach', async () => {
    prepareCourtLinks(81, null, null);
    const first = (await apiService.getCaseCourtInstances(15))[0];
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      { ...first, id: 82, instance: 'appeal', instanceLabel: 'Апелляция', courtUrl: otherInstanceUrl },
    ]);
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    const sources = await screen.findByRole('region', { name: 'Ссылки на судебные источники' });
    const action = within(sources).getByRole('button', { name: 'Показать ссылку: Апелляция' });
    act(() => { action.focus(); fireEvent.click(action); });
    expect(document.activeElement).toBe(action);
    expect(action.getAttribute('aria-current')).toBe('true');
    expect(within(sources).getByText(otherInstanceUrl)).toBeTruthy();
    expect(within(sources).queryByRole('button', { name: 'Открепить ссылку дела' })).toBeNull();
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
  });

  it('court detach: closed case overview removes both matching links only after confirmation', async () => {
    prepareCourtLinks(81, ` ${linkedCaseUrl} `, linkedCaseUrl);
    vi.mocked(apiService.getCaseCourtDirectory).mockResolvedValue([{
      id: 71, name: 'Другой суд', instance: 'first', instanceLabel: 'Первая инстанция',
      url: 'https://court.example.test/', isActive: true, sortOrder: 1, createdAt: '2026-05-21T00:00:00Z',
    }]);
    vi.mocked(apiService.detachCaseCourtSyncCase).mockResolvedValue({
      caseId: 15, instanceId: 81, instanceDetached: true, caseDetached: true, monitoringEnabled: false,
    });
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    const button = screen.getByRole('button', { name: 'Открепить ссылку' });
    let finish!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('Мониторинг дела отключится'),
      confirmLabel: 'Открепить',
    }));
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
    await act(async () => { finish(true); });
    expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledOnce();
    expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledWith(15, {
      expectedCaseUrl: linkedCaseUrl, instanceId: 81, instanceType: 'first', expectedInstanceUrl: linkedCaseUrl,
    });
    expect(await screen.findByText(/Администратор может включить мониторинг для открытого дела/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Открепить ссылку/u })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Открыть официальную карточку суда' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать данные' }));
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', '');
    expect(screen.getByRole('textbox', { name: 'Номер дела в суде' })).toHaveProperty('value', 'TEST-1');
    expect(screen.getAllByDisplayValue('TEST-UID').length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText(/Справочник суда/u, { selector: 'select' }), { target: { value: '71' } });
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', '');
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
    expect(apiService.runCaseCourtSync).not.toHaveBeenCalled();
  });

  it.each([linkedCaseUrl, null])('court detach: instance-only action preserves a different or absent case link %s', async caseUrl => {
    prepareCourtLinks(81, otherInstanceUrl, caseUrl);
    vi.mocked(apiService.detachCaseCourtSyncCase).mockResolvedValue({
      caseId: 15, instanceId: 81, instanceDetached: true, caseDetached: false, monitoringEnabled: true,
    });
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Открепить ссылку инстанции' }));
    await screen.findByText('Ссылка инстанции откреплена.');
    expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledWith(15, {
      expectedCaseUrl: caseUrl ?? '', instanceId: 81, instanceType: 'first', expectedInstanceUrl: otherInstanceUrl,
    });
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', '');
    expect(Boolean(screen.queryByRole('button', { name: 'Открепить ссылку дела' }))).toBe(Boolean(caseUrl));
    expect(screen.queryByText(/Администратор может включить мониторинг/u)).toBeNull();
  });

  it.each([0, 81])('court detach: case-only action clears a virtual mirror and preserves a distinct saved instance %s', async id => {
    prepareCourtLinks(id, id === 0 ? linkedCaseUrl : otherInstanceUrl, linkedCaseUrl);
    vi.mocked(apiService.detachCaseCourtSyncCase).mockResolvedValue({
      caseId: 15, instanceId: null, instanceDetached: false, caseDetached: true, monitoringEnabled: false,
    });
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Открепить ссылку дела' }));
    await screen.findByText('Ссылка откреплена. Мониторинг дела отключён.');
    expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledWith(15, {
      expectedCaseUrl: linkedCaseUrl, instanceId: null, instanceType: null, expectedInstanceUrl: null,
    });
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', id === 0 ? '' : otherInstanceUrl);
    expect(screen.queryByRole('button', { name: 'Открепить ссылку дела' })).toBeNull();
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
  });

  it('court detach: cancellation and a login replacement while confirming never write', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    await openCourtCommands();
    const button = screen.getByRole('button', { name: 'Открепить ссылку' });
    dialogMock.confirm.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', linkedCaseUrl);
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
    let finish!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
    fireEvent.click(button);
    session.replace();
    await act(async () => { finish(true); });
    expect(dialogMock.confirm).toHaveBeenCalledTimes(2);
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
  });

  it('court detach: a draft or edited complaint blocks detachment, including a cached click', async () => {
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    await openCourtCommands();
    const button = screen.getByRole('button', { name: 'Открепить ссылку' });
    const source = screen.getByLabelText('Ссылка на источник');
    act(() => {
      fireEvent.change(source, { target: { value: otherInstanceUrl } });
      fireEvent.click(button);
    });
    expect(button.matches(':disabled')).toBe(true);
    expect(source).toHaveProperty('value', otherInstanceUrl);
    fireEvent.change(source, { target: { value: linkedCaseUrl } });
    expect(button.matches(':disabled')).toBe(false);
    const form = within(screen.getByRole('heading', { name: 'Жалобы и частные жалобы' }).closest('section')!);
    fireEvent.change(form.getByLabelText('Название'), { target: { value: 'Не сохранено' } });
    expect(button.matches(':disabled')).toBe(true);
    fireEvent.click(button);
    expect(dialogMock.confirm).not.toHaveBeenCalled();
    expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
    expect(form.getByLabelText('Название')).toHaveProperty('value', 'Не сохранено');
  });

  it('court detach: a missing link stays hidden and a known monitoring pause is explained on open', async () => {
    prepareCourtLinks(81, null, null);
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtUrl: null, courtSyncMonitoringEnabled: false }));
    await openCourtCommands();
    expect(screen.queryByRole('button', { name: /Открепить ссылку/u })).toBeNull();
    expect(screen.getByText(/Без мониторинга/u)).toBeTruthy();
  });

  it('court detach: conflict or a mismatched response keeps the original URL', async () => {
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    vi.mocked(apiService.detachCaseCourtSyncCase)
      .mockRejectedValueOnce(new Error('Ссылка уже изменена. Обновите карточку.'))
      .mockResolvedValueOnce({ caseId: 15, instanceId: 82, instanceDetached: true, caseDetached: true, monitoringEnabled: false });
    await openCourtCommands();
    const button = screen.getByRole('button', { name: 'Открепить ссылку' });
    fireEvent.click(button);
    await screen.findByText('Ссылка уже изменена. Обновите карточку.');
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', linkedCaseUrl);
    fireEvent.click(button);
    await screen.findByText('Не удалось подтвердить открепление ссылки. Обновите карточку дела.');
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', linkedCaseUrl);
    expect(screen.queryByText(/Ссылка откреплена/u)).toBeNull();
  });

  it('court detach: selecting an appeal sends only its saved ID and type, preserving the first instance', async () => {
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    const [first] = await apiService.getCaseCourtInstances(15);
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      first, { ...first, id: 82, instance: 'appeal', instanceLabel: 'Апелляция', courtUrl: otherInstanceUrl },
    ]);
    vi.mocked(apiService.detachCaseCourtSyncCase).mockResolvedValue({
      caseId: 15, instanceId: 82, instanceDetached: true, caseDetached: false, monitoringEnabled: true,
    });
    await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: /^Апелляция/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Открепить ссылку инстанции' }));
    await screen.findByText('Ссылка инстанции откреплена.');
    expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledWith(15, {
      expectedCaseUrl: linkedCaseUrl, instanceId: 82, instanceType: 'appeal', expectedInstanceUrl: otherInstanceUrl,
    });
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', '');
    fireEvent.click(screen.getByRole('button', { name: /^1-я инстанция/u }));
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', linkedCaseUrl);
  });

  it('court detach: a late success after revoking edit access cannot change the current view', async () => {
    prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
    let finish!: () => void;
    vi.mocked(apiService.detachCaseCourtSyncCase).mockReturnValue(new Promise(resolve => {
      finish = () => resolve({ caseId: 15, instanceId: 81, instanceDetached: true, caseDetached: true, monitoringEnabled: false });
    }));
    const view = await openCourtCommands();
    fireEvent.click(screen.getByRole('button', { name: 'Открепить ссылку' }));
    await waitFor(() => expect(apiService.detachCaseCourtSyncCase).toHaveBeenCalledOnce());
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await act(async () => { finish(); });
    expect(screen.queryByText(/Ссылка откреплена/u)).toBeNull();
    expect(screen.queryByRole('button', { name: /Открепить ссылку/u })).toBeNull();
    expect(screen.getByLabelText('Ссылка на источник')).toHaveProperty('value', linkedCaseUrl);
  });

  it.each([
    { id: 0, original: linkedCaseUrl }, { id: 81, original: ` ${linkedCaseUrl} ` }, { id: 81, original: null },
  ])(
    'court detach: save uses original instance $id and original URL $original, not the draft', async ({ id, original }) => {
      prepareCourtLinks(id, original, linkedCaseUrl);
      await openCourtCommands();
      fireEvent.change(screen.getByLabelText('Ссылка на источник'), { target: { value: otherInstanceUrl } });
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить инстанцию' }));
      await waitFor(() => expect(apiService.updateCaseCourtInstance).toHaveBeenCalledWith(15, 'first', expect.objectContaining({
        expectedInstanceId: id, expectedCourtUrl: original?.trim() ?? '', courtUrl: otherInstanceUrl,
      })));
      expect(apiService.detachCaseCourtSyncCase).not.toHaveBeenCalled();
    },
  );

  it('court read-only details: recorded fields and instance browsing remain available without mutation', async () => {
    await openCourtCommands(false);
    expect(screen.queryByRole('button', { name: /Открепить ссылку/u })).toBeNull();
    const save = screen.getByRole('button', { name: 'Сохранить инстанцию' });
    expect(save.matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Проверить суд по делу' }).matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все судебные данные' }));
    fireEvent.click(screen.getByRole('button', { name: /^Апелляция/u }));
    expect(screen.getByRole('button', { name: 'Сохранить инстанцию' }).matches(':disabled')).toBe(true);
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
    expect(apiService.runCaseCourtSync).not.toHaveBeenCalled();
  });

  const courtCommandButtons = {
    sync: /Проверить источник/u,
    manual: /Зафиксировать вручную/u,
    instance: /Сохранить инстанцию/u,
    calculate: /Рассчитать/u,
  };

  async function openCourtCommands(canEdit = true) {
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    await screen.findByRole('button', { name: /Сохранить инстанцию/u });
    await act(async () => {});
    if (!canEdit) {
      view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      await act(async () => {});
    }
    return view;
  }

  it.each(['sync', 'manual', 'instance', 'calculate'] as const)('court command baseline: replaced login rejects cached %s control', async action => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    await openCourtCommands();
    const button = screen.getByRole('button', { name: courtCommandButtons[action] });
    session.replace();
    fireEvent.click(button);
    expect(apiService.runCaseCourtSync).not.toHaveBeenCalled();
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
    expect(apiService.calculateCaseProceduralDeadline).not.toHaveBeenCalled();
    expect(dialogMock.prompt).not.toHaveBeenCalled();
  });

  it('court command baseline: an unchanged read-only view offers no enabled source mutation', async () => {
    await openCourtCommands(false);
    await act(async () => {});
    const mutations = screen.queryAllByRole('button', { name: /Проверить суд по делу|Проверить источник|Зафиксировать вручную|Сохранить инстанцию|Редактировать данные/u });
    expect(mutations.every(button => button.matches(':disabled'))).toBe(true);
  });

  it('court command baseline: source sync reserves the common case mutation', async () => {
    await openCourtCommands();
    vi.mocked(apiService.runCaseCourtSync).mockReturnValue(new Promise(() => {}));
    const sync = screen.getByRole('button', { name: /Проверить источник/u });
    act(() => { fireEvent.click(sync); fireEvent.click(sync); });
    expect(apiService.runCaseCourtSync).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Сохранить' }).matches(':disabled')).toBe(true);
  });

  it('court command baseline: late failure cannot disclose its text after login replacement', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    await openCourtCommands();
    const logReads = vi.mocked(apiService.getCaseCourtSyncLogs).mock.calls.length;
    let reject!: (reason: Error) => void;
    vi.mocked(apiService.runCaseCourtSync).mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    fireEvent.click(screen.getByRole('button', { name: /Проверить источник/u }));
    session.replace();
    await act(async () => { reject(new Error('Private previous court response')); });
    expect(document.body.textContent).not.toContain('Private previous court response');
    expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledTimes(logReads);
  });

  it('refreshes court documents and the check log after an uncertain sync without resetting the instance draft', async () => {
    await openCourtCommands();
    const source = screen.getByRole<HTMLInputElement>('textbox', { name: 'Номер дела в суде' });
    fireEvent.change(source, { target: { value: 'Черновик номера' } });
    const sync = screen.getByRole<HTMLButtonElement>('button', { name: /Проверить источник/u });
    const request = vi.mocked(apiService.runCaseCourtSync);
    const documents = vi.mocked(apiService.getCaseDocuments);
    const logs = vi.mocked(apiService.getCaseCourtSyncLogs);
    const getCase = vi.mocked(apiService.getCaseV2);
    const documentReads = documents.mock.calls.length;
    const logReads = logs.mock.calls.length;
    const caseReads = getCase.mock.calls.length;
    const result = {
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true,
      checkedAt: '2026-05-18T10:00:00Z', message: 'Запоздалый результат судебной проверки',
    };
    let finish!: (value: typeof result) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(sync);
    expect(sync.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(request.mock.calls[0][2]?.aborted).toBe(true);
    expect(sync.disabled).toBe(false);
    expect(source.value).toBe('Черновик номера');
    expect(screen.getByText(/Проверка судебного источника не подтвердилась/u)).toBeTruthy();
    expect(documents).toHaveBeenCalledTimes(documentReads + 1);
    expect(logs).toHaveBeenCalledTimes(logReads + 1);
    expect(getCase).toHaveBeenCalledTimes(caseReads);

    await act(async () => { finish(result); });
    expect(screen.queryByText(result.message)).toBeNull();
    expect(request).toHaveBeenCalledOnce();
  });

  it('releases the source check when the user switches tabs', async () => {
    await openCourtCommands();
    const request = vi.mocked(apiService.runCaseCourtSync);
    request.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /Проверить источник/u }));
    expect(request.mock.calls[0][2]?.aborted).toBe(false);

    const tabs = screen.getByRole('navigation', { name: 'Разделы дела' });
    await act(async () => { fireEvent.click(within(tabs).getByRole('button', { name: 'Документы' })); });
    expect(request.mock.calls[0][2]?.aborted).toBe(true);
    expect(screen.queryByText(/Проверка судебного источника не подтвердилась/u)).toBeNull();
    expect(screen.getByRole('button', { name: 'Проверить суд по делу' }).matches(':disabled')).toBe(false);
  });


  function publicationWorkOrder(): ClientCaseWorkOrder {
    return { id: 31, clientCaseId: 15, title: 'Publication order', status: 'approved', statusLabel: 'Согласован', currency: 'RUB', notes: null, totalAmount: 35, items: [] };
  }

  it('times out loading the existing work order and retries without offering to create another one', async () => {
    const read = vi.mocked(apiService.getCaseWorkOrder);
    let resolveLate!: (order: ClientCaseWorkOrder) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }))
      .mockResolvedValueOnce(publicationWorkOrder());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
    expect(screen.getByText('Загрузка заказ-наряда...')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Создать' })).toBeNull();
    const signal = read.mock.calls[0][1];
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByText('Сервер не успел загрузить заказ-наряд.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Создать' })).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку заказ-наряда' }));
    });
    expect(read.mock.calls.map(([id]) => id)).toEqual([15, 15]);
    expect(screen.getByDisplayValue('Publication order')).toBeTruthy();
    await act(async () => { resolveLate({ ...publicationWorkOrder(), title: 'Запоздавший наряд' }); });
    expect(screen.queryByDisplayValue('Запоздавший наряд')).toBeNull();
    expect(apiService.createCaseWorkOrder).not.toHaveBeenCalled();
  });

  it('offers to create a work order only after receiving an empty order for the current case', async () => {
    const read = vi.mocked(apiService.getCaseWorkOrder);
    read.mockResolvedValueOnce({ ...publicationWorkOrder(), clientCaseId: 16, title: 'Чужой наряд' })
      .mockResolvedValueOnce({ ...publicationWorkOrder(), id: 0, title: '', status: 'draft', totalAmount: 0 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));

    const retry = await screen.findByRole('button', { name: 'Повторить загрузку заказ-наряда' });
    expect(screen.queryByDisplayValue('Чужой наряд')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Создать' })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Создать' })).toBeTruthy();
    expect(apiService.createCaseWorkOrder).not.toHaveBeenCalled();
  });

  it('releases work order generation after a timeout without applying a late document', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const generate = await screen.findByRole<HTMLButtonElement>('button', { name: 'В документы' });
    const request = vi.mocked(apiService.generateCaseWorkOrderDocument);
    const saved = createCaseDocument({ id: 92, originalFileName: 'Повторно подтверждённый наряд.html' });
    let finish!: (document: ClientCaseDocument) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(saved);
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(generate);
    const signal = request.mock.calls[0][1];
    expect(generate.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(signal?.aborted).toBe(true);
    expect(generate.disabled).toBe(false);
    expect(screen.getByText(/Подготовка заказ-наряда не подтвердилась/)).toBeTruthy();
    await act(async () => { finish(createCaseDocument({ originalFileName: 'Прежний результат.html' })); });
    expect(screen.queryByText(/Прежний результат.html/)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => { fireEvent.click(generate); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(15, expect.any(AbortSignal));
    expect(screen.getByText(/Заказ-наряд сохранен в документы дела/).textContent).toContain(saved.originalFileName);
  });

  it('aborts a work order generation and discards its result when access changes', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} canEdit />);
    const generate = await screen.findByRole('button', { name: 'В документы' });
    const request = vi.mocked(apiService.generateCaseWorkOrderDocument);
    let finish!: (document: ClientCaseDocument) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(generate);
    const signal = request.mock.calls[0][1];

    view.rerender(<CaseDetailPage {...props} canEdit={false} />);
    expect(signal?.aborted).toBe(true);
    await act(async () => { finish(createCaseDocument({ originalFileName: 'Прежний документ.html' })); });
    expect(screen.queryByRole('button', { name: 'В документы' })).toBeNull();
    expect(screen.queryByText(/Прежний документ.html/)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  const financialActions = [
    ['Создать счет', 'createCaseWorkOrderInvoice'],
    ['Создать акт', 'createCaseWorkOrderAct'],
    ['Создать договор', 'createCaseWorkOrderContract'],
  ] as const;

  function renderFinancialWorkOrder() {
    const workOrder: ClientCaseWorkOrder = {
      ...publicationWorkOrder(),
      items: [{ id: 41, clientCaseWorkOrderId: 31, serviceName: 'Тестовая услуга',
        quantity: 1, unitPrice: 35, totalAmount: 35, sortOrder: 1 }],
    };
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(workOrder);
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    return workOrder;
  }

  it.each(financialActions)('allows a manual retry of %s after its deadline', async (buttonName, method) => {
    const workOrder = renderFinancialWorkOrder();
    const create = await screen.findByRole<HTMLButtonElement>('button', { name: buttonName });
    const comment = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Комментарий к согласованию' });
    fireEvent.change(comment, { target: { value: 'Несохранённый комментарий' } });
    const result = {
      workOrder, number: 'ПОДТВЕРЖДЁННЫЙ-42', date: '2026-10-01', dueDate: '2026-10-01', startDate: '2026-10-01',
      amount: 35, documentId: 92, paymentId: 1, invoiceEntityId: 2, actId: 3, lineItemCount: 1, contractId: 4,
    };
    const request = vi.mocked(apiService[method]);
    let finish!: (value: typeof result) => void;
    request.mockImplementationOnce(() => new Promise<typeof result>(resolve => { finish = resolve; })).mockResolvedValueOnce(result);
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(create);
    const signal = request.mock.calls[0][2];
    expect(create.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(signal?.aborted).toBe(true);
    expect(create.disabled).toBe(false);
    expect(comment.value).toBe('Несохранённый комментарий');
    expect(screen.getByText(/Создание финансового документа не подтвердилось/)).toBeTruthy();
    await act(async () => { finish({ ...result, number: 'ПРЕЖНИЙ-41' }); });
    expect(screen.queryByText(/ПРЕЖНИЙ-41/)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => { fireEvent.click(create); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][2]).not.toBe(signal);
    expect(screen.getByText(/ПОДТВЕРЖДЁННЫЙ-42/)).toBeTruthy();
  });

  it.each(financialActions)('blocks stale %s after the session changes before render', async (buttonName, method) => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    renderFinancialWorkOrder();
    const create = await screen.findByRole('button', { name: buttonName });
    expect((create as HTMLButtonElement).disabled).toBe(false);

    session.replace('actor');
    fireEvent.click(create);
    await act(async () => {});
    expect(apiService[method]).not.toHaveBeenCalled();
  });

  async function capturePublicationBridge(form: 'edit' | 'documents') {
    let publish!: (signal: AbortSignal) => Promise<void>;
    const spy = vi.spyOn(uploadStatusPanel, 'CaseDocumentUploadStatusPanel').mockImplementation(({ onPublished }) => {
      publish = onPublished;
      return null;
    });
    onTestFinished(() => spy.mockRestore());
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByRole('button', { name: 'Создать счет' });
    fireEvent.click(screen.getByRole('button', { name: form === 'edit' ? 'Редактировать дело' : 'Документы' }));
    await waitFor(() => expect(publish).toBeTypeOf('function'));
    await act(async () => {});
    return { publish, view };
  }

  it.each(['edit', 'documents'] as const)('publication bridge baseline: %s rejects a callback after login replacement before render', async form => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { publish } = await capturePublicationBridge(form);
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    const orders = vi.mocked(apiService.getCaseWorkOrder).mock.calls.length;
    session.replace();
    await act(async () => { await publish(new AbortController().signal).catch(() => {}); });
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    expect(apiService.getCaseWorkOrder).toHaveBeenCalledTimes(orders);
  });

  it.each(['edit', 'documents'] as const)('publication bridge baseline: %s refuses a foreign document response', async form => {
    const { publish } = await capturePublicationBridge(form);
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([createCaseDocument({ clientCaseId: 16, originalFileName: 'Foreign private document' })]);
    let failure: unknown;
    await act(async () => { try { await publish(new AbortController().signal); } catch (cause) { failure = cause; } });
    expect(failure).toBeInstanceOf(Error);
    expect(document.body.textContent).not.toContain('Foreign private document');
  });

  it('shows the refreshed documents when the original list read fails after publication', async () => {
    let publish!: (signal: AbortSignal) => Promise<void>;
    const spy = vi.spyOn(uploadStatusPanel, 'CaseDocumentUploadStatusPanel').mockImplementation(({ onPublished }) => {
      publish = onPublished;
      return null;
    });
    onTestFinished(() => spy.mockRestore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    const request = vi.mocked(apiService.getCaseDocuments);
    let failOriginal!: (cause: Error) => void;
    request.mockImplementationOnce(() => new Promise((_, reject) => { failOriginal = reject; }))
      .mockResolvedValueOnce([createCaseDocument({ originalFileName: 'Подтверждённый файл.pdf' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await waitFor(() => expect(failOriginal).toBeTypeOf('function'));

    await act(async () => { await publish(new AbortController().signal); });
    expect(screen.getByText('Подтверждённый файл.pdf')).toBeTruthy();
    await act(async () => { failOriginal(new Error('Запоздавший отказ')); });
    expect(screen.getByText('Подтверждённый файл.pdf')).toBeTruthy();
    expect(screen.queryByText('Не удалось загрузить документы дела.')).toBeNull();
  });

  it.each([401, 403, 404])('clears the displayed list after HTTP %i during a publication read', async status => {
    const { publish } = await capturePublicationBridge('documents');
    await screen.findByText('Заявление.docx');
    const failure = new Error(`HTTP ${status}: Доступ к документам ограничен`);
    vi.mocked(apiService.getCaseDocuments).mockRejectedValueOnce(failure);

    await act(async () => { await expect(publish(new AbortController().signal)).rejects.toBe(failure); });

    expect(screen.queryByText('Заявление.docx')).toBeNull();
    expect(screen.getByText('Не удалось загрузить документы дела.')).toBeTruthy();
  });

  it('ignores a pending preview after the refreshed list denies access', async () => {
    const { publish } = await capturePublicationBridge('documents');
    await openDocumentDetails();
    let finishPreview!: (value: { blob: Blob; fileName: string }) => void;
    const download = vi.mocked(apiService.downloadCaseDocument).mockReturnValueOnce(new Promise(resolve => { finishPreview = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    const previewSignal = download.mock.lastCall?.[2]?.signal;
    const failure = new Error('HTTP 403 Forbidden');
    vi.mocked(apiService.getCaseDocuments).mockRejectedValueOnce(failure);

    await act(async () => { await expect(publish(new AbortController().signal)).rejects.toBe(failure); });
    expect(previewSignal?.aborted).toBe(true);
    await act(async () => { finishPreview({ blob: new Blob(['file'], { type: 'application/pdf' }), fileName: 'Запоздалый файл.pdf' }); });
    expect(screen.queryByText('Запоздалый файл.pdf')).toBeNull();
    expect(screen.queryByText('Предпросмотр документа')).toBeNull();
  });

  it('ignores an earlier file list that resolves after access is denied', async () => {
    const { publish } = await capturePublicationBridge('documents');
    await screen.findByText('Заявление.docx');
    const request = vi.mocked(apiService.getCaseDocuments);
    let finishOriginal!: (rows: ClientCaseDocument[]) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finishOriginal = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await waitFor(() => expect(finishOriginal).toBeTypeOf('function'));
    const failure = new Error('HTTP 404 Not Found');
    request.mockRejectedValueOnce(failure);

    await act(async () => { await expect(publish(new AbortController().signal)).rejects.toBe(failure); });
    await act(async () => { finishOriginal([createCaseDocument({ originalFileName: 'Запоздалый файл.pdf' })]); });

    expect(screen.queryByText('Запоздалый файл.pdf')).toBeNull();
    expect(screen.getByText('Не удалось загрузить документы дела.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку документов' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
  });

  it('publication bridge baseline: a foreign work order cannot start the next document read', async () => {
    const { publish } = await capturePublicationBridge('edit');
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({ ...publicationWorkOrder(), clientCaseId: 16, title: 'Foreign work order' });
    let failure: unknown;
    await act(async () => { try { await publish(new AbortController().signal); } catch (cause) { failure = cause; } });
    expect(failure).toBeInstanceOf(Error);
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
  });


  it.each(['actor', 'logout'] as const)('publication bridge entry: %s stops both document callbacks before render', async mode => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { publish } = await capturePublicationBridge('edit');
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    const orders = vi.mocked(apiService.getCaseWorkOrder).mock.calls.length;
    session.replace(mode);
    await act(async () => { await publish(new AbortController().signal).catch(() => {}); });
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    expect(apiService.getCaseWorkOrder).toHaveBeenCalledTimes(orders);
  });

  it.each(['case', 'rights', 'role', 'department', 'access-key'] as const)('publication bridge entry: old callbacks cannot dispatch after %s replacement', async boundary => {
    const { publish, view } = await capturePublicationBridge('documents');
    if (boundary === 'role') detailAuth.user = { id: 7, role: { id: 20 } };
    if (boundary === 'department') Object.assign(detailAuth.user, { departmentId: 20 });
    if (boundary === 'case') vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ id: 16, title: 'Replacement case' }));
    view.rerender(<CaseDetailPage caseId={boundary === 'case' ? 16 : 15} onBack={vi.fn()} canEdit={boundary !== 'rights'} caseAccessKey={boundary === 'access-key' ? 'changed' : undefined} />);
    await act(async () => {});
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    await act(async () => { await publish(new AbortController().signal).catch(() => {}); });
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
  });

  it.each(['login', 'actor', 'logout', 'close edit'] as const)('publication bridge continuation: %s stops the next document read after order refresh', async boundary => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const { publish } = await capturePublicationBridge('edit');
    let finish!: (value: ClientCaseWorkOrder) => void;
    vi.mocked(apiService.getCaseWorkOrder).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    let done!: Promise<void>;
    await act(async () => { done = publish(new AbortController().signal).catch(() => {}); });
    if (boundary === 'close edit') fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
    else session.replace(boundary);
    await act(async () => { finish({ ...publicationWorkOrder(), status: 'invoice_created' }); await done; });
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    if (boundary === 'close edit') expect(screen.getByDisplayValue('Publication order')).toBeTruthy();
  });

  it('discards a late work order after the publication read times out', async () => {
    const { publish } = await capturePublicationBridge('edit');
    const timeout = new AbortController();
    let finish!: (order: ClientCaseWorkOrder) => void;
    vi.mocked(apiService.getCaseWorkOrder).mockImplementationOnce(
      () => new Promise(resolve => { finish = resolve; }),
    );
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    let publication!: Promise<unknown>;
    await act(async () => { publication = publish(timeout.signal).catch(cause => cause); });
    const requestSignal = vi.mocked(apiService.getCaseWorkOrder).mock.calls.at(-1)?.[1];
    expect(requestSignal?.aborted).toBe(false);

    await act(async () => { timeout.abort(new DOMException('Publication read timed out', 'TimeoutError')); });
    expect(requestSignal?.aborted).toBe(true);
    await act(async () => { finish({ ...publicationWorkOrder(), title: 'Late work order' }); });
    expect(await publication).toBeInstanceOf(Error);
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
    expect(screen.getByDisplayValue('Publication order')).toBeTruthy();
    expect(screen.queryByDisplayValue('Late work order')).toBeNull();
  });

  it.each(['documents', 'edit'] as const)('publication bridge current: %s accepts current documents and preserves unsaved fields', async form => {
    const { publish } = await capturePublicationBridge(form);
    expect(Boolean(document.getElementById('case-edit-form'))).toBe(form === 'edit');
    if (form === 'edit') fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Current unsaved strategy' } });
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([createCaseDocument({ originalFileName: 'Current published.pdf' })]);
    await act(async () => { await publish(new AbortController().signal); });
    if (form === 'edit') {
      expect(screen.getByLabelText('Стратегия и план действий')).toHaveProperty('value', 'Current unsaved strategy');
      fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
      fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    }
    expect(document.getElementById('case-edit-form')).toBeNull();
    expect(await screen.findByText('Current published.pdf')).toBeTruthy();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
    expect(apiService.createCaseWorkOrderInvoice).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
  });

  it('shows the published documents after the initial list request failed', async () => {
    const request = vi.mocked(apiService.getCaseDocuments);
    request.mockRejectedValue(new Error('HTTP 503'));
    const { publish } = await capturePublicationBridge('documents');
    expect(await screen.findByText('Не удалось загрузить документы дела.')).toBeTruthy();
    request.mockResolvedValue([createCaseDocument({ originalFileName: 'Recovered document.pdf' })]);
    await act(async () => { await publish(new AbortController().signal); });
    expect(await screen.findByText('Recovered document.pdf')).toBeTruthy();
    expect(screen.queryByText('Не удалось загрузить документы дела.')).toBeNull();
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
  });

  it('publication bridge current: a missing saved order preserves unsaved order fields', async () => {
    const { publish } = await capturePublicationBridge('edit');
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Preserved strategy' } });
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(null as unknown as ClientCaseWorkOrder);
    let failure: unknown;
    await act(async () => { try { await publish(new AbortController().signal); } catch (cause) { failure = cause; } });
    expect(failure).toBeInstanceOf(Error);
    expect(screen.getByLabelText('Стратегия и план действий')).toHaveProperty('value', 'Preserved strategy');
    fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
    expect(screen.getByDisplayValue('Publication order')).toBeTruthy();
  });

  it.each(['documents', 'edit'] as const)('shows the current invoice work order after %s publication proof without another financial action', async (form) => {
    const approved = {
      id: 31, clientCaseId: 15, title: 'Первоначальный наряд', status: 'approved', statusLabel: 'Согласован',
      currency: 'RUB', notes: null, totalAmount: 35,
      items: [{ id: 41, clientCaseWorkOrderId: 31, serviceName: 'Первоначальная услуга', description: null,
        executorUserId: null, executorName: null, dueDate: null, quantity: 1, unitPrice: 35, totalAmount: 35, sortOrder: 1 }],
    };
    let publicationReady = false;
    vi.mocked(apiService.getCaseWorkOrder).mockImplementation(async () => publicationReady
      ? { ...approved, status: 'invoice_created', statusLabel: 'Счет выставлен' } : approved);
    let confirm!: (value: Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>) => void;
    const proof = new Promise<Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>>((resolve) => { confirm = resolve; });
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockReturnValue(proof);
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByRole('button', { name: 'Создать счет' });
    if (form === 'edit') {
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
      fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Несохранённая стратегия' } });
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    }
    await waitFor(() => expect(apiService.getPendingCaseDocumentUploads).toHaveBeenCalled());
    const orderReads = vi.mocked(apiService.getCaseWorkOrder).mock.calls.length;
    const documentReads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    publicationReady = true;
    confirm({ items: [], nextCursor: null, localPublicationConfirmed: true });
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(documentReads + 1));
    if (form === 'edit') {
      await waitFor(() => expect(apiService.getCaseWorkOrder).toHaveBeenCalledTimes(orderReads + 1));
      expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Несохранённая стратегия');
      fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
    }
    await waitFor(() => expect((screen.getByRole('button', { name: 'Создать счет' }) as HTMLButtonElement).disabled).toBe(true));
    expect(apiService.createCaseWorkOrderInvoice).not.toHaveBeenCalled();
  });

  it.each(['close edit', 'close edit before documents', 'late initial read', 'unmount', 'change case'] as const)(
    'keeps the invoice publication read scoped to its case during %s', async (boundary) => {
      const approved: ClientCaseWorkOrder = {
        id: 31, clientCaseId: 15, title: 'Первоначальный наряд', status: 'approved', statusLabel: 'Согласован',
        currency: 'RUB', notes: null, totalAmount: 35,
        items: [{ id: 41, clientCaseWorkOrderId: 31, serviceName: 'Первоначальная услуга', description: null,
          executorUserId: null, executorName: null, dueDate: null, quantity: 1, unitPrice: 35, totalAmount: 35, sortOrder: 1 }],
      };
      const updated = { ...approved, status: 'invoice_created', statusLabel: 'Счет выставлен' };
      let finishInitial!: (value: ClientCaseWorkOrder) => void;
      let finishRefresh!: (value: ClientCaseWorkOrder) => void;
      let finishProof!: (value: Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>) => void;
      const initial = new Promise<ClientCaseWorkOrder>((resolve) => { finishInitial = resolve; });
      const refresh = new Promise<ClientCaseWorkOrder>((resolve) => { finishRefresh = resolve; });
      const proof = new Promise<Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>>((resolve) => { finishProof = resolve; });
      let panelSignal: AbortSignal | undefined;
      const UploadStatusPanel = uploadStatusPanel.CaseDocumentUploadStatusPanel;
      const panel = vi.spyOn(uploadStatusPanel, 'CaseDocumentUploadStatusPanel').mockImplementation((props) => (
        <UploadStatusPanel {...props} onPublished={(signal) => {
          panelSignal = signal;
          return props.onPublished(signal);
        }} />
      ));
      onTestFinished(() => panel.mockRestore());
      let refreshSignal: AbortSignal | undefined;
      let orderReadCount = 0;
      vi.mocked(apiService.getCaseWorkOrder).mockImplementation(async (caseId, signal) => {
        if (caseId !== 15) return { ...approved, id: 0, clientCaseId: caseId, title: '', items: [] };
        if (orderReadCount++ > 0) { refreshSignal = signal; return refresh; }
        return boundary === 'late initial read' ? initial : approved;
      });
      vi.mocked(apiService.getPendingCaseDocumentUploads).mockReturnValue(proof);
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
      const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      await waitFor(() => expect(apiService.getCaseWorkOrder).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
      fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Сохранить мой черновик' } });
      await waitFor(() => expect(apiService.getPendingCaseDocumentUploads).toHaveBeenCalled());
      let finishDocuments: ((items: ClientCaseDocument[]) => void) | undefined;
      if (boundary === 'close edit before documents') {
        vi.mocked(apiService.getCaseDocuments).mockImplementationOnce(() => new Promise((resolve) => { finishDocuments = resolve; }));
      }
      await act(async () => { finishProof({ items: [], nextCursor: null, localPublicationConfirmed: true }); });
      if (boundary === 'close edit before documents') {
        expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Сохранить мой черновик');
        fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
        expect(panelSignal?.aborted).toBe(true);
        await act(async () => { finishDocuments?.([]); });
      }
      await waitFor(() => expect(refreshSignal).toBeDefined());
      if (boundary !== 'close edit before documents') expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Сохранить мой черновик');
      if (boundary === 'change case') {
        const nextCase = { ...await apiService.getCaseV2(15), id: 16, title: 'Другое контрольное дело' };
        vi.mocked(apiService.getCaseV2).mockResolvedValue(nextCase);
        view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} canEdit />);
        await screen.findByText('Другое контрольное дело');
        expect(refreshSignal!.aborted).toBe(true);
        await act(async () => { finishRefresh(updated); });
        expect(screen.queryByDisplayValue('Первоначальный наряд')).toBeNull();
        expect(screen.queryByDisplayValue('Сохранить мой черновик')).toBeNull();
      } else if (boundary === 'unmount') {
        view.unmount();
        expect(refreshSignal!.aborted).toBe(true);
        await act(async () => { finishRefresh(updated); });
        expect(screen.queryByText('Первоначальный наряд')).toBeNull();
      } else {
        if (boundary === 'close edit') {
          fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
          expect(panelSignal?.aborted).toBe(true);
          expect(refreshSignal!.aborted).toBe(false);
        }
        await act(async () => { finishRefresh(updated); });
        if (boundary === 'late initial read') {
          await act(async () => { finishInitial(approved); });
          fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0]);
        }
        await waitFor(() => expect((screen.getByRole('button', { name: 'Создать счет' }) as HTMLButtonElement).disabled).toBe(true));
        const parameters = screen.getByDisplayValue('Первоначальный наряд').closest('section')!;
        expect((within(parameters).getByLabelText('Статус') as HTMLSelectElement).value).toBe('invoice_created');
      }
      expect(apiService.createCaseWorkOrderInvoice).not.toHaveBeenCalled();
    },
  );

  it.each(['retired', 'uploaded'] as const)('handles work order %s proof without regenerating or replacing unsaved fields', async (outcome) => {
    const pending = { uploadKey: '11111111-1111-4111-8111-111111111111', fileName: 'case-15-work-order.html', status: 'waiting' as const,
      documentId: null, version: null, sha256: null, contentType: null, requestedDocumentKey: null, documentKey: null,
      documentType: null, requestedStatus: null, message: 'Ожидаем копии заказ-наряда.',
      generation: { kind: 'work-order', requestSha256: 'a'.repeat(64), templateKey: null, documentType: null, status: 'Согласован', sourceVerified: true } };
    const terminal = { ...pending, status: outcome, documentId: outcome === 'uploaded' ? 601 : null, version: outcome === 'uploaded' ? 1 : null };
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockResolvedValueOnce({ items: [pending], nextCursor: null })
      .mockResolvedValue({ items: [terminal], nextCursor: null });
    vi.mocked(apiService.retireCaseDocumentUpload).mockResolvedValue(terminal);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    const button = await screen.findByRole('button', { name: 'Прекратить формирование' });
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Несохранённая позиция по наряду' } });
    const caseReads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    fireEvent.click(button);
    await screen.findByText(outcome === 'uploaded' ? /Новое формирование запустите отдельно/ : /Прежняя попытка формирования прекращена/);
    expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Несохранённая позиция по наряду');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(caseReads);
    expect(apiService.generateCaseWorkOrderDocument).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
  });
  it.each(['retired', 'uploaded'] as const)('handles explicit %s proof inside the full editor while preserving unsaved fields', async (outcome) => {
    const pending = { uploadKey: '11111111-1111-4111-8111-111111111111', fileName: 'own-version.pdf', status: 'waiting' as const,
      documentId: null, version: null, sha256: null, contentType: null, requestedDocumentKey: null, documentKey: null,
      documentType: null, requestedStatus: null, message: 'Ожидаем копии.' };
    const terminal = { ...pending, status: outcome, documentId: outcome === 'uploaded' ? 601 : null, version: outcome === 'uploaded' ? 2 : null };
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockResolvedValueOnce({ items: [pending], nextCursor: null })
      .mockResolvedValue({ items: [terminal], nextCursor: null });
    vi.mocked(apiService.retireCaseDocumentUpload).mockResolvedValue(terminal);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    const button = await screen.findByRole('button', { name: 'Подготовить новую загрузку' });
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Несохранённая новая позиция' } });
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    const caseReads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    fireEvent.click(button);
    await screen.findByText(outcome === 'uploaded' ? /Прежняя попытка уже добавила документ/ : /Прежняя попытка прекращена\. Новый файл/);
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads + (outcome === 'uploaded' ? 1 : 0)));
    expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Несохранённая новая позиция');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(caseReads);
    expect(apiService.retireCaseDocumentUpload).toHaveBeenCalledExactlyOnceWith(15, pending.uploadKey, expect.any(AbortSignal), 'owned-form-session');
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled(); expect(apiService.uploadCaseDocumentVersion).not.toHaveBeenCalled();
  });
  it('refreshes confirmed documents in the full editor without replacing unsaved fields or reloading the case', async () => {
    let finish!: (page: Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>) => void;
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    await waitFor(() => expect(apiService.getPendingCaseDocumentUploads).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Несохранённая позиция' } });
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    const caseReads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    await act(async () => finish({ items: [{ uploadKey: 'receipt', fileName: 'ready.pdf', status: 'uploaded', documentId: 601,
      version: 2, sha256: null, contentType: null, requestedDocumentKey: null, documentKey: null, documentType: null,
      requestedStatus: null, message: 'Документ добавлен.' }], nextCursor: null }));
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads + 1));
    expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toBe('Несохранённая позиция');
    expect(apiService.getCaseDocuments).toHaveBeenLastCalledWith(15, expect.any(AbortSignal));
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(caseReads);
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocumentVersion).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    detailAuth.user = { id: 7, role: { id: 10 } };
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    vi.mocked(apiService.getMessengerDocumentDeliveryConfiguration).mockReset();
    vi.mocked(apiService.retireCaseDocumentUpload).mockReset();
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockReset();
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(apiService.getCaseDocumentUploadStates).mockReset();
    vi.mocked(apiService.getCaseDocumentUploadStates).mockResolvedValue([]);
    dialogMock.confirm.mockReset();
    dialogMock.confirm.mockResolvedValue(true);
    dialogMock.prompt.mockReset();
    dialogMock.prompt.mockResolvedValue(null);
    window.sessionStorage.clear();
    vi.mocked(apiService.getCaseV2).mockReset();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase());
    vi.mocked(apiService.getCaseJournal).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    vi.mocked(apiService.saveCaseJournal).mockReset();
    vi.mocked(apiService.getFeatureFlags).mockReset();
    vi.mocked(apiService.getFeatureFlags).mockResolvedValue({
      legal: {
        externalCourtSync: false,
        externalCalendarSync: false,
        courtEvents: false,
        documentTemplateLibrary: false,
        externalWorkOrderApproval: false,
        clientPortal: false,
        offlineCalendarReadOnly: false,
      },
    });
    vi.mocked(apiService.getExternalWorkOrderApproval).mockReset();
    vi.mocked(apiService.getExternalWorkOrderApproval).mockResolvedValue(undefined);
    vi.mocked(apiService.revokeExternalWorkOrderApproval).mockReset();
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockReset();
    vi.mocked(apiService.getExternalWorkOrderApprovalHistory).mockReset();
    vi.mocked(apiService.createExternalWorkOrderApproval).mockReset();
    vi.mocked(apiService.getUserSetting).mockReset();
    vi.mocked(apiService.getUserSetting).mockResolvedValue(null);
    vi.mocked(apiService.updateCaseV2).mockReset();
    vi.mocked(apiService.updateCaseV2).mockImplementation(async (id, payload) => createCase({ ...payload, id }));
    vi.mocked(apiService.reviewCasePosition).mockReset();
    vi.mocked(apiService.getCasePositionTemplates).mockResolvedValue({ items: [], canManageShared: false });
    vi.mocked(apiService.reviewCasePosition).mockResolvedValue({ positionReviewedAt: '2026-09-23T10:00:00Z', positionReviewedByUserId: 7, positionReviewedByName: 'Юрист' });
    vi.mocked(apiService.confirmNextHearing).mockReset();
    vi.mocked(apiService.getCaseHearingPreparation).mockReset();
    vi.mocked(apiService.getCaseHearingPreparation).mockResolvedValue({
      hearingAt: '2099-10-20T15:00:00Z', contractCheckedAt: null, contractCheckedByName: '',
      authorityCheckedAt: null, authorityCheckedByName: '', materialsCheckedAt: null,
      materialsCheckedByName: '', documentIds: [],
    });
    vi.mocked(apiService.updateCaseHearingPreparation).mockReset();
    vi.mocked(apiService.getCurrentCaseAppealDecision).mockReset();
    vi.mocked(apiService.getCurrentCaseAppealDecision).mockResolvedValue(null);
    vi.mocked(apiService.createCaseAppealTask).mockReset();
    vi.mocked(apiService.getActResponsibles).mockReset();
    vi.mocked(apiService.getActResponsibles).mockResolvedValue([
      { id: 7, fullName: 'Кожеваткин Андрей Владимирович' },
      { id: 8, fullName: 'Диденко Анна Владимировна' },
    ]);
    vi.mocked(apiService.getTaskJournalItems).mockReset();
    vi.mocked(apiService.getTaskJournalSummary).mockReset();
    mockCaseTaskServer([createTask()]);
    vi.mocked(apiService.getCaseRelatedParties).mockReset();
    vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([
      {
        id: 1,
        clientCaseId: 15,
        sourceType: 'client',
        sourceId: 12,
        clientId: 12,
        displayName: 'Земцов Виктор Александрович',
        role: 'Должник',
        phone: '+79991234567',
        email: 'zemtsov@example.test',
        notes: 'Представитель по доверенности',
        createdAt: '2026-05-01T10:00:00Z',
      },
    ]);
    vi.mocked(apiService.getClients).mockReset();
    const directoryClients = [
      createCase().client!,
      {
        id: 30,
        name: 'Иванов Иван Иванович',
        email: 'ivanov@example.test',
        phone: '+79990000000',
        company: '',
        address: '',
        notes: '',
        createdAt: '2026-05-01T00:00:00Z',
        isActive: true,
      },
    ];
    vi.mocked(apiService.getClients).mockResolvedValue(directoryClients);
    vi.mocked(apiService.getClientsV2).mockReset();
    vi.mocked(apiService.getClientsV2).mockResolvedValue({ items: directoryClients, total: directoryClients.length, page: 1, pageSize: 50 });
    vi.mocked(apiService.getLegalEntitiesPaged).mockReset();
    vi.mocked(apiService.getLegalEntitiesPaged).mockResolvedValue({
      items: [
        {
          id: 25,
          shortName: 'ООО "Процесс"',
          fullName: 'Общество с ограниченной ответственностью "Процесс"',
          inn: '6310000000',
          phone: '+79991112233',
          email: 'office@example.test',
          clientsCount: 0,
          createdAt: '2026-05-01T00:00:00Z',
          clients: [],
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockReset();
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockResolvedValue({
      items: [
        {
          id: 25,
          shortName: 'ООО "Процесс"',
          fullName: 'Общество с ограниченной ответственностью "Процесс"',
          inn: '6310000000',
          phone: '+79991112233',
          email: 'office@example.test',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    vi.mocked(apiService.getContacts).mockReset();
    vi.mocked(apiService.getContacts).mockResolvedValue([
      {
        sourceType: 'external',
        category: 'external',
        sourceId: 44,
        contactType: 'Person',
        roles: ['Contact'],
        hasFullProfile: false,
        fullName: 'Петров Петр Петрович',
        organizationName: 'ООО "Процесс"',
        phone: '+79992223344',
        email: 'petrov@example.test',
        phones: ['+79992223344'],
        emails: ['petrov@example.test'],
        isActive: true,
        syncToPhonebook: false,
      },
    ]);
    vi.mocked(apiService.uploadCaseDocumentToYandexDisk).mockReset();
    vi.mocked(apiService.uploadCaseDocumentToYandexDisk).mockResolvedValue({ success: true, path: '/synthetic/document.pdf' });
    vi.mocked(apiService.getCaseDocument).mockReset();
    vi.mocked(apiService.getCaseDocuments).mockReset();
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      {
        id: 7,
        clientCaseId: 15,
        documentKey: 'claim',
        version: 1,
        documentType: 'Заявление',
        status: 'Готово',
        originalFileName: 'Заявление.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 1024,
        uploadedByName: 'Администратор',
        uploadedAt: '2026-05-02T10:00:00Z',
        isLatestVersion: true,
      },
    ]);
    vi.mocked(apiService.getCaseDocumentTemplates).mockReset();
    vi.mocked(apiService.getCaseDocumentTemplates).mockResolvedValue([
      { key: 'case-summary', label: 'Справка по делу', documentType: 'Карточка дела', heading: 'Справка по делу' },
      { key: 'claim', label: 'Исковое заявление', documentType: 'Иск', heading: 'Исковое заявление' },
      { key: 'motion', label: 'Ходатайство', documentType: 'Ходатайство', heading: 'Ходатайство' },
    ]);
    vi.mocked(apiService.getCaseDocumentTypes).mockReset();
    vi.mocked(apiService.getCaseDocumentTypes).mockResolvedValue(['Акт сверки', 'Иск', 'Ходатайство']);
    vi.mocked(apiService.getCaseProceduralDeadlines).mockReset();
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([
      {
        id: 31,
        clientCaseId: 15,
        deadlineType: 'appeal',
        deadlineTypeLabel: 'Апелляция',
        title: 'Апелляционная жалоба',
        dueAt: '2026-07-01',
        allDay: true,
        status: 'active',
        statusLabel: 'Активен',
        warningDaysBefore: 7,
        sourceType: 'manual',
        notes: '',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
        isWarning: false,
      },
    ]);
    vi.mocked(apiService.getCaseCourtEvents).mockReset();
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 41,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Предварительное заседание',
        scheduledAt: '2026-06-12T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        movementStatus: 'scheduled',
        movementStatusLabel: 'Назначено',
        sourceType: 'manual',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);
    vi.mocked(apiService.recordCaseHearingOutcome).mockReset();
    vi.mocked(apiService.getCaseCourtDirectory).mockReset();
    vi.mocked(apiService.getCaseCourtDirectory).mockResolvedValue([
      {
        id: 71,
        name: 'Арбитражный суд города Москвы',
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        code: 'msk-arbitrage',
        isActive: true,
        sortOrder: 1,
        createdAt: '2026-05-21T00:00:00Z',
      },
    ]);
    vi.mocked(apiService.getCaseCourtInstances).mockReset();
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      {
        id: 0,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        courtUrl: 'https://kad.arbitr.ru/card',
        judgeName: '',
        courtroom: '',
        secretaryName: '',
        notes: '',
        createdAt: '2026-05-21T00:00:00Z',
        complaints: [],
      },
      { id: 0, clientCaseId: 15, instance: 'appeal', instanceLabel: 'Апелляция', createdAt: '2026-05-21T00:00:00Z', complaints: [] },
      { id: 0, clientCaseId: 15, instance: 'cassation', instanceLabel: 'Кассация', createdAt: '2026-05-21T00:00:00Z', complaints: [] },
      { id: 0, clientCaseId: 15, instance: 'supreme', instanceLabel: 'Верховный суд', createdAt: '2026-05-21T00:00:00Z', complaints: [] },
    ]);
    vi.mocked(apiService.updateCaseCourtInstance).mockReset();
    vi.mocked(apiService.updateCaseCourtInstance).mockResolvedValue({
      id: 81,
      clientCaseId: 15,
      instance: 'appeal',
      instanceLabel: 'Апелляция',
      courtName: 'Самарский областной суд',
      courtCaseNumber: '33-123/2026',
      courtUrl: 'https://example.test/appeal',
      createdAt: '2026-05-21T00:00:00Z',
      complaints: [],
    });
    vi.mocked(apiService.createCaseCourtComplaint).mockReset();
    vi.mocked(apiService.createCaseCourtComplaint).mockResolvedValue({
      id: 91,
      clientCaseId: 15,
      courtInstanceId: 81,
      complaintType: 'privateComplaint',
      complaintTypeLabel: 'Частная жалоба',
      title: 'Частная жалоба',
      targetInstance: 'appeal',
      targetInstanceLabel: 'Апелляция',
      filedBy: 'opponent',
      status: 'draft',
      statusLabel: 'Черновик',
      isArchived: false,
      createdAt: '2026-05-21T00:00:00Z',
    });
    vi.mocked(apiService.updateCaseCourtComplaint).mockReset();
    vi.mocked(apiService.updateCaseCourtComplaint).mockResolvedValue({
      id: 91,
      clientCaseId: 15,
      courtInstanceId: 81,
      complaintType: 'privateComplaint',
      complaintTypeLabel: 'Частная жалоба',
      title: 'Частная жалоба',
      targetInstance: 'appeal',
      targetInstanceLabel: 'Апелляция',
      filedBy: 'opponent',
      status: 'accepted',
      statusLabel: 'Принята',
      isArchived: false,
      createdAt: '2026-05-21T00:00:00Z',
    });
    vi.mocked(apiService.archiveCaseCourtComplaint).mockReset();
    vi.mocked(apiService.archiveCaseCourtComplaint).mockResolvedValue(undefined);
    vi.mocked(apiService.createCaseCourtEvent).mockReset();
    vi.mocked(apiService.createCaseCourtEvent).mockResolvedValue({
      id: 42,
      clientCaseId: 15,
      eventType: 'hearing',
      eventTypeLabel: 'Заседание',
      title: 'Новое заседание',
      scheduledAt: '2026-06-20T10:00:00Z',
      allDay: false,
      courtInstance: 'first',
      courtInstanceLabel: 'Первая инстанция',
      movementStatus: 'scheduled',
      movementStatusLabel: 'Назначено',
      sourceType: 'manual',
      createdAt: '2026-05-21T00:00:00Z',
      isOverdue: false,
      canRecordHearingOutcome: true,
    });
    vi.mocked(apiService.getCaseCourtParties).mockReset();
    vi.mocked(apiService.getCaseCourtParties).mockResolvedValue([
      {
        id: 51,
        clientCaseId: 15,
        displayName: 'ООО Ответчик',
        side: 'respondent',
        sideLabel: 'Ответчик',
        processRole: 'Ответчик',
        representativeName: 'Петров Петр',
        notes: '',
        isArchived: false,
        createdAt: '2026-05-21T00:00:00Z',
      },
    ]);
    vi.mocked(apiService.createCaseCourtParty).mockReset();
    vi.mocked(apiService.createCaseCourtParty).mockResolvedValue({
      id: 52,
      clientCaseId: 15,
      displayName: 'АО Истец',
      side: 'claimant',
      sideLabel: 'Истец',
      processRole: 'Истец',
      representativeName: '',
      notes: '',
      isArchived: false,
      createdAt: '2026-05-21T00:00:00Z',
    });
    vi.mocked(apiService.archiveCaseCourtParty).mockReset();
    vi.mocked(apiService.archiveCaseCourtParty).mockResolvedValue(undefined);
    vi.mocked(apiService.createCaseProceduralDeadline).mockReset();
    vi.mocked(apiService.createCaseProceduralDeadline).mockResolvedValue({
      id: 32,
      clientCaseId: 15,
      deadlineType: 'motion',
      deadlineTypeLabel: 'Ходатайство',
      title: 'Подать ходатайство',
      dueAt: '2026-06-10',
      allDay: true,
      status: 'active',
      statusLabel: 'Активен',
      warningDaysBefore: 7,
      sourceType: 'manual',
      notes: '',
      createdAt: '2026-05-21T00:00:00Z',
      isOverdue: false,
      isWarning: false,
    });
    vi.mocked(apiService.calculateCaseProceduralDeadline).mockReset();
    vi.mocked(apiService.calculateCaseProceduralDeadline).mockResolvedValue({
      deadlineAt: '2026-06-10T00:00:00Z',
      rule: 'workingDays',
      monthsToAdd: 0,
      daysToAdd: 5,
      rollForwardToWorkingDay: true,
      startAt: '2026-05-20T00:00:00Z',
      rawDeadlineAt: '2026-06-09T00:00:00Z',
      skippedNonWorkingDays: 2,
      rollForwardDays: 1,
      explanation: 'Старт: 20.05.2026. Правило: 5 рабочих дней. Базовая дата: 09.06.2026. Дата перенесена на ближайший рабочий день: 10.06.2026.',
    });
    vi.mocked(apiService.closeCaseProceduralDeadline).mockReset();
    vi.mocked(apiService.closeCaseProceduralDeadline).mockResolvedValue({
      id: 31,
      clientCaseId: 15,
      deadlineType: 'appeal',
      deadlineTypeLabel: 'Апелляция',
      title: 'Апелляционная жалоба',
      dueAt: '2026-07-01',
      allDay: true,
      status: 'closed',
      statusLabel: 'Закрыт',
      warningDaysBefore: 7,
      sourceType: 'manual',
      notes: '',
      createdAt: '2026-05-21T00:00:00Z',
      closedAt: '2026-05-22T00:00:00Z',
      closeReason: 'Подано',
      isOverdue: false,
      isWarning: false,
    });
    vi.mocked(apiService.getDocumentStatuses).mockReset();
    vi.mocked(apiService.getDocumentStatuses).mockResolvedValue([
      {
        id: 1,
        code: 'Draft',
        name: 'Подготовлен',
        description: '',
        colorHex: '#94A3B8',
        isActive: true,
        useForInvoices: true,
        useForActs: true,
        useForContracts: true,
        sortOrder: 10,
        createdAt: '2026-05-01T00:00:00Z',
      },
      {
        id: 2,
        code: 'Signed',
        name: 'Подписан',
        description: '',
        colorHex: '#10B981',
        isActive: true,
        useForInvoices: true,
        useForActs: true,
        useForContracts: true,
        sortOrder: 20,
        createdAt: '2026-05-01T00:00:00Z',
      },
    ]);
    vi.mocked(apiService.createTaskJournalCaseAutomationTask).mockReset();
    vi.mocked(apiService.createTaskJournalCaseAutomationTask).mockResolvedValue(createTask());
    vi.mocked(apiService.createTaskJournalItem).mockReset();
    vi.mocked(apiService.createTaskJournalItem).mockResolvedValue(createTask());
    vi.mocked(apiService.bulkUpdateCases).mockReset();
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ requested: 1, updated: 1 });
    vi.mocked(apiService.requestCaseAccess).mockReset();
    vi.mocked(apiService.requestCaseAccess).mockResolvedValue({
      clientCaseId: 15,
      requestedAt: '2026-05-18T12:00:00Z',
      requestedByUserId: 7,
      requestedByUserName: 'Кожеваткин Андрей Владимирович',
      reason: 'Нужно посмотреть или продолжить работу по делу.',
      isHiddenFromExecutor: true,
    });
    vi.mocked(apiService.markCaseActivity).mockReset();
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: '2026-05-12T10:15:00Z',
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: null,
      activityConfirmedByUserId: null,
      activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true,
      lastMeaningfulActivityAt: '2026-05-12T10:15:00Z',
      nextInactivityControlAt: '2026-05-26T10:15:00Z',
      inactivityControlExclusionReason: '',
      eventHistory: '',
    });
    vi.mocked(apiService.generateCaseDocumentTemplate).mockReset();
    vi.mocked(apiService.generateCaseDocumentTemplate).mockResolvedValue({
      id: 8,
      clientCaseId: 15,
      documentKey: 'case-summary',
      version: 2,
      documentType: 'Карточка дела',
      status: 'Подготовлен',
      originalFileName: 'Карточка дела 2026-015.html',
      contentType: 'text/html',
      sizeBytes: 2048,
      uploadedByName: 'Администратор',
      uploadedAt: '2026-05-03T10:00:00Z',
      isLatestVersion: true,
    });
    vi.mocked(apiService.uploadCaseDocument).mockReset();
    vi.mocked(apiService.uploadCaseDocument).mockResolvedValue({
      id: 9,
      clientCaseId: 15,
      documentKey: 'claim-upload',
      version: 1,
      documentType: 'Иск',
      status: 'Подготовлен',
      originalFileName: 'claim.pdf',
      contentType: 'application/pdf',
      sizeBytes: 512,
      uploadedByName: 'Администратор',
      uploadedAt: '2026-05-05T10:00:00Z',
      isLatestVersion: true,
    });
    vi.mocked(apiService.uploadCaseDocumentVersion).mockReset();
    vi.mocked(apiService.uploadCaseDocumentVersion).mockResolvedValue({
      id: 10,
      clientCaseId: 15,
      documentKey: 'claim',
      version: 2,
      documentType: 'Заявление',
      status: 'Подготовлен',
      originalFileName: 'claim-v2.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      uploadedByName: 'Администратор',
      uploadedAt: '2026-05-06T10:00:00Z',
      isLatestVersion: true,
    });
    vi.mocked(apiService.downloadCaseDocument).mockReset();
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({
      blob: new Blob(['claim'], { type: 'application/pdf' }),
      fileName: 'Исковое заявление.pdf',
    });
    vi.mocked(apiService.updateCaseDocument).mockReset();
    vi.mocked(apiService.updateCaseDocument).mockResolvedValue({
      id: 7,
      clientCaseId: 15,
      documentKey: 'claim',
      version: 1,
      documentType: 'Заявление',
      status: 'Подписан',
      originalFileName: 'Заявление.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 1024,
      uploadedByName: 'Администратор',
      uploadedAt: '2026-05-02T10:00:00Z',
      isLatestVersion: true,
    });
    vi.mocked(apiService.deleteCaseDocument).mockReset();
    vi.mocked(apiService.deleteCaseDocument).mockResolvedValue(undefined);
    vi.mocked(apiService.addCaseHistoryEntry).mockReset();
    vi.mocked(apiService.addCaseHistoryEntry).mockResolvedValue({
      lastViewedAt: '2026-05-01T10:00:00Z',
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: '2026-05-02T10:00:00Z',
      activityConfirmedByUserId: 7,
      activityConfirmedByUserName: 'Кожеваткин Андрей Владимирович',
      inactivityRemindersEnabled: true,
      eventHistory: 'Комментарий по делу: Проверить срок. Автор: Кожеваткин Андрей Владимирович.',
    });
    vi.mocked(apiService.getCaseConversation).mockReset();
    vi.mocked(apiService.getCaseConversationFeed).mockReset().mockResolvedValue({ items: [] });
    vi.mocked(apiService.getCaseTaskConversation).mockReset().mockResolvedValue({ items: [] });
    vi.mocked(apiService.getCaseConversation).mockResolvedValue([
      {
        id: 1,
        clientCaseId: 15,
        occurredAt: '2026-05-18T10:30:00Z',
        text: 'Проверить документы перед заседанием.',
        authorName: 'Администратор',
        kind: 'comment',
      },
    ]);
    vi.mocked(apiService.addCaseConversationEntry).mockReset();
    vi.mocked(apiService.addCaseConversationEntry).mockResolvedValue([
      {
        id: 2,
        clientCaseId: 15,
        occurredAt: '2026-05-18T11:00:00Z',
        text: 'Коллеги, срок подачи уточнен.',
        authorName: 'Кожеваткин Андрей Владимирович',
        kind: 'message',
      },
      {
        id: 1,
        clientCaseId: 15,
        occurredAt: '2026-05-18T10:30:00Z',
        text: 'Проверить документы перед заседанием.',
        authorName: 'Администратор',
        kind: 'comment',
      },
    ]);
    vi.mocked(apiService.runCaseCourtSync).mockReset();
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValue({
      clientCaseId: 15,
      status: 'manual-check-recorded',
      hasCourtBinding: true,
      message: 'Ручная проверка судебного источника зафиксирована.',
      checkedAt: '2026-05-18T10:00:00Z',
      checkedByUserId: 7,
      checkedByUserName: 'Кожеваткин Андрей Владимирович',
      courtName: 'Арбитражный суд Самарской области',
      courtCaseNumber: 'А55-12345/2026',
      courtUrl: 'https://kad.arbitr.ru/card',
    });
    vi.mocked(apiService.searchCaseCourtSyncCases).mockReset();
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValue([]);
    vi.mocked(apiService.bindCaseCourtSyncCase).mockReset();
    vi.mocked(apiService.detachCaseCourtSyncCase).mockReset();
    vi.mocked(apiService.bindCaseCourtSyncCase).mockResolvedValue({
      clientCaseId: 15,
      instance: 'first',
      providerKey: 'sudrf',
      sourceType: 'sudrf',
      courtName: 'Арбитражный суд Самарской области',
      courtCaseNumber: 'А55-12345/2026',
      courtUrl: 'https://kad.arbitr.ru/card',
      judicialUid: '',
      message: 'Судебная карточка привязана к делу.',
      courtInstance: {
        id: 81,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtId: 3,
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        courtUrl: 'https://kad.arbitr.ru/card',
        judgeName: '',
        courtroom: '',
        secretaryName: '',
        notes: '',
        createdAt: '2026-05-18T10:00:00Z',
        complaints: [],
      },
    });
    vi.mocked(apiService.getCaseCourtSyncLogs).mockReset();
    vi.mocked(apiService.getCourtMonitoringStatus).mockReset().mockImplementation(async caseId => ({
      caseId, canManage: false, monitoringEnabled: true, sourceState: 'ready',
      lastAttemptAt: null, lastSuccessAt: null, failureStartedAt: null, hasError: false,
      myNotifications24Hours: 0, myErrorNotifications24Hours: 0,
      scheduler: { state: 'disabled', intervalMinutes: 360, batchSize: 25, nextBatchAt: null, runningSince: null },
    }));
    vi.mocked(apiService.setCourtSyncMonitoring).mockReset();
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([
      {
        id: 1,
        clientCaseId: 15,
        status: 'manual-check-recorded',
        message: 'Ручная проверка судебного источника зафиксирована.',
        occurredAt: '2026-05-18T10:30:00Z',
        actorName: 'Администратор',
      },
    ]);
    vi.mocked(apiService.getCaseTimeline).mockReset();
    vi.mocked(apiService.getCaseTimeline).mockResolvedValue([
      {
        id: 1,
        clientCaseId: 15,
        occurredAt: '2026-05-18T11:15:00Z',
        text: 'Комментарий по делу: Проверить срок.',
      },
      {
        id: 2,
        clientCaseId: 15,
        occurredAt: '2026-05-18T10:30:00Z',
        text: 'Создано дело.',
      },
      {
        id: 3,
        clientCaseId: 15,
        occurredAt: null,
        text: 'Массовое изменение',
      },
    ]);
    vi.mocked(apiService.getCaseFinance).mockReset();
    vi.mocked(apiService.getInvoices).mockReset();
    vi.mocked(apiService.exportCaseFinanceCsv).mockReset();
    vi.mocked(apiService.getCaseFinance).mockResolvedValue({
      caseId: 15,
      canExportPayments: true,
      caseTitle: 'ЗЕМЦОВ - банкротство',
      ownerName: 'Земцов Виктор Александрович',
      totals: {
        feeAmount: 150000,
        incomeTotal: 50000,
        incomePaid: 35000,
        incomeOutstanding: 15000,
        incomeCount: 2,
        expenseTotal: 10000,
        expensePaid: 5000,
        expenseOutstanding: 5000,
        expenseCount: 1,
        plannedMargin: 40000,
        paidMargin: 30000,
        outstandingBalance: 115000,
      },
      calendar: {
        paymentCount: 1,
        planTotal: 35000,
        paidTotal: 35000,
        outstandingTotal: 0,
        overdueTotal: 0,
        paidCount: 1,
        plannedCount: 0,
        overdueCount: 0,
        cancelledCount: 0,
        nextPaymentDate: null,
      },
      invoices: [
        {
          id: 8,
          number: '8',
          date: '2026-05-01',
          amount: 50000,
          paidAmount: 35000,
          outstandingAmount: 15000,
          status: 'Pending',
          workflowStatus: 'RequiresClientSignature',
          contractId: 77,
          contractNumber: '1-2026',
        },
      ],
      payments: [
        {
          id: 101,
          documentKind: 'Payment',
          type: 'Income',
          amount: 35000,
          paidAmount: 35000,
          outstandingAmount: 0,
          status: 'Completed',
          date: '2026-05-10',
          plannedDate: '2026-05-10',
          paidDate: '2026-05-10',
          invoiceNumber: '8',
          paymentSourceName: 'Касса',
          description: 'Оплата по счету №8',
        },
      ],
      contracts: [
        {
          id: 77,
          number: '1-2026',
          title: 'Банкротство',
          date: '2026-05-01',
          amount: 150000,
          status: 'Concluded',
        },
      ],
    });
    vi.mocked(apiService.getClientCaseFinanceSummaries).mockReset();
    vi.mocked(apiService.getCourtRecoveries).mockReset();
    vi.mocked(apiService.getCourtRecoveries).mockResolvedValue({ awardedAmount: null, receivedAmount: 0, remainingAmount: null, linkedPayments: [], availablePayments: [], hasMoreAvailablePayments: false, hasCompletePaymentVisibility: true });
    vi.mocked(apiService.getClientCaseFinanceSummaries).mockResolvedValue([]);
    vi.mocked(apiService.getLegalEntityCaseFinanceSummaries).mockReset();
    vi.mocked(apiService.getLegalEntityCaseFinanceSummaries).mockResolvedValue([]);
    vi.mocked(apiService.getCaseWorkOrder).mockReset();
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(null as unknown as ClientCaseWorkOrder);
    vi.mocked(apiService.createCaseWorkOrder).mockReset();
    vi.mocked(apiService.updateCaseWorkOrder).mockReset();
    vi.mocked(apiService.deleteCaseWorkOrder).mockReset();
    vi.mocked(apiService.addCaseWorkOrderItem).mockReset();
    vi.mocked(apiService.updateCaseWorkOrderItem).mockReset();
    vi.mocked(apiService.deleteCaseWorkOrderItem).mockReset();
    vi.mocked(apiService.createCaseWorkOrderInvoice).mockReset();
    vi.mocked(apiService.createCaseWorkOrderAct).mockReset();
    vi.mocked(apiService.createCaseWorkOrderContract).mockReset();
    vi.mocked(apiService.submitCaseWorkOrderApproval).mockReset();
    vi.mocked(apiService.approveCaseWorkOrder).mockReset();
    vi.mocked(apiService.requestCaseWorkOrderRevision).mockReset();
    vi.mocked(apiService.getCaseWorkOrderPrintHtml).mockReset();
    vi.mocked(apiService.getCaseWorkOrderPrintHtml).mockResolvedValue('<!doctype html><html><body>Заказ-наряд</body></html>');
    vi.mocked(apiService.generateCaseWorkOrderDocument).mockReset();
    vi.mocked(apiService.generateCaseWorkOrderDocument).mockResolvedValue({
      id: 91,
      clientCaseId: 15,
      documentKey: 'work-order-31',
      sourceWorkOrderId: 31,
      version: 1,
      documentType: 'Заказ-наряд',
      status: 'Подготовлен',
      originalFileName: 'case-15-work-order.html',
      contentType: 'text/html; charset=utf-8',
      sizeBytes: 1200,
      uploadedByName: 'Владелец',
      uploadedAt: '2026-05-21T00:00:00Z',
      isLatestVersion: true,
    });
    vi.mocked(apiService.getObjectAuditHistory).mockReset();
    vi.mocked(apiService.getObjectAuditHistory).mockResolvedValue([]);
    vi.mocked(apiService.addCaseRelatedParty).mockReset();
    vi.mocked(apiService.addCaseRelatedParty).mockResolvedValue({
      id: 2,
      clientCaseId: 15,
      sourceType: 'legalEntity',
      sourceId: 25,
      legalEntityId: 25,
      displayName: 'ООО "Процесс"',
      role: 'Третье лицо',
      createdAt: '2026-05-04T10:00:00Z',
    });
    vi.mocked(apiService.deleteCaseRelatedParty).mockReset();
    vi.mocked(apiService.deleteCaseRelatedParty).mockResolvedValue(undefined);
  });

  it('uses the supplied return label and keeps the case registry label by default', async () => {
    const onBack = vi.fn();
    const view = render(<CaseDetailPage caseId={15} onBack={onBack} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Реестр дел' }));
    view.rerender(<CaseDetailPage caseId={15} onBack={onBack} backLabel="К анализу оплаты задач" />);
    fireEvent.click(screen.getByRole('button', { name: 'К анализу оплаты задач' }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it('does not offer a result action for a hearing that has not occurred or was cancelled', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        id: 42, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание',
        title: 'Будущее заседание', scheduledAt: '2027-06-12T09:30:00Z', allDay: false,
        courtInstance: 'first', courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'scheduled', movementStatusLabel: 'Назначено', sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z', isOverdue: false, canRecordHearingOutcome: false,
      },
      {
        id: 43, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание',
        title: 'Отменённое заседание', scheduledAt: '2026-06-12T09:30:00Z', allDay: false,
        courtInstance: 'first', courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'cancelled', movementStatusLabel: 'Отменено', sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z', isOverdue: false, canRecordHearingOutcome: false,
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    await screen.findByText('Будущее заседание');
    expect(screen.getAllByText('Отменённое заседание').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Зафиксировать результат' })).toBeNull();
  });

  it('retries a failed case load without navigating away', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValueOnce(new Error('Временно не удалось загрузить дело'));
    const onBack = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={onBack} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Временно не удалось загрузить дело');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('keeps the error and lets the user return when a case remains unavailable', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('Дело недоступно'));
    const onBack = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={onBack} />);
    await screen.findByText('Дело недоступно');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Дело недоступно')).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к реестру' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('shows saved judicial amounts as currency without mixing them with the fee', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      courtClaimAmount: 100000.5,
      courtAwardedAmount: 0,
      courtStateFeeAmount: 3500.25,
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));

    expect(screen.queryAllByText('Сумма иска').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/100\s?000,50\s?₽/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/0\s?₽/u).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/3\s?500,25\s?₽/u).length).toBeGreaterThan(0);
  });

  it('confirms the saved position and refreshes its review mark', async () => {
    let reviewed = false;
    vi.mocked(apiService.getCaseV2).mockImplementation(async () => createCase(reviewed ? {
      positionReviewedAt: '2026-09-23T10:00:00Z',
      positionReviewedByUserId: 7,
      positionReviewedByName: 'Юрист',
    } : {}));
    vi.mocked(apiService.reviewCasePosition).mockImplementation(async () => {
      reviewed = true;
      return { positionReviewedAt: '2026-09-23T10:00:00Z', positionReviewedByUserId: 7, positionReviewedByName: 'Юрист' };
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('Позиция заполнена, но ещё не подтверждена.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить проверку позиции' }));
    await waitFor(() => expect(apiService.reviewCasePosition).toHaveBeenCalledWith(15, createCase().strategy));
    expect(await screen.findByText(/Проверена.*Юрист/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Подтвердить проверку позиции' })).toBeNull();
  });

  it('copies a selected position template into the new case card draft before saving', async () => {
    vi.mocked(apiService.getCasePositionTemplates).mockResolvedValue({
      items: [{ id: 4, title: 'Возражения', text: 'Проверить доказательства', scope: 'shared', updatedAt: '2026-09-25T00:00:00Z', canManage: false }],
      canManageShared: false,
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    await screen.findByRole('option', { name: 'Общий · Возражения' });
    fireEvent.change(screen.getByLabelText('Дата регистрации в суде'), { target: { value: '2026-05-13' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Шаблон позиции' }), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Вставить в позицию' }));
    expect((screen.getByLabelText('Стратегия и план действий') as HTMLTextAreaElement).value).toContain('Проверить доказательства');
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledWith(
      15, expect.objectContaining({ strategy: expect.stringContaining('Проверить доказательства'), courtRegisteredAt: '2026-05-13', clearCourtRegisteredAt: false }), expect.objectContaining({ id: 15 })
    ));
  });

  it('shows the next hearing confirmation on the court tab and records it once', async () => {
    const nextHearingAt = new Date(Date.now() + 7 * 86400000).toISOString();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt }));
    vi.mocked(apiService.confirmNextHearing).mockResolvedValue({
      nextHearingConfirmedForAt: nextHearingAt,
      nextHearingConfirmedAt: new Date().toISOString(),
      nextHearingConfirmedByUserId: 7,
      nextHearingConfirmedByName: 'Юрист',
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить дату' }));
    await waitFor(() => expect(apiService.confirmNextHearing).toHaveBeenCalledWith(15, nextHearingAt));
    expect(await screen.findByText(/подтверждена.*Юрист/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Подтвердить дату' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    expect(screen.getByText(/подтверждена.*Юрист/i)).toBeTruthy();
  });

  it('lets a lawyer plan hearing travel from the court tab', async () => {
    const nextHearingAt = new Date(Date.now() + 7 * 86400000).toISOString();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canViewTasks canCreateTasks />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Запланировать командировку' }));

    await waitFor(() => expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
      clientCaseId: 15,
      assigneeUserId: 7,
      title: 'Организовать поездку на судебное заседание',
    })));
  });

  it('keeps quick case settings in a wrapping responsive grid', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    const management = screen.getByText('Управление делом', { selector: 'summary' }).closest('details');
    expect(management).toHaveProperty('open', false);
    fireEvent.click(screen.getByText('Действия', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('button', { name: 'Управление делом' }));
    expect(management).toHaveProperty('open', true);
    const settingsGrid = screen.getByRole('button', { name: 'Сохранить' }).parentElement;
    expect(settingsGrid?.className).toContain('sm:grid-cols-2');
    expect(settingsGrid?.className).toContain('xl:grid-cols-3');
    expect(settingsGrid?.className).not.toContain('xl:grid-cols-[');
  });

  it('wraps dense court and document forms before the wide desktop breakpoint', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    const tabBar = screen.getByRole('button', { name: 'Обзор' }).parentElement;
    expect(tabBar).toBeTruthy();

    fireEvent.click(within(tabBar!).getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Судебные события')).toBeTruthy();

    const courtPartyGrid = screen.getByPlaceholderText('Например, ООО Ответчик').closest('label')?.parentElement;
    const courtEventGrid = screen.getByPlaceholderText('Например, предварительное заседание').closest('label')?.parentElement;
    const deadlineGrid = screen.getByPlaceholderText('Например, подать жалобу').closest('label')?.parentElement;
    for (const grid of [courtPartyGrid, courtEventGrid, deadlineGrid]) {
      expect(grid?.className).toContain('lg:grid-cols-2');
      expect(grid?.className).toContain('2xl:grid-cols-[');
      expect(grid?.className).not.toContain('lg:grid-cols-[');
    }

    fireEvent.click(within(tabBar!).getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Загрузить файл')).toBeTruthy();
    const documentUploadGrid = screen.getByRole('button', { name: 'Загрузить' }).parentElement;
    expect(documentUploadGrid?.className).toContain('lg:grid-cols-2');
    expect(documentUploadGrid?.className).toContain('2xl:grid-cols-[');
    expect(documentUploadGrid?.className).not.toContain('lg:grid-cols-[');
  });

  it('loads case summary, tasks, documents and history', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    await waitFor(() => {
      expect(apiService.markCaseActivity).toHaveBeenCalledWith(15, { confirmed: false });
      expect(apiService.markCaseActivity).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('2026-015')).toBeTruthy();
    expect(screen.getAllByText('Земцов Виктор Александрович').length).toBeGreaterThan(0);
    expect(screen.getByText(/35\s*000\s*₽ \/ 15\s*000\s*₽/u)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Проверить движение по делу')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'История' }));
    expect(await screen.findByText('Массовое изменение')).toBeTruthy();
    expect(screen.getByText('3 записи')).toBeTruthy();
  });

  it('PAY-25 review: sorts UTC timestamps without a suffix consistently with explicit UTC timestamps', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      { canRecordHearingOutcome: false, id: 51, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание',
        title: 'Граница: ранее', scheduledAt: '2026-10-12T09:30:00Z', allDay: false, courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция', movementStatus: 'scheduled', movementStatusLabel: 'Назначено',
        sourceType: 'manual', createdAt: '2026-10-01T00:00:00Z', isOverdue: false },
      { canRecordHearingOutcome: false, id: 52, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание',
        title: 'Граница: позже', scheduledAt: '2026-10-12T10:00:00', allDay: false, courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция', movementStatus: 'scheduled', movementStatusLabel: 'Назначено',
        sourceType: 'manual', createdAt: '2026-10-01T00:00:00Z', isOverdue: false },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await waitFor(() => expect(within(journal).getAllByText(/^Граница:/u).map(node => node.textContent))
      .toEqual(['Граница: позже', 'Граница: ранее']));
  });

  it('PAY-25 review: uses the loaded profile time zone, preserves all-day dates and skips forbidden data', async () => {
    let resolveTimeZone!: (value: { key: string; value: string }) => void;
    const pendingTimeZone = new Promise<{ key: string; value: string }>(resolve => { resolveTimeZone = resolve; });
    vi.mocked(apiService.getUserSetting).mockImplementation(key => key === 'profile.timeZoneId' ? pendingTimeZone : Promise.resolve(null));
    const event = { canRecordHearingOutcome: false, id: 61, clientCaseId: 15, eventType: 'hearing', eventTypeLabel: 'Заседание',
      title: 'Заседание у границы суток', scheduledAt: '2026-10-12T23:30:00Z', allDay: false, courtInstance: 'first',
      courtInstanceLabel: 'Первая инстанция', movementStatus: 'scheduled', movementStatusLabel: 'Назначено',
      sourceType: 'manual', createdAt: '2026-10-01T00:00:00Z', isOverdue: false };
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([event,
      { ...event, id: 62, title: 'Календарный день', scheduledAt: '2026-10-12T00:00:00Z', allDay: true }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks={false} canViewFinance={false} />);
    expect(screen.queryByRole('button', { name: 'События' })).toBeNull();
    await act(async () => { resolveTimeZone({ key: 'profile.timeZoneId', value: 'Europe/Samara' }); });
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('Заседание у границы суток');
    await waitFor(() => expect(within(journal).getByText('13.10.2026, 03:30')).toBeTruthy());
    expect(within(journal).getByText('12.10.2026 · весь день')).toBeTruthy();
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: Финансы' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: Задачи' })).toBeNull();
  });

  it.each([false, true])('court parties read: retries only the failed list in edit mode %s', async editMode => {
    vi.mocked(apiService.getCaseCourtParties).mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    await screen.findByText('Не удалось загрузить участников процесса.');
    if (!editMode) {
      fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
      expect(screen.getByRole('region', { name: 'Участники процесса' })).toBeTruthy();
    } else {
      expect(screen.getByText('Режим редактирования судебных данных')).toBeTruthy();
    }
    expect(screen.queryByText('Активные участники процесса не добавлены.')).toBeNull();
    expect(screen.queryByText('Стороны процесса пока не добавлены.')).toBeNull();
    const eventReads = vi.mocked(apiService.getCaseCourtEvents).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку участников' }));
    expect(await screen.findByText('ООО Ответчик')).toBeTruthy();
    expect(apiService.getCaseCourtParties).toHaveBeenCalledTimes(2);
    expect(apiService.getCaseCourtEvents).toHaveBeenCalledTimes(eventReads);
    expect(apiService.createCaseCourtParty).not.toHaveBeenCalled();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('court parties read: ignores the previous case failure after switching cases', async () => {
    type Parties = Awaited<ReturnType<typeof apiService.getCaseCourtParties>>;
    let failOld!: (error: Error) => void;
    const previous = new Promise<Parties>((_, reject) => { failOld = reject; });
    const currentParty = { id: 81, clientCaseId: 16, displayName: 'Сторона текущего дела', side: 'respondent',
      sideLabel: 'Ответчик', processRole: 'Ответчик', isArchived: false, createdAt: '2026-10-28T09:00:00Z' };
    vi.mocked(apiService.getCaseCourtParties).mockImplementation(id => id === 15 ? previous : Promise.resolve([currentParty]));
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Дело 15');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    await waitFor(() => expect(apiService.getCaseCourtParties).toHaveBeenCalledWith(15, false, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
    await screen.findByText('Дело 16');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Сторона текущего дела')).toBeTruthy();
    await act(async () => { failOld(new Error('Ошибка прежнего дела')); });
    expect(screen.queryByText('Ошибка прежнего дела')).toBeNull();
    expect(screen.getByText('Сторона текущего дела')).toBeTruthy();
  });

  describe('PAY-25 details', () => {
    const attachment = createCaseDocument({ id: 912, originalFileName: 'Протокол заседания.pdf' });
    const linked = createJournalEvent({
      title: 'Рассмотрение заявления', judgeName: 'Судья Волкова', courtroom: 'Кабинет В-304',
      courtCaseNumber: 'А07-720/26', createdByUserName: 'Автор события', clientCaseDocumentId: attachment.id,
    });

    async function openJournal(rows = [linked]) {
      vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue(rows);
      const view = render(<CaseDetailPage caseId={15} canEdit={false} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'События' }));
      const journal = within(await screen.findByLabelText('Журнал событий дела'));
      const toggle = await journal.findByRole('button', { name: `Подробности события «${rows[0].title}»` });
      return { view, journal, toggle };
    }

    it('reads only the selected document on expansion and downloads it by case and document ID', async () => {
      const download = vi.spyOn(downloads, 'downloadBlob').mockImplementation(() => undefined);
      onTestFinished(() => download.mockRestore());
      vi.mocked(apiService.getCaseDocument).mockResolvedValue(attachment);
      const { toggle } = await openJournal([linked, createJournalEvent({
        id: 81, title: 'Другое заседание', clientCaseDocumentId: 913,
      })]);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const panelId = toggle.getAttribute('aria-controls');
      expect(panelId).toBeTruthy();
      const panel = document.getElementById(panelId!)!;
      expect(panel.hidden).toBe(true);
      expect(apiService.getCaseDocument).not.toHaveBeenCalled();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.getElementById(panelId!)).toBe(panel);
      expect(panel.hidden).toBe(false);
      for (const field of ['Судья Волкова', 'Кабинет В-304', 'Автор события']) expect(panel.textContent).toContain(field);
      const action = await within(panel).findByRole('button', { name: `Скачать документ ${attachment.originalFileName}` });
      expect(panel.textContent).toContain(attachment.originalFileName);
      expect(apiService.getCaseDocument).toHaveBeenCalledExactlyOnceWith(attachment.id, expect.any(AbortSignal));
      expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
      fireEvent.click(action);
      await waitFor(() => expect(download).toHaveBeenCalledOnce());
      expect(apiService.downloadCaseDocument).toHaveBeenCalledExactlyOnceWith(15, attachment.id, { signal: expect.any(AbortSignal) });
      expect(apiService.getCaseDocuments).not.toHaveBeenCalled();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBe(panel);
      expect(panel.hidden).toBe(true);
    });

    it('opens events without a positive document ID without loading attachments', async () => {
      const { journal, toggle } = await openJournal([
        { ...linked, clientCaseDocumentId: undefined },
        { ...linked, id: 82, title: 'Второе заседание', clientCaseDocumentId: 0 },
      ]);
      for (const control of [toggle, journal.getByRole('button', { name: 'Подробности события «Второе заседание»' })]) {
        fireEvent.click(control);
        expect(control.getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById(control.getAttribute('aria-controls')!)?.textContent).toContain('Кабинет В-304');
      }
      expect(journal.queryByRole('button', { name: /Скачать документ/u })).toBeNull();
      expect(apiService.getCaseDocument).not.toHaveBeenCalled();
      expect(apiService.getCaseDocuments).not.toHaveBeenCalled();
      expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    });

    it.each(['wrong ID', 'different case', 'HTTP 403'])('withholds attachment metadata and actions for %s', async reason => {
      const read = vi.mocked(apiService.getCaseDocument);
      if (reason === 'HTTP 403') read.mockRejectedValueOnce(new ApiHttpFailure(403, 'Private rejection'));
      else read.mockResolvedValueOnce({ ...attachment, ...(reason === 'wrong ID' ? { id: 914 } : { clientCaseId: 16 }) });
      const { journal, toggle } = await openJournal();
      fireEvent.click(toggle);
      expect(await journal.findByText('Документ недоступен.')).toBeTruthy();
      expect(screen.queryByText(/Протокол заседания\.pdf|Private rejection/u)).toBeNull();
      expect(journal.queryByRole('button', { name: /Скачать документ|Повторить загрузку документа/u })).toBeNull();
      expect(read).toHaveBeenCalledExactlyOnceWith(attachment.id, expect.any(AbortSignal));
      expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
      expect(apiService.getCaseDocuments).not.toHaveBeenCalled();
    });

    it('retries only the failed document read after a temporary error', async () => {
      const read = vi.mocked(apiService.getCaseDocument)
        .mockRejectedValueOnce(new ApiHttpFailure(503, 'Private failure'))
        .mockResolvedValueOnce(attachment);
      const { journal, toggle } = await openJournal();
      fireEvent.click(toggle);
      const retry = await journal.findByRole('button', { name: 'Повторить загрузку документа' });
      expect(journal.queryByText(/Private failure/u)).toBeNull();
      expect(read).toHaveBeenCalledOnce();
      fireEvent.click(retry);
      expect(await journal.findByRole('button', { name: `Скачать документ ${attachment.originalFileName}` })).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith(attachment.id, expect.any(AbortSignal));
      expect(apiService.getCaseCourtEvents).toHaveBeenCalledOnce();
      expect(apiService.getCaseDocuments).not.toHaveBeenCalled();
      expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    });

    it.each(['collapse', 'case change'])('aborts an outstanding attachment read on %s and discards its late response', async transition => {
      let finish!: (document: ClientCaseDocument) => void;
      const read = vi.mocked(apiService.getCaseDocument)
        .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce(attachment);
      const { view, toggle } = await openJournal();
      fireEvent.click(toggle);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      const signal = read.mock.calls[0][1]!;
      expect(signal.aborted).toBe(false);
      if (transition === 'case change') {
        vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ id: 16, title: 'Следующее дело' }));
        vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([createJournalEvent({ clientCaseId: 16, title: 'Следующее событие' })]);
        view.rerender(<CaseDetailPage caseId={16} canEdit={false} onBack={vi.fn()} />);
        await screen.findByText('Следующее дело');
        fireEvent.click(screen.getByRole('button', { name: 'События' }));
        await screen.findByText('Следующее событие');
      } else {
        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(toggle);
        await screen.findByRole('button', { name: `Скачать документ ${attachment.originalFileName}` });
      }
      expect(signal.aborted).toBe(true);
      await act(async () => { finish({ ...attachment, originalFileName: 'Прежний файл.pdf' }); });
      expect(screen.queryByText(/Прежний файл\.pdf/u)).toBeNull();
      expect(screen.queryByRole('button', { name: /Прежний файл/u })).toBeNull();
      if (transition === 'collapse') expect(screen.getByRole('button', { name: `Скачать документ ${attachment.originalFileName}` })).toBeTruthy();
      else expect(screen.getByText('Следующее событие')).toBeTruthy();
      expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    });

    it('filters locally by number, judge and courtroom with collapsed attachments and an active type filter', async () => {
      const other = createJournalEvent({
        id: 82, title: 'Вынесено определение', eventType: 'ruling', eventTypeLabel: 'Определение',
        courtCaseNumber: 'А02-111/26', courtroom: 'Зал 510', judgeName: 'Судья Петров', clientCaseDocumentId: 915,
      });
      const { journal } = await openJournal([linked, other]);
      const search = journal.getByRole('searchbox', { name: 'Поиск событий' });
      for (const query of [' а07-720/26 ', 'ВОЛКОВА', 'кабинет в-304']) {
        fireEvent.change(search, { target: { value: query } });
        expect(journal.getByText(linked.title)).toBeTruthy();
        expect(journal.queryByText(other.title)).toBeNull();
        expect(journal.getByRole('status').textContent).toContain('Показано 1 из 2');
      }
      fireEvent.change(journal.getByLabelText('Тип события', { selector: 'select' }), { target: { value: 'ruling' } });
      expect(journal.getByText('Нет судебных событий, соответствующих фильтрам.')).toBeTruthy();
      fireEvent.change(search, { target: { value: '510' } });
      expect(journal.getByText(other.title)).toBeTruthy();
      expect(journal.queryByText(linked.title)).toBeNull();
      expect(apiService.getCaseCourtEvents).toHaveBeenCalledOnce();
      expect(apiService.getCaseDocument).not.toHaveBeenCalled();
      expect(apiService.getCaseDocuments).not.toHaveBeenCalled();
    });
  });

  it.each([
    { kind: 'empty payload', rows: null },
    { kind: 'different case', rows: [createJournalEvent({ clientCaseId: 16 })] },
    { kind: 'conflicting attachments', rows: [
      createJournalEvent({ clientCaseDocumentId: 1 }), createJournalEvent({ clientCaseDocumentId: 2 }),
    ] },
  ])('PAY-25 rejects $kind and lets the reader retry without opening files', async ({ rows }) => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValueOnce(rows as ClientCaseCourtEvent[]).mockResolvedValueOnce([]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку событий' });
    expect(screen.queryByText('По делу пока нет событий.')).toBeNull();
    expect(screen.queryByRole('button', { name: /Подробности события/ })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText('По делу пока нет событий.')).toBeTruthy();
    expect(apiService.getCaseDocument).not.toHaveBeenCalled();
  });

  it('PAY-25 isolates another case before checking duplicate links and keeps distinct events at the same time', async () => {
    const event = createJournalEvent({ title: 'Первое событие', clientCaseDocumentId: 7 });
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      event, { ...event }, { ...event, clientCaseId: 16, clientCaseDocumentId: 8, title: 'Недоступное событие' },
      { ...event, id: event.id + 1, title: 'Второе событие' },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = within(await screen.findByLabelText('Журнал событий дела'));
    expect(await journal.findByText('Судебные события (2)')).toBeTruthy();
    expect(journal.getAllByRole('button', { name: /Подробности события/ }).map(row => row.getAttribute('aria-label')))
      .toEqual(['Подробности события «Второе событие»', 'Подробности события «Первое событие»']);
    expect(journal.queryByText('Недоступное событие')).toBeNull();
    expect(apiService.getCaseDocument).not.toHaveBeenCalled();
  });

  it('PAY-25 times out a stalled journal and ignores its late response after retry', async () => {
    let finish!: (events: ClientCaseCourtEvent[]) => void;
    const events = vi.mocked(apiService.getCaseCourtEvents)
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const tab = await screen.findByRole('button', { name: 'События' });
    vi.useFakeTimers();
    try {
      fireEvent.click(tab);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(events.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку событий' }));
    expect(await screen.findByText('По делу пока нет событий.')).toBeTruthy();
    await act(async () => { finish([createJournalEvent({ title: 'Устаревшее заседание' })]); });
    expect(screen.queryByText('Устаревшее заседание')).toBeNull();
  });

  it('PAY-25 journal read status does not present unreceived events as a confirmed zero', async () => {
    type Events = Awaited<ReturnType<typeof apiService.getCaseCourtEvents>>;
    let finish!: (events: Events) => void;
    const pending = new Promise<Events>(resolve => { finish = resolve; });
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(() => pending);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = within(await screen.findByLabelText('Журнал событий дела'));
    expect(journal.getByText('Загрузка событий дела...')).toBeTruthy();
    expect(journal.queryByRole('heading', { name: 'Судебные события (0)' })).toBeNull();
    expect(journal.queryByText(/Показано 0 из 0/)).toBeNull();
    expect(journal.queryByText('По делу пока нет событий.')).toBeNull();
    await act(async () => { finish([]); });
    expect(await journal.findByText('По делу пока нет событий.')).toBeTruthy();
    expect(journal.getByRole('heading', { name: 'Судебные события (0)' })).toBeTruthy();
    expect(journal.getByText(/Показано 0 из 0/)).toBeTruthy();
    expect(apiService.getCaseCourtEvents).toHaveBeenCalledTimes(1);
  });

  it('PAY-25 journal read status retries only the event stream for this case and preserves the filter', async () => {
    let reads = 0;
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(async () => {
      if (++reads === 1) throw new Error('Учебный сбой чтения ленты.');
      return [createJournalEvent({ title: 'Учебное заседание' }), createJournalEvent({ id: 81, title: 'Учебный отчёт' })];
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = within(await screen.findByLabelText('Журнал событий дела'));
    expect(await journal.findByText('Учебный сбой чтения ленты.')).toBeTruthy();
    expect({
      count: Boolean(journal.queryByText(/Показано 0 из 0/)),
      empty: Boolean(journal.queryByText('По делу пока нет событий.')),
      retry: Boolean(journal.queryByRole('button', { name: 'Повторить загрузку событий' })),
    }).toEqual({ count: false, empty: false, retry: true });
    fireEvent.change(journal.getByRole('searchbox', { name: 'Поиск событий' }), { target: { value: 'отчёт' } });
    const otherReads = {
      case: vi.mocked(apiService.getCaseV2).mock.calls.length,
      deadlines: vi.mocked(apiService.getCaseProceduralDeadlines).mock.calls.length,
      parties: vi.mocked(apiService.getCaseCourtParties).mock.calls.length,
    };
    fireEvent.click(journal.getByRole('button', { name: 'Повторить загрузку событий' }));
    expect(await journal.findByText('Учебный отчёт')).toBeTruthy();
    expect(journal.queryByText('Учебное заседание')).toBeNull();
    expect(journal.getByRole('status').textContent).toContain('Показано 1 из 2');
    expect(journal.queryByRole('button', { name: /Добавить событие/ })).toBeNull();
    expect(apiService.getCaseCourtEvents).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(apiService.getCaseCourtEvents).mock.calls) {
      expect(call).toEqual([15, expect.objectContaining({ signal: expect.any(AbortSignal) })]);
    }
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(otherReads.case);
    expect(apiService.getCaseProceduralDeadlines).toHaveBeenCalledTimes(otherReads.deadlines);
    expect(apiService.getCaseCourtParties).toHaveBeenCalledTimes(otherReads.parties);
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('PAY-25 journal 53 rows are represented in the count and can all be filtered', async () => {
    const events = Array.from({ length: 53 }, (_, index) => createJournalEvent({
      id: index + 100, title: `Учебное событие ID-${String(index + 1).padStart(3, '0')}`,
    }));
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue(events);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = within(await screen.findByLabelText('Журнал событий дела'));
    expect(await journal.findByText('Учебное событие ID-001')).toBeTruthy();
    expect(journal.getByRole('heading', { name: 'Судебные события (53)' })).toBeTruthy();
    expect(journal.getAllByRole('listitem')).toHaveLength(53);
    expect(journal.getAllByRole('listitem')[0].textContent).toContain('ID-053');
    fireEvent.change(journal.getByRole('searchbox', { name: 'Поиск событий' }), { target: { value: 'ID-001' } });
    expect(journal.getAllByRole('listitem')).toHaveLength(1);
    expect(journal.getByRole('status').textContent).toContain('Показано 1 из 53');
    expect(apiService.getCaseCourtEvents).toHaveBeenCalledTimes(1);
  });

  it('PAY-25 review: ignores delayed court events after switching cases', async () => {
    type Events = Awaited<ReturnType<typeof apiService.getCaseCourtEvents>>;
    let finishOld!: (events: Events) => void;
    const oldEvents = new Promise<Events>(resolve => { finishOld = resolve; });
    const event = { canRecordHearingOutcome: false, id: 71, clientCaseId: 16, eventType: 'hearing', eventTypeLabel: 'Заседание',
      title: 'Событие текущего дела', scheduledAt: '2026-10-12T10:00:00Z', allDay: false, courtInstance: 'first',
      courtInstanceLabel: 'Первая инстанция', movementStatus: 'scheduled', movementStatusLabel: 'Назначено',
      sourceType: 'manual', createdAt: '2026-10-01T00:00:00Z', isOverdue: false };
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(id => id === 15 ? oldEvents : Promise.resolve([event]));
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Дело 15');
    fireEvent.click(screen.getByRole('button', { name: 'События' }));
    await waitFor(() => expect(apiService.getCaseCourtEvents).toHaveBeenCalledWith(15, expect.objectContaining({ signal: expect.any(AbortSignal) })));
    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
    await screen.findByText('Дело 16');
    fireEvent.click(screen.getByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('Событие текущего дела');
    await act(async () => { finishOld([{ ...event, id: 70, clientCaseId: 15, title: 'Запоздалое событие прошлого дела' }]); });
    expect(within(journal).getByText('Событие текущего дела')).toBeTruthy();
    expect(screen.queryByText('Запоздалое событие прошлого дела')).toBeNull();
  });

  it('PAY-25: shows the event journal newest first, marks the source and leads to the court tab to add an event', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 51,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Старое заседание',
        scheduledAt: '2026-06-01T09:00:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'scheduled',
        movementStatusLabel: 'Назначено',
        sourceType: 'manual',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
      {
        canRecordHearingOutcome: false,
        id: 52,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Новое заседание',
        scheduledAt: '2026-07-01T09:00:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'scheduled',
        movementStatusLabel: 'Назначено',
        sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    const titles = within(journal).getAllByText(/заседание$/u).map((node) => node.textContent);
    expect(titles).toEqual(['Новое заседание', 'Старое заседание']);
    expect(within(journal).getByText('ГАС «Правосудие»')).toBeTruthy();
    expect(within(journal).getByRole('heading', { name: 'Судебные события (2)' })).toBeTruthy();

    fireEvent.click(within(journal).getByRole('button', { name: /Добавить событие/ }));
    expect(screen.queryByLabelText('Журнал событий дела')).toBeNull();
  });

  it('PAY-25 filters: combines search and type, resets the list and never refetches or grants creation', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      createJournalEvent({ title: 'Проверка заявления', description: 'Подготовка материалов', courtName: 'Арбитражный суд', resultSummary: 'Принято к рассмотрению' }),
      createJournalEvent({ id: 81, title: 'Получено определение', eventType: 'ruling', eventTypeLabel: 'Определение', description: 'Подготовка ответа' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('Получено определение');
    const reads = vi.mocked(apiService.getCaseCourtEvents).mock.calls.length;
    const search = within(journal).getByRole('searchbox', { name: 'Поиск событий' });
    for (const query of [' ПРОВЕРКА ', 'арбитражный', 'ПРИНЯТО']) {
      fireEvent.change(search, { target: { value: query } });
      expect(within(journal).getByText('Проверка заявления')).toBeTruthy();
      expect(within(journal).queryByText('Получено определение')).toBeNull();
    }
    fireEvent.change(search, { target: { value: 'подготовка' } });
    fireEvent.change(within(journal).getByLabelText('Тип события', { selector: 'select' }), { target: { value: 'ruling' } });
    expect(within(journal).getByText('Получено определение')).toBeTruthy();
    expect(within(journal).queryByText('Проверка заявления')).toBeNull();
    expect(within(journal).getByRole('status').textContent).toContain('Показано 1 из 2');
    fireEvent.change(search, { target: { value: 'нет совпадений' } });
    expect(within(journal).getByText('Нет судебных событий, соответствующих фильтрам.')).toBeTruthy();
    fireEvent.click(within(journal).getByRole('button', { name: 'Сбросить фильтры событий' }));
    expect(within(journal).getByText('Проверка заявления')).toBeTruthy();
    expect(within(journal).getByText('Получено определение')).toBeTruthy();
    expect(apiService.getCaseCourtEvents).toHaveBeenCalledTimes(reads);
    expect(within(journal).queryByRole('button', { name: /Добавить событие/u })).toBeNull();
  });

  it('PAY-25 filters: uses inclusive profile dates and keeps all-day dates without shifting UTC or invalid data', async () => {
    vi.mocked(apiService.getUserSetting).mockImplementation(key => key === 'profile.timeZoneId'
      ? Promise.resolve({ key, value: 'Europe/Samara' }) : Promise.resolve(null));
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      createJournalEvent({ title: 'Событие после полуночи', scheduledAt: '2026-10-12T23:30:00' }),
      createJournalEvent({ id: 81, title: 'Календарный день 12', scheduledAt: '2026-10-12T00:00:00Z', allDay: true }),
      createJournalEvent({ id: 82, title: 'Конец выбранного дня', scheduledAt: '2026-10-13T19:59:59Z' }),
      createJournalEvent({ id: 83, title: 'Следующий день', scheduledAt: '2026-10-13T20:00:00Z' }),
      createJournalEvent({ id: 84, title: 'Неизвестная дата', scheduledAt: 'invalid-date', allDay: true }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('13.10.2026, 03:30');
    fireEvent.change(within(journal).getByLabelText('События с даты', { selector: 'input' }), { target: { value: '2026-10-13' } });
    fireEvent.change(within(journal).getByLabelText('События по дату', { selector: 'input' }), { target: { value: '2026-10-13' } });
    expect(within(journal).getByText('Событие после полуночи')).toBeTruthy();
    expect(within(journal).getByText('Конец выбранного дня')).toBeTruthy();
    for (const title of ['Календарный день 12', 'Следующий день', 'Неизвестная дата']) expect(within(journal).queryByText(title)).toBeNull();
    fireEvent.change(within(journal).getByLabelText('События с даты', { selector: 'input' }), { target: { value: '2026-10-12' } });
    fireEvent.change(within(journal).getByLabelText('События по дату', { selector: 'input' }), { target: { value: '2026-10-12' } });
    expect(within(journal).getByText('Календарный день 12')).toBeTruthy();
    expect(within(journal).queryByText('Событие после полуночи')).toBeNull();
  });

  it('PAY-25 filters: explains a reversed period and recovers when its dates are corrected', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([createJournalEvent({ allDay: true })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    const journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('12.10.2026 · весь день');
    fireEvent.change(within(journal).getByLabelText('События с даты', { selector: 'input' }), { target: { value: '2026-10-13' } });
    fireEvent.change(within(journal).getByLabelText('События по дату', { selector: 'input' }), { target: { value: '2026-10-12' } });
    expect(within(journal).getByRole('alert').textContent).toContain('Начало периода должно быть не позже окончания.');
    expect(within(journal).getByRole('status').textContent).toContain('Показано 0 из 1');
    fireEvent.change(within(journal).getByLabelText('События с даты', { selector: 'input' }), { target: { value: '2026-10-12' } });
    expect(within(journal).queryByRole('alert')).toBeNull();
    expect(within(journal).getByRole('status').textContent).toContain('Показано 1 из 1');
  });

  it('PAY-25 filters: resets restrictions when changing to another case', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(async id => [createJournalEvent({ clientCaseId: id, title: `Событие дела ${id}` })]);
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'События' }));
    let journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('Событие дела 15');
    fireEvent.change(within(journal).getByRole('searchbox', { name: 'Поиск событий' }), { target: { value: 'дела 15' } });
    fireEvent.change(within(journal).getByLabelText('События с даты', { selector: 'input' }), { target: { value: '2027-01-01' } });
    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
    await screen.findByText('Дело 16');
    fireEvent.click(screen.getByRole('button', { name: 'События' }));
    journal = await screen.findByLabelText('Журнал событий дела');
    await within(journal).findByText('Событие дела 16');
    expect((within(journal).getByRole('searchbox', { name: 'Поиск событий' }) as HTMLInputElement).value).toBe('');
    expect((within(journal).getByLabelText('События с даты', { selector: 'input' }) as HTMLInputElement).value).toBe('');
    expect(within(journal).queryByRole('button', { name: 'Сбросить фильтры событий' })).toBeNull();
  });

  it('PAY-24: opens a case task through the common task card and shows how many tasks are listed', async () => {
    const onOpenTask = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} onOpenTask={onOpenTask} />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Проверить движение по делу')).toBeTruthy();
    expect(screen.getByText(/Показано \d+ из \d+/u)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Задачи по делу \(\d+\)/u })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть задачу: Проверить движение по делу' }));
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTask).toHaveBeenCalledWith(expect.any(Number));
  });

  it('PAY-23 review: uses one document search and keeps filters available after an empty result', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByText('Заявление.docx');
    expect(screen.getAllByLabelText(/Поиск (?:по )?документ(?:ам|ов) дела/u)).toHaveLength(1);

    const search = screen.getByLabelText('Поиск документов дела');
    fireEvent.change(search, { target: { value: 'несуществующий файл' } });
    expect(screen.queryByText('Заявление.docx')).toBeNull();
    expect(screen.getByText('Показано 0 из 1')).toBeTruthy();
    expect(screen.getByLabelText('Фильтр документов по типу')).toBeTruthy();
    expect(screen.getByLabelText('Фильтр документов по статусу')).toBeTruthy();
    expect(screen.getByLabelText('Только актуальные версии')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Заявление.docx')).toBeTruthy();
  });

  it('shows a document loading error and retries without treating it as an empty list', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCaseDocuments)
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockRejectedValueOnce(new Error('Still unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить документы дела');
    expect(screen.queryByText('Заявление.docx')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку документов' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Не удалось загрузить документы дела');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку документов' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a late document error after leaving and reopening the documents tab', async () => {
    let reject!: (error: Error) => void;
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCaseDocuments).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    await act(async () => { reject(new Error('Late failure')); });
    expect(screen.getByText('Заявление.docx')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries a timed-out document list without adopting the original response', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    const request = vi.mocked(apiService.getCaseDocuments);
    let finish!: (items: ClientCaseDocument[]) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    const original = request.mock.lastCall?.[1];
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(original?.aborted).toBe(true);
    const retry = screen.getByRole('button', { name: 'Повторить загрузку документов' });
    await act(async () => { fireEvent.click(retry); });
    expect(screen.getByText('Заявление.docx')).toBeTruthy();
    await act(async () => { finish([createCaseDocument({ originalFileName: 'Запоздалый файл.pdf' })]); });
    expect(screen.queryByText('Запоздалый файл.pdf')).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
  });

  describe('bound Yandex folder', () => {
    const version = 'e2f3bf04-8481-4f6c-8968-882ca2a1937c';
    const folderName = 'Папка дела на Яндекс.Диске';
    const checkedLabel = 'Папка проверена';
    const firstCheck = '2026-12-01T08:01:00+00:00';
    const nextCheck = '2026-12-01T08:02:00+00:00';
    const listing = (path: string, items: CaseYandexDiskListingDto['page']['items'], offset = 0, total = items.length): CaseYandexDiskListingDto =>
      ({ bindingVersion: version, page: { path, items, offset, total, limit: 100 } });

    beforeEach(() => {
      vi.mocked(apiService.getCaseYandexDiskFolder).mockReset().mockResolvedValue({ version });
      vi.mocked(apiService.listCaseYandexDiskFolder).mockReset();
      vi.mocked(apiService.downloadCaseYandexDiskFile).mockReset();
    });

    async function openDocuments() {
      await screen.findByText('ЗЕМЦОВ - банкротство');
      fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
      return within(await screen.findByRole('region', { name: folderName }));
    }

    it('allows reading an existing archive folder without offering to upload', async () => {
      const archive = listing('', [{ name: 'архив.txt', path: 'архив.txt', type: 'file' }]);
      vi.mocked(apiService.listCaseYandexDiskFolder).mockResolvedValueOnce({
        ...archive, page: { ...archive.page, isReadOnly: true },
      });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      expect(await panel.findByText('Архивная папка доступна только для чтения.')).toBeTruthy();
      expect(panel.getByRole('button', { name: 'Скачать файл архив.txt' })).toBeTruthy();
      expect(panel.queryByLabelText('Файл для папки дела')).toBeNull();
      expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
    });

    it('keeps the selected file and exact folder version through a retried upload', async () => {
      vi.mocked(apiService.listCaseYandexDiskFolder)
        .mockResolvedValueOnce(listing('', []))
        .mockResolvedValueOnce({
          ...listing('', [{ name: 'копия.txt', path: 'копия.txt', type: 'file' }]),
          checkedAt: nextCheck,
        });
      vi.mocked(apiService.uploadCaseDocument).mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable - {"message":"Подтверждаем копию."}'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      const panel = await openDocuments();
      expect(panel.queryByLabelText('Файл для папки дела')).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      const input = await panel.findByLabelText('Файл для папки дела');
      const file = new File(['test document'], 'копия.txt', { type: 'text/plain' });
      fireEvent.change(input, { target: { files: [file] } });
      fireEvent.click(panel.getByRole('button', { name: 'Загрузить в папку дела' }));
      expect((await panel.findByRole('alert')).textContent).toContain('Подтверждаем копию');
      expect(apiService.listCaseYandexDiskFolder).toHaveBeenCalledTimes(1);
      const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
      fireEvent.click(panel.getByRole('button', { name: 'Загрузить в папку дела' }));
      expect(await panel.findByText('Документ добавлен в дело.')).toBeTruthy();
      expect(await panel.findByRole('button', { name: 'Скачать файл копия.txt' })).toBeTruthy();
      expect(apiService.listCaseYandexDiskFolder).toHaveBeenCalledTimes(2);
      expect(apiService.listCaseYandexDiskFolder).toHaveBeenLastCalledWith(15, '', 100, 0, expect.any(AbortSignal));
      expect(apiService.uploadCaseDocument).toHaveBeenCalledTimes(2);
      expect(apiService.uploadCaseDocument).toHaveBeenNthCalledWith(1, 15, file, { caseFolderBindingVersion: version });
      expect(apiService.uploadCaseDocument).toHaveBeenNthCalledWith(2, 15, file, { caseFolderBindingVersion: version });
      await waitFor(() => expect(vi.mocked(apiService.getCaseDocuments).mock.calls.length).toBeGreaterThan(reads));
    });

    it.each(['timeout', 'temporary failure', 'access denied', 'binding changed'] as const)(
      'handles a folder refresh %s after a confirmed upload',
      async (outcome) => {
        const read = vi.mocked(apiService.listCaseYandexDiskFolder);
        const file = new File(['test document'], 'Загруженный файл.txt', { type: 'text/plain' });
        const updated = listing('', [{ name: file.name, path: file.name, type: 'file' }]);
        read.mockResolvedValueOnce(listing('', []));
        if (outcome === 'timeout') read.mockImplementationOnce(() => new Promise(() => {}));
        else if (outcome === 'temporary failure') read.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'));
        else if (outcome === 'access denied') read.mockRejectedValueOnce(new Error('HTTP 403 Forbidden'));
        else read.mockResolvedValueOnce({ ...updated, bindingVersion: 'another-version' });
        read.mockResolvedValueOnce(updated);

        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
        const panel = await openDocuments();
        fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
        fireEvent.change(await panel.findByLabelText('Файл для папки дела'), { target: { files: [file] } });
        const submit = panel.getByRole('button', { name: 'Загрузить в папку дела' });
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        await act(async () => { fireEvent.click(submit); });
        if (outcome === 'timeout') {
          await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
          expect(read.mock.calls[1][4].aborted).toBe(true);
        }
        const keepsConfirmation = outcome === 'timeout' || outcome === 'temporary failure';
        const notice = 'Документ добавлен в дело.';
        expect(Boolean(panel.queryByText(notice))).toBe(keepsConfirmation);
        expect(panel.getByRole('alert')).toBeTruthy();
        expect(panel.queryByLabelText('Файл для папки дела')).toBeNull();
        if (keepsConfirmation) {
          await act(async () => { fireEvent.click(panel.getByRole('button', { name: 'Обновить список файлов папки' })); });
          expect(panel.getByText(notice)).toBeTruthy();
          expect(panel.getByRole('button', { name: `Скачать файл ${file.name}` })).toBeTruthy();
          expect(read).toHaveBeenLastCalledWith(15, '', 100, 0, expect.any(AbortSignal));
          expect(apiService.getCaseYandexDiskFolder).toHaveBeenCalledTimes(1);
        } else {
          expect(panel.queryByRole('button', { name: 'Обновить список файлов папки' })).toBeNull();
          expect(panel.queryByRole('button', { name: `Скачать файл ${file.name}` })).toBeNull();
        }
        expect(apiService.uploadCaseDocument).toHaveBeenCalledExactlyOnceWith(15, file, { caseFolderBindingVersion: version });
      },
    );

    it('browses only direct relative folders and bounded pages for a read-only case viewer', async () => {
      const path = 'Документы';
      const subfolder = 'عقود ١';
      const subpath = `${path}/${subfolder}`;
      const root = {
        ...listing('', [
          { name: path, path, type: 'dir' },
          { name: 'Копия.pdf', path: 'Копия.pdf', type: 'file' },
          { name: 'Чужая папка', path: '../Чужая папка', type: 'dir' },
        ], 0, 101),
        checkedAt: firstCheck,
      };
      vi.mocked(apiService.listCaseYandexDiskFolder)
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce(listing(path, [{ name: subfolder, path: subpath, type: 'dir' }]))
        .mockResolvedValueOnce(listing(subpath, [{ name: 'عقد.pdf', path: `${subpath}/عقد.pdf`, type: 'file' }]))
        .mockResolvedValueOnce(listing(path, [{ name: subfolder, path: subpath, type: 'dir' }]))
        .mockResolvedValueOnce(root)
        .mockResolvedValueOnce({
          ...listing('', [{ name: 'Последний.pdf', path: 'Последний.pdf', type: 'file' }], 100, 101),
          checkedAt: nextCheck,
        })
        .mockResolvedValueOnce(root);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} canSendToYandexDisk={false} />);
      const panel = await openDocuments();
      expect(apiService.getCaseYandexDiskFolder).not.toHaveBeenCalled();
      expect(apiService.listCaseYandexDiskFolder).not.toHaveBeenCalled();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      await panel.findByText('Копия.pdf');
      expect(panel.queryByLabelText('Файл для папки дела')).toBeNull();
      expect(panel.getByText(checkedLabel).querySelector('time')?.dateTime).toBe(firstCheck);
      expect(panel.getByRole('button', { name: 'Скачать файл Копия.pdf' })).toBeTruthy();
      expect(panel.queryByRole('button', { name: 'Чужая папка' })).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: path }));
      const openSubfolder = await panel.findByRole('button', { name: subfolder });
      expect(panel.queryByText(checkedLabel)).toBeNull();
      fireEvent.click(openSubfolder);
      await panel.findByText('عقد.pdf');
      fireEvent.click(panel.getByRole('button', { name: 'На уровень выше' }));
      await panel.findByRole('button', { name: subfolder });
      fireEvent.click(panel.getByRole('button', { name: 'На уровень выше' }));
      fireEvent.click(await panel.findByRole('button', { name: 'Следующая страница' }));
      await panel.findByText('Последний.pdf');
      expect(panel.getByText(checkedLabel).querySelector('time')?.dateTime).toBe(nextCheck);
      expect(panel.getByRole('button', { name: 'Следующая страница' })).toHaveProperty('disabled', true);
      fireEvent.click(panel.getByRole('button', { name: 'Предыдущая страница' }));
      await panel.findByText('Копия.pdf');
      expect(apiService.getCaseYandexDiskFolder).toHaveBeenCalledExactlyOnceWith(15, expect.any(AbortSignal));
      expect(vi.mocked(apiService.listCaseYandexDiskFolder).mock.calls.map(call => call.slice(0, 4))).toEqual([
        [15, '', 100, 0], [15, path, 100, 0], [15, subpath, 100, 0], [15, path, 100, 0],
        [15, '', 100, 0], [15, '', 100, 100], [15, '', 100, 0],
      ]);
    });

    it.each(['binding', 'listing'] as const)('allows another folder read after a stalled %s request', async phase => {
      const readBinding = vi.mocked(apiService.getCaseYandexDiskFolder);
      const readListing = vi.mocked(apiService.listCaseYandexDiskFolder);
      let reply!: () => void;
      if (phase === 'binding') {
        readBinding.mockImplementationOnce(() => new Promise(resolve => { reply = () => resolve({ version }); }));
      } else {
        readListing.mockImplementationOnce(() => new Promise(resolve => {
          reply = () => resolve(listing('', [{ name: 'Запоздалый.pdf', path: 'Запоздалый.pdf', type: 'file' }]));
        }));
      }
      readListing.mockResolvedValue(listing('', [{ name: 'Проверенный.pdf', path: 'Проверенный.pdf', type: 'file' }]));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const panel = await openDocuments();
      vi.useFakeTimers();
      onTestFinished(() => { vi.useRealTimers(); });
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect((phase === 'binding' ? readBinding.mock.calls[0][1] : readListing.mock.calls[0][4])?.aborted).toBe(true);
      expect(panel.getByRole('alert').textContent).toContain('Яндекс.Диск не ответил');
      await act(async () => { reply(); });
      expect(panel.queryByText('Запоздалый.pdf')).toBeNull();
      expect(readListing).toHaveBeenCalledTimes(phase === 'binding' ? 0 : 1);
      await act(async () => { fireEvent.click(panel.getByRole('button', { name: 'Открыть заново' })); });
      expect(panel.getByText('Проверенный.pdf')).toBeTruthy();
      expect(readBinding).toHaveBeenCalledTimes(2);
    });

    it('retries the same page after a timeout inside the folder', async () => {
      const path = 'Вложения';
      const readListing = vi.mocked(apiService.listCaseYandexDiskFolder);
      readListing.mockResolvedValueOnce(listing('', [{ name: path, path, type: 'dir' }]))
        .mockResolvedValueOnce(listing(path, [{ name: 'Первая.pdf', path: `${path}/Первая.pdf`, type: 'file' }], 0, 101))
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValueOnce(listing(path, [{ name: 'Вторая.pdf', path: `${path}/Вторая.pdf`, type: 'file' }], 100, 101));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      fireEvent.click(await panel.findByRole('button', { name: path }));
      const nextPage = await panel.findByRole('button', { name: 'Следующая страница' });
      vi.useFakeTimers();
      onTestFinished(() => { vi.useRealTimers(); });
      fireEvent.click(nextPage);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(readListing.mock.calls[2][4]?.aborted).toBe(true);
      await act(async () => { fireEvent.click(panel.getByRole('button', { name: 'Открыть заново' })); });
      expect(readListing).toHaveBeenLastCalledWith(15, path, 100, 100, expect.any(AbortSignal));
      expect(panel.getByText('Вторая.pdf')).toBeTruthy();
    });

    it.each(['success', 'close', 'binding', 'timeout'])('keeps a download tied to the current case page and file on %s', async outcome => {
      const name = 'Акт #1.pdf';
      const blob = new Blob(['synthetic file bytes'], { type: 'application/octet-stream' });
      const root = listing('', [
        { name, path: name, type: 'file' },
        { name: 'Чужой.pdf', path: '../Чужой.pdf', type: 'file' },
      ]);
      vi.mocked(apiService.listCaseYandexDiskFolder).mockResolvedValueOnce(root);
      const createUrl = vi.fn<(file: Blob) => string>(() => 'blob:case-folder-test');
      const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      onTestFinished(() => {
        click.mockRestore();
        if (old) Object.defineProperty(URL, 'createObjectURL', old);
        else Reflect.deleteProperty(URL, 'createObjectURL');
      });
      const fetchFile = vi.mocked(apiService.downloadCaseYandexDiskFile);
      let finish!: (file: { blob: Blob; fileName: string }) => void;
      fetchFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      if (outcome === 'binding') fetchFile.mockRejectedValueOnce(new Error('HTTP 409 Conflict'));
      if (outcome === 'timeout') fetchFile.mockResolvedValueOnce({ blob, fileName: name });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} canSendToYandexDisk={false} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      const button = await panel.findByRole('button', { name: `Скачать файл ${name}` });
      if (outcome === 'timeout') {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
      }
      expect(panel.queryByRole('button', { name: 'Скачать файл Чужой.pdf' })).toBeNull();
      fireEvent.click(button);
      expect(fetchFile).toHaveBeenCalledExactlyOnceWith(15, version, name, expect.any(AbortSignal));
      expect(button).toHaveProperty('disabled', true);
      if (outcome === 'close') {
        fireEvent.click(panel.getByRole('button', { name: 'Закрыть папку' }));
        expect(fetchFile.mock.calls[0][3].aborted).toBe(true);
      }
      if (outcome === 'timeout') {
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(fetchFile.mock.calls[0][3].aborted).toBe(true);
        expect(button).toHaveProperty('disabled', false);
        expect(panel.getByRole('alert').textContent).toContain('Повторите скачивание');
      }
      await act(async () => { finish({ blob, fileName: name }); });
      if (outcome === 'close') {
        expect(createUrl).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
        return;
      }
      if (outcome === 'timeout') {
        expect(createUrl.mock.calls.some(([value]) => value === blob)).toBe(false);
        expect(click).not.toHaveBeenCalled();
        expect(fetchFile).toHaveBeenCalledOnce();
        await act(async () => { fireEvent.click(button); });
        expect(fetchFile).toHaveBeenCalledTimes(2);
      }
      expect(createUrl).toHaveBeenCalledExactlyOnceWith(blob);
      expect(click).toHaveBeenCalledOnce();
      if (outcome === 'binding') {
        fireEvent.click(button);
        expect((await panel.findByRole('alert')).textContent).toContain('Привязка папки дела изменилась');
        expect(panel.queryByText(name)).toBeNull();
        expect(click).toHaveBeenCalledOnce();
      }
    });

    it('shows a safe empty binding state without requesting resources', async () => {
      vi.mocked(apiService.getCaseYandexDiskFolder).mockRejectedValueOnce(new Error('HTTP 404 Not Found'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      expect((await panel.findByRole('alert')).textContent).toContain('не привязана или недоступна');
      expect(apiService.listCaseYandexDiskFolder).not.toHaveBeenCalled();
    });

    it('does not list resources when access changes during the binding read', async () => {
      let finish!: (value: { version: string }) => void;
      vi.mocked(apiService.getCaseYandexDiskFolder).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      const signal = vi.mocked(apiService.getCaseYandexDiskFolder).mock.calls[0][1];
      vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('HTTP 403 Forbidden'));
      fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, {
        detail: { source: 'realtime', reason: 'role-permissions-changed' },
      }));
      expect(signal.aborted).toBe(true);
      expect(screen.queryByRole('region', { name: folderName })).toBeNull();
      await act(async () => { finish({ version }); });
      expect(apiService.listCaseYandexDiskFolder).not.toHaveBeenCalled();
    });

    it.each([403, 409, 200])('discards the previous page on HTTP %s or a mismatched binding', async status => {
      vi.mocked(apiService.listCaseYandexDiskFolder).mockResolvedValueOnce({
        ...listing('', [{ name: 'Исходный.pdf', path: 'Исходный.pdf', type: 'file' }], 0, 101),
        checkedAt: firstCheck,
      });
      if (status === 200) {
        vi.mocked(apiService.listCaseYandexDiskFolder).mockResolvedValueOnce({
          ...listing('', [{ name: 'Другая привязка.pdf', path: 'Другая привязка.pdf', type: 'file' }], 100, 101),
          bindingVersion: '56e6b813-8bda-433e-828e-08dcfbdd98b6',
          checkedAt: nextCheck,
        });
      } else {
        vi.mocked(apiService.listCaseYandexDiskFolder).mockRejectedValueOnce(new Error(`HTTP ${status} Changed`));
      }
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      await panel.findByText('Исходный.pdf');
      expect(panel.getByText(checkedLabel)).toBeTruthy();
      fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
      expect(panel.queryByText('Исходный.pdf')).toBeNull();
      expect(panel.queryByText(checkedLabel)).toBeNull();
      expect((await panel.findByRole('alert')).textContent).toContain(status === 403 ? 'Нет доступа' : 'Привязка папки дела изменилась');
      expect(panel.queryByText('Другая привязка.pdf')).toBeNull();
      expect(panel.queryByText(checkedLabel)).toBeNull();
    });

    it.each(['case', 'access', 'session', 'close'])('aborts a pending page and ignores its contents after %s changes', async boundary => {
      const session = documentCopyTestSession(); onTestFinished(() => session.restore());
      let finish!: (value: CaseYandexDiskListingDto) => void;
      vi.mocked(apiService.listCaseYandexDiskFolder)
        .mockResolvedValueOnce({
          ...listing('', [{ name: 'Исходный.pdf', path: 'Исходный.pdf', type: 'file' }], 0, 101),
          checkedAt: firstCheck,
        })
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const props = { caseId: 15, onBack: vi.fn(), caseAccessKey: 'old' };
      const view = render(<CaseDetailPage {...props} />);
      const panel = await openDocuments();
      fireEvent.click(panel.getByRole('button', { name: 'Открыть папку' }));
      await panel.findByText('Исходный.pdf');
      expect(panel.getByText(checkedLabel)).toBeTruthy();
      fireEvent.click(panel.getByRole('button', { name: 'Следующая страница' }));
      expect(panel.queryByText('Исходный.pdf')).toBeNull();
      expect(panel.queryByText(checkedLabel)).toBeNull();
      const signal = vi.mocked(apiService.listCaseYandexDiskFolder).mock.calls[1][4];
      if (boundary === 'close') fireEvent.click(panel.getByRole('button', { name: 'Закрыть папку' }));
      else if (boundary === 'case') {
        vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ id: 16, title: 'Другое дело' }));
        view.rerender(<CaseDetailPage {...props} caseId={16} />);
      } else if (boundary === 'access') {
        vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('HTTP 403 Forbidden'));
        view.rerender(<CaseDetailPage {...props} caseAccessKey="revoked" />);
      } else {
        session.replace('logout');
        view.rerender(<CaseDetailPage {...props} />);
      }
      expect(signal.aborted).toBe(true);
      await act(async () => {
        finish({
          ...listing('', [{ name: 'Чужой ответ.pdf', path: 'Чужой ответ.pdf', type: 'file' }], 100, 101),
          checkedAt: nextCheck,
        });
      });
      expect(screen.queryByText('Исходный.pdf')).toBeNull();
      expect(screen.queryByText('Чужой ответ.pdf')).toBeNull();
      expect(screen.queryByText(checkedLabel)).toBeNull();
      expect(apiService.listCaseYandexDiskFolder).toHaveBeenCalledTimes(2);
    });

    describe('binding form', () => {
      const connections = [{ id: 'fixture-disk', name: 'Тестовый диск', rootPath: 'disk:/Клиенты' }];
      const freshVersion = '56e6b813-8bda-433e-828e-08dcfbdd98b6';
      const path = 'Клиент/عقود + #/  ';

      beforeEach(() => {
        vi.mocked(apiService.getCaseYandexDiskBindingOptions).mockReset();
        vi.mocked(apiService.bindCaseYandexDiskFolder).mockReset();
      });

      async function openBinding(panel: ReturnType<typeof within>) {
        fireEvent.click(panel.getByRole('button', { name: 'Настроить привязку папки' }));
        const form = within(await panel.findByRole('form', { name: 'Привязка папки Яндекс.Диска' }));
        await form.findByLabelText('Путь к существующей папке');
        return form;
      }

      function chooseFolder(form: ReturnType<typeof within>, selectedPath: string) {
        fireEvent.change(form.getByLabelText('Подключение Яндекс.Диска'), { target: { value: 'fixture-disk' } });
        fireEvent.change(form.getByLabelText('Путь к существующей папке'), { target: { value: selectedPath } });
      }

      it('retries binding options after a timeout and discards the late response', async () => {
        let finish!: (value: { version: string; connections: typeof connections }) => void;
        const read = vi.mocked(apiService.getCaseYandexDiskBindingOptions);
        read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
          .mockResolvedValueOnce({ version: null, connections });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canBindYandexDiskFolder />);
        const panel = await openDocuments();
        vi.useFakeTimers();
        try {
          fireEvent.click(panel.getByRole('button', { name: 'Настроить привязку папки' }));
          const form = within(panel.getByRole('form', { name: 'Привязка папки Яндекс.Диска' }));
          const signal = read.mock.calls[0][1];
          await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
          expect(signal.aborted).toBe(true);
          expect(form.getByRole('alert').textContent).toContain('Сведения о привязке папки не успели загрузиться');
          await act(async () => {
            fireEvent.click(form.getByRole('button', { name: 'Обновить сведения о привязке' }));
          });
          expect(form.getByRole('button', { name: 'Привязать папку' })).toBeTruthy();
          await act(async () => { finish({ version: freshVersion, connections: [] }); });
          expect(form.getByRole('button', { name: 'Привязать папку' })).toBeTruthy();
          expect(read).toHaveBeenCalledTimes(2);
          expect(apiService.bindCaseYandexDiskFolder).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });

      it('checks the current binding after a save timeout before allowing another change', async () => {
        let finish!: (value: { version: string }) => void;
        const read = vi.mocked(apiService.getCaseYandexDiskBindingOptions);
        read.mockResolvedValueOnce({ version: null, connections })
          .mockResolvedValueOnce({ version: freshVersion, connections });
        const save = vi.mocked(apiService.bindCaseYandexDiskFolder);
        save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
          .mockResolvedValueOnce({ version });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canBindYandexDiskFolder />);
        const panel = await openDocuments();
        const form = await openBinding(panel);
        chooseFolder(form, path);
        vi.useFakeTimers();
        try {
          fireEvent.click(form.getByRole('button', { name: 'Привязать папку' }));
          await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
          expect(save.mock.calls[0][2].aborted).toBe(true);
          expect(form.getByRole('alert').textContent).toContain('Сохранение привязки не подтвердилось');
          expect(save).toHaveBeenCalledOnce();
          expect(read).toHaveBeenCalledOnce();
          await act(async () => {
            fireEvent.click(form.getByRole('button', { name: 'Обновить сведения о привязке' }));
          });
          expect(form.getByRole('button', { name: 'Заменить привязку' })).toHaveProperty('disabled', true);
          expect(form.getByLabelText('Путь к существующей папке')).toHaveProperty('value', '');
          await act(async () => { finish({ version: freshVersion }); });
          expect(panel.queryByText('Папка привязана.')).toBeNull();
          expect(save).toHaveBeenCalledOnce();
          chooseFolder(form, 'Клиент/Новая папка');
          await act(async () => {
            fireEvent.click(form.getByRole('button', { name: 'Заменить привязку' }));
          });
          expect(save).toHaveBeenNthCalledWith(2, 15, {
            connectionId: 'fixture-disk', folderPath: 'Клиент/Новая папка', expectedVersion: freshVersion,
          }, expect.any(AbortSignal));
          expect(panel.getByText('Папка привязана.')).toBeTruthy();
        } finally {
          vi.useRealTimers();
        }
      });

      it.each([
        { failure: new Error('HTTP 409 Conflict'), message: 'подтвердите выбор заново' },
        { failure: new TypeError('Failed to fetch'), message: 'Не удалось подтвердить изменение' },
      ])('keeps the selected folder explicit and refreshes version only after $message', async ({ failure, message }) => {
        vi.mocked(apiService.getCaseYandexDiskBindingOptions)
          .mockResolvedValueOnce({ version: null, connections })
          .mockResolvedValueOnce({ version: freshVersion, connections });
        vi.mocked(apiService.bindCaseYandexDiskFolder)
          .mockRejectedValueOnce(failure)
          .mockResolvedValueOnce({ version });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canBindYandexDiskFolder />);
        const panel = await openDocuments();
        expect(apiService.getCaseYandexDiskBindingOptions).not.toHaveBeenCalled();
        const form = await openBinding(panel);
        expect(form.getByLabelText('Подключение Яндекс.Диска')).toHaveProperty('value', '');
        expect(form.getByLabelText('Путь к существующей папке')).toHaveProperty('value', '');
        const submit = form.getByRole('button', { name: 'Привязать папку' });
        expect(submit).toHaveProperty('disabled', true);
        chooseFolder(form, '../Соседнее дело');
        expect(submit).toHaveProperty('disabled', true);
        expect(apiService.bindCaseYandexDiskFolder).not.toHaveBeenCalled();
        chooseFolder(form, path);
        fireEvent.click(submit);
        expect((await form.findByRole('alert')).textContent).toContain(message);
        expect(apiService.bindCaseYandexDiskFolder).toHaveBeenCalledExactlyOnceWith(15, {
          connectionId: 'fixture-disk', folderPath: path, expectedVersion: null,
        }, expect.any(AbortSignal));
        expect(apiService.getCaseYandexDiskBindingOptions).toHaveBeenCalledTimes(1);
        expect(form.queryByRole('button', { name: 'Заменить привязку' })).toBeNull();

        fireEvent.click(form.getByRole('button', { name: 'Обновить сведения о привязке' }));
        const replace = await form.findByRole('button', { name: 'Заменить привязку' });
        expect(replace).toHaveProperty('disabled', true);
        expect(form.getByLabelText('Подключение Яндекс.Диска')).toHaveProperty('value', '');
        expect(form.getByLabelText('Путь к существующей папке')).toHaveProperty('value', '');
        chooseFolder(form, path);
        fireEvent.click(replace);
        expect(await panel.findByText('Папка привязана.')).toBeTruthy();
        expect(apiService.bindCaseYandexDiskFolder).toHaveBeenNthCalledWith(2, 15, {
          connectionId: 'fixture-disk', folderPath: path, expectedVersion: freshVersion,
        }, expect.any(AbortSignal));
        expect(apiService.listCaseYandexDiskFolder).not.toHaveBeenCalled();
      });

      it('withholds editing without both permissions and ignores a save after revocation', async () => {
        vi.mocked(apiService.getCaseYandexDiskBindingOptions).mockResolvedValue({ version: null, connections });
        let finish!: (value: { version: string }) => void;
        vi.mocked(apiService.bindCaseYandexDiskFolder).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const props = { caseId: 15, onBack: vi.fn() };
        const view = render(<CaseDetailPage {...props} canEdit={false} canBindYandexDiskFolder />);
        let panel = await openDocuments();
        expect(panel.queryByRole('button', { name: 'Настроить привязку папки' })).toBeNull();
        view.rerender(<CaseDetailPage {...props} canEdit canBindYandexDiskFolder={false} />);
        panel = await openDocuments();
        expect(panel.queryByRole('button', { name: 'Настроить привязку папки' })).toBeNull();
        expect(apiService.getCaseYandexDiskBindingOptions).not.toHaveBeenCalled();

        view.rerender(<CaseDetailPage {...props} canEdit canBindYandexDiskFolder />);
        panel = await openDocuments();
        const form = await openBinding(panel);
        chooseFolder(form, path);
        fireEvent.click(form.getByRole('button', { name: 'Привязать папку' }));
        expect(apiService.bindCaseYandexDiskFolder).toHaveBeenCalledTimes(1);
        const signal = vi.mocked(apiService.bindCaseYandexDiskFolder).mock.calls[0][2];
        view.rerender(<CaseDetailPage {...props} canEdit canBindYandexDiskFolder={false} />);
        expect(signal.aborted).toBe(true);
        expect(screen.queryByRole('form', { name: 'Привязка папки Яндекс.Диска' })).toBeNull();
        await act(async () => { finish({ version }); });
        expect(screen.queryByText('Папка привязана.')).toBeNull();
        expect(apiService.listCaseYandexDiskFolder).not.toHaveBeenCalled();
      });
    });
  });

  it('finds canonically equivalent document names without changing their stored names', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 71, documentKey: 'one', originalFileName: 'Ёлка.pdf' }),
      createCaseDocument({ id: 72, documentKey: 'two', originalFileName: 'Е\u0308лка.docx' }),
      createCaseDocument({ id: 73, documentKey: 'three', originalFileName: 'Другой.pdf' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByRole('button', { name: 'Открыть предпросмотр документа Ёлка.pdf' });
    fireEvent.change(screen.getByLabelText('Поиск документов дела'), { target: { value: 'Е\u0308ЛКА' } });
    expect(screen.getByRole('button', { name: 'Открыть предпросмотр документа Ёлка.pdf' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Открыть предпросмотр документа Е\u0308лка.docx' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Открыть предпросмотр документа Другой.pdf' })).toBeNull();
    expect(screen.getByText('Показано 2 из 3')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Поиск документов дела'), { target: { value: 'Ёлка' } });
    expect(screen.getByRole('button', { name: 'Открыть предпросмотр документа Ёлка.pdf' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Открыть предпросмотр документа Е\u0308лка.docx' })).toBeTruthy();
    expect(screen.getByText('Показано 2 из 3')).toBeTruthy();
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(1);
  });

  it('shows one version history when document keys differ only in letter case', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 11, documentKey: 'Claim', version: 1, originalFileName: 'Версия 1.pdf', isLatestVersion: false }),
      createCaseDocument({ id: 12, documentKey: 'claim', version: 2, originalFileName: 'Версия 2.pdf', isLatestVersion: false }),
      createCaseDocument({ id: 13, documentKey: 'CLAIM', version: 3, originalFileName: 'Версия 3.pdf', isLatestVersion: true }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const details = await openDocumentDetails('Версия 3.pdf');
    expect(within(details).getByText('История версий: v1, v2, v3 · последняя v3')).toBeTruthy();
  });

  it('does not combine a missing document key with a real key resembling its fallback', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 11, documentKey: '', version: 1, originalFileName: 'Без ключа.pdf' }),
      createCaseDocument({ id: 12, documentKey: 'document-11', version: 2, originalFileName: 'Другой.pdf' }),
      createCaseDocument({ id: 13, documentKey: 'DOCUMENT-11', version: 3, originalFileName: 'Другой v3.pdf' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const missing = await openDocumentDetails('Без ключа.pdf');
    expect(within(missing).queryByText(/История версий/)).toBeNull();
    const other = await openDocumentDetails('Другой v3.pdf');
    expect(within(other).getByText('История версий: v2, v3 · последняя v3')).toBeTruthy();
  });

  it('does not merge distinct document keys merely because of a multi-letter uppercase expansion', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 21, documentKey: 'Straße', version: 1, originalFileName: 'Первая v1.pdf', versionGroupId: 21 }),
      createCaseDocument({ id: 22, documentKey: 'straße', version: 2, originalFileName: 'Первая v2.pdf', versionGroupId: 21 }),
      createCaseDocument({ id: 23, documentKey: 'STRASSE', version: 4, originalFileName: 'Вторая v4.pdf', versionGroupId: 23 }),
      createCaseDocument({ id: 24, documentKey: 'strasse', version: 5, originalFileName: 'Вторая v5.pdf', versionGroupId: 23 }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    expect(within(await openDocumentDetails('Первая v2.pdf')).getByText('История версий: v1, v2 · последняя v2')).toBeTruthy();
    expect(within(await openDocumentDetails('Вторая v5.pdf')).getByText('История версий: v4, v5 · последняя v5')).toBeTruthy();
  });

  it('uses server version groups when Unicode case rules differ', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 31, documentKey: 'ß', version: 1, originalFileName: 'Первая v1.pdf', versionGroupId: 31 } as Partial<ClientCaseDocument>),
      createCaseDocument({ id: 32, documentKey: 'ß', version: 2, originalFileName: 'Первая v2.pdf', versionGroupId: 31 } as Partial<ClientCaseDocument>),
      createCaseDocument({ id: 33, documentKey: 'ẞ', version: 4, originalFileName: 'Вторая v4.pdf', versionGroupId: 33 } as Partial<ClientCaseDocument>),
      createCaseDocument({ id: 34, documentKey: 'ẞ', version: 5, originalFileName: 'Вторая v5.pdf', versionGroupId: 33 } as Partial<ClientCaseDocument>),
      createCaseDocument({ id: 41, documentKey: 'ς', version: 1, originalFileName: 'Третья v1.pdf', versionGroupId: 41 } as Partial<ClientCaseDocument>),
      createCaseDocument({ id: 42, documentKey: 'σ', version: 2, originalFileName: 'Третья v2.pdf', versionGroupId: 41 } as Partial<ClientCaseDocument>),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    expect(within(await openDocumentDetails('Первая v2.pdf')).getByText('История версий: v1, v2 · последняя v2')).toBeTruthy();
    expect(within(await openDocumentDetails('Вторая v5.pdf')).getByText('История версий: v4, v5 · последняя v5')).toBeTruthy();
    expect(within(await openDocumentDetails('Третья v2.pdf')).getByText('История версий: v1, v2 · последняя v2')).toBeTruthy();
  });

  it('does not merge non-ASCII keys when the server does not provide groups', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 51, documentKey: 'ß', version: 1, originalFileName: 'Первая.pdf' }),
      createCaseDocument({ id: 52, documentKey: 'ẞ', version: 2, originalFileName: 'Вторая.pdf' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    expect(within(await openDocumentDetails('Первая.pdf')).queryByText(/История версий/)).toBeNull();
    expect(within(await openDocumentDetails('Вторая.pdf')).queryByText(/История версий/)).toBeNull();
  });

  it('finds and opens a synthetic document beyond the first 50 in the current complete list', async () => {
    const documents = Array.from({ length: 60 }, (_, index) => createCaseDocument({
      id: index + 1,
      documentKey: `doc-${index + 1}`,
      originalFileName: index === 59 ? 'Искомый договор.pdf' : `Документ ${index + 1}.pdf`,
    }));
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue(documents);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByRole('table', { name: 'Документы дела' });
    fireEvent.change(screen.getByLabelText('Поиск документов дела'), { target: { value: 'искомый договор' } });
    expect(screen.getByText('Показано 1 из 60')).toBeTruthy();
    expect((await openDocumentDetails('Искомый договор.pdf')).textContent).toContain('Искомый договор.pdf');
  });

  it('PAY-23 table: sorts instants with stable ID ties and invalid dates last without changing data or fetching files', async () => {
    const documents = [
      createCaseDocument({ id: 90, documentKey: 'invalid', originalFileName: 'Некорректная.pdf', uploadedAt: 'not-a-date' }),
      createCaseDocument({ id: 20, documentKey: 'utc', originalFileName: 'UTC.pdf', uploadedAt: '2026-05-05T10:00:00Z' }),
      createCaseDocument({ id: 50, documentKey: 'newest', originalFileName: 'Новый.pdf', uploadedAt: '2026-05-06T10:00:00Z' }),
      createCaseDocument({ id: 40, documentKey: 'null', originalFileName: 'Без даты.pdf', uploadedAt: null as unknown as string }),
      createCaseDocument({ id: 10, documentKey: 'naive', originalFileName: 'Без суффикса.pdf', uploadedAt: '2026-05-05T10:00:00' }),
      createCaseDocument({ id: 60, documentKey: 'empty', originalFileName: 'Пустая дата.pdf', uploadedAt: '' }),
      createCaseDocument({ id: 30, documentKey: 'offset', originalFileName: 'Со смещением.pdf', uploadedAt: '2026-05-05T14:00:00+04:00' }),
    ];
    const originalIds = documents.map(item => item.id);
    documents.forEach(Object.freeze);
    Object.freeze(documents);
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue(documents);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const table = await screen.findByRole('table', { name: 'Документы дела' });
    const rows = () => within(table).getAllByRole('row', { name: /^Документ /u })
      .map(row => row.getAttribute('aria-label')?.replace(/^Документ /u, ''));
    const missing = ['Без даты.pdf', 'Пустая дата.pdf', 'Некорректная.pdf'];
    const sameInstant = ['Без суффикса.pdf', 'UTC.pdf', 'Со смещением.pdf'];
    expect(rows()).toEqual(['Новый.pdf', ...sameInstant, ...missing]);
    const sort = within(table).getByRole('button', { name: 'Сортировать документы по дате' });
    expect(sort.closest('th')?.getAttribute('aria-sort')).toBe('descending');
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    fireEvent.click(sort);
    expect(rows()).toEqual([...sameInstant, 'Новый.pdf', ...missing]);
    expect(sort.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(sort);
    expect(rows()).toEqual(['Новый.pdf', ...sameInstant, ...missing]);
    for (const name of missing) {
      expect(within(within(table).getByRole('row', { name: `Документ ${name}` })).getAllByRole('cell')[1].textContent).toBe('—');
    }
    expect(documents.map(item => item.id)).toEqual(originalIds);
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocumentToYandexDisk).not.toHaveBeenCalled();
  });

  it('PAY-23 table: combines filters while retaining the complete version history and court source details', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument({ id: 11, documentKey: 'history', version: 1, originalFileName: 'История v1.pdf', status: 'Черновик', isLatestVersion: false }),
      createCaseDocument({ id: 13, documentKey: 'history', version: 3, originalFileName: 'История v3.pdf', documentType: 'Иск', status: 'Подписан',
        uploadedByName: 'Автор для поиска', templateLabel: 'Полный шаблон', sourceType: 'sudrf',
        sourceUrl: 'https://example.sudrf.ru/document/13', sourceConfidence: 'official', sourceCheckedAt: '2026-05-03T10:00:00Z' }),
      createCaseDocument({ id: 22, documentKey: 'unrelated', originalFileName: 'Другой.pdf', documentType: 'Иск', status: 'Подписан' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByRole('table', { name: 'Документы дела' });
    const reads = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Поиск документов дела'), { target: { value: '  АВТОР ДЛЯ  ' } });
    fireEvent.change(screen.getByLabelText('Фильтр документов по типу'), { target: { value: 'Иск' } });
    fireEvent.change(screen.getByLabelText('Фильтр документов по статусу'), { target: { value: 'Подписан' } });
    fireEvent.click(screen.getByLabelText('Только актуальные версии'));
    expect(screen.getAllByRole('row', { name: /^Документ /u })).toHaveLength(1);
    expect(screen.getByText('Показано 1 из 3')).toBeTruthy();
    const details = await openDocumentDetails('История v3.pdf');
    expect(within(details).getByText('История версий: v1, v3 · последняя v3')).toBeTruthy();
    expect(within(details).getByText('Шаблон: Полный шаблон')).toBeTruthy();
    expect(within(details).getByText('ГАС «Правосудие»')).toBeTruthy();
    expect(within(details).getByRole('link', { name: 'Открыть источник' }).getAttribute('href')).toBe('https://example.sudrf.ru/document/13');
    fireEvent.click(screen.getByRole('button', { name: 'Сортировать документы по дате' }));
    expect(within(details).getByText('История версий: v1, v3 · последняя v3')).toBeTruthy();
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);
    expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
  });

  it('PAY-23 table: preserves metadata drafts across collapse and sorting and restores keyboard focus on Escape', async () => {
    const user = setupDocumentUser();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const toggle = await screen.findByRole('button', { name: 'Сведения и действия документа Заявление.docx' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Сведения и действия документа Заявление.docx' })).toBeNull();
    toggle.focus();
    await user.keyboard('{Enter}');
    const details = screen.getByRole('region', { name: 'Сведения и действия документа Заявление.docx' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBe(details);
    await user.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    const closedEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    expect(toggle.dispatchEvent(closedEscape)).toBe(true);
    expect(closedEscape.defaultPrevented).toBe(false);
    await user.keyboard('{Enter}');
    const type = within(details).getByLabelText('Тип документа Заявление.docx');
    fireEvent.change(type, { target: { value: 'Несохранённый тип' } });
    fireEvent.change(within(details).getByLabelText('Статус документа Заявление.docx'), { target: { value: 'Подписан' } });
    type.focus();
    await user.keyboard('{Escape}');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(screen.queryByRole('region', { name: 'Сведения и действия документа Заявление.docx' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сортировать документы по дате' }));
    toggle.focus();
    await user.keyboard(' ');
    const reopened = screen.getByRole('region', { name: 'Сведения и действия документа Заявление.docx' });
    expect((within(reopened).getByLabelText('Тип документа Заявление.docx') as HTMLInputElement).value).toBe('Несохранённый тип');
    expect((within(reopened).getByLabelText('Статус документа Заявление.docx') as HTMLSelectElement).value).toBe('Подписан');
    fireEvent.click(within(reopened).getByRole('button', { name: 'Сохранить документ Заявление.docx' }));
    await waitFor(() => expect(apiService.updateCaseDocument).toHaveBeenCalledExactlyOnceWith(15, 7, { documentType: 'Несохранённый тип', status: 'Подписан' }));
  });

  it.each([
    { clientId: 12, canSendMessenger: false, visible: false },
    { clientId: null, canSendMessenger: true, visible: false },
    { clientId: 12, canSendMessenger: true, visible: true },
  ])('PAY-23 table: preserves messenger access for client=$clientId permission=$canSendMessenger', async ({ clientId, canSendMessenger, visible }) => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ clientId }));
    vi.mocked(apiService.getMessengerDocumentDeliveryConfiguration).mockResolvedValue({ enabled: false, linkLifetimeHours: 24, providers: [] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canSendMessenger={canSendMessenger} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const details = await openDocumentDetails();
    const action = within(details).queryByRole('button', { name: 'Отправить документ Заявление.docx в мессенджер' });
    expect(Boolean(action)).toBe(visible);
    if (action) {
      fireEvent.click(action);
      const modal = await screen.findByRole('region', { name: 'Отправка документа в мессенджер' });
      expect(within(modal).getByText('Заявление.docx')).toBeTruthy();
      expect(within(modal).getByText(/Заявление · версия 1/u)).toBeTruthy();
      expect(await within(modal).findByText(/доставка документов выключена/i)).toBeTruthy();
      fireEvent.click(within(modal).getByRole('button', { name: 'Закрыть мастер отправки' }));
    }
  });

  it.each(['', ' claim ', 'claim/', 'а'.repeat(74), '𐐀'])(
    'PAY-23 table: an invalid stored key %j allows download but never offers a version upload', async (documentKey) => {
      vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
        createCaseDocument({ documentKey }),
        createCaseDocument({ id: 8, documentKey: 'claim', originalFileName: 'Другая группа.pdf' }),
      ]);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
      const details = await openDocumentDetails();
      expect(within(details).getByText(/Новая версия недоступна/)).toBeTruthy();
      expect(within(details).queryByLabelText(/Загрузить новую версию документа/)).toBeNull();
      expect(within(details).getByRole('button', { name: 'Скачать документ Заявление.docx' })).toHaveProperty('disabled', false);
      const other = await openDocumentDetails('Другая группа.pdf');
      expect(within(other).getByLabelText(/Загрузить новую версию документа/)).toHaveProperty('disabled', false);
      expect(apiService.uploadCaseDocumentVersion).not.toHaveBeenCalled();
    },
  );

  it('PAY-23 table: accepts a full-length Unicode template key without altering its identity', async () => {
    const documentKey = 'template-' + 'Я'.repeat(64);
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([createCaseDocument({ documentKey })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const details = await openDocumentDetails();
    const file = new File(['content'], 'version.pdf', { type: 'application/pdf' });
    fireEvent.change(within(details).getByLabelText(/Загрузить новую версию документа/), { target: { files: [file] } });
    await waitFor(() => expect(apiService.uploadCaseDocumentVersion).toHaveBeenCalledExactlyOnceWith(
      7, file, expect.objectContaining({ documentKey, clientCaseId: 15 }),
    ));
  });

  it('PAY-23 table: routes same-name document actions to the selected ID and version', async () => {
    const documents = [
      createCaseDocument({ id: 71, documentKey: 'first', originalFileName: 'Одинаковое.pdf', version: 1, uploadedByName: 'Первый автор' }),
      createCaseDocument({ id: 72, documentKey: 'second', originalFileName: 'Одинаковое.pdf', version: 4, uploadedByName: 'Второй автор' }),
    ];
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue(documents);
    const createUrl = vi.fn(() => 'blob:selected-document');
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
      const rows = await screen.findAllByRole('row', { name: 'Документ Одинаковое.pdf' });
      const selected = rows.find(row => within(row).queryByText('Второй автор'))!;
      fireEvent.click(within(selected).getByRole('button', { name: 'Сведения и действия документа Одинаковое.pdf' }));
      const details = screen.getByRole('region', { name: 'Сведения и действия документа Одинаковое.pdf' });
      expect(within(details).getByText('Версия 4')).toBeTruthy();
      fireEvent.click(within(details).getByRole('button', { name: 'Скачать документ Одинаковое.pdf' }));
      await waitFor(() => expect(apiService.downloadCaseDocument).toHaveBeenCalledExactlyOnceWith(15, 72, { signal: expect.any(AbortSignal) }));
      await waitFor(() => expect(revokeUrl).toHaveBeenCalledWith('blob:selected-document'), { timeout: 2000 });
      const file = new File(['synthetic replacement'], 'replacement.pdf', { type: 'application/pdf' });
      fireEvent.change(within(details).getByLabelText('Загрузить новую версию документа Одинаковое.pdf'), { target: { files: [file] } });
      await waitFor(() => expect(apiService.uploadCaseDocumentVersion).toHaveBeenCalledExactlyOnceWith(72, file, {
        clientCaseId: 15, documentKey: 'second', documentType: 'Заявление', status: 'Готово',
      }));
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('PAY-23 table: blocks only the deleting document actions and recovers the same draft after failure', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      createCaseDocument(), createCaseDocument({ id: 8, documentKey: 'other', originalFileName: 'Другой.pdf' }),
    ]);
    let rejectDelete!: (reason: Error) => void;
    vi.mocked(apiService.deleteCaseDocument).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectDelete = reject; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canSendMessenger canSendToYandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const details = await openDocumentDetails();
    fireEvent.change(within(details).getByLabelText('Тип документа Заявление.docx'), { target: { value: 'Черновик до удаления' } });
    fireEvent.click(within(details).getByRole('button', { name: 'Удалить документ Заявление.docx' }));
    await waitFor(() => expect(apiService.deleteCaseDocument).toHaveBeenCalledExactlyOnceWith(15, 7));
    for (const action of ['Предпросмотр документа Заявление.docx', 'Скачать документ Заявление.docx',
      'Отправить документ Заявление.docx на Яндекс.Диск', 'Отправить документ Заявление.docx в мессенджер',
      'Сохранить документ Заявление.docx', 'Удалить документ Заявление.docx']) {
      const button = within(details).getByRole('button', { name: action }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect((within(details).getByLabelText('Загрузить новую версию документа Заявление.docx') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Открыть предпросмотр документа Заявление.docx' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Открыть предпросмотр документа Другой.pdf' }) as HTMLButtonElement).disabled).toBe(false);
    expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    expect(apiService.updateCaseDocument).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocumentToYandexDisk).not.toHaveBeenCalled();
    expect(apiService.deleteCaseDocument).toHaveBeenCalledTimes(1);
    await act(async () => { rejectDelete(new Error('Синтетический отказ удаления')); });
    expect(await screen.findByText('Синтетический отказ удаления')).toBeTruthy();
    expect((within(details).getByRole('button', { name: 'Удалить документ Заявление.docx' }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(details).getByLabelText('Тип документа Заявление.docx') as HTMLInputElement).value).toBe('Черновик до удаления');
  });

  it('PAY-23 table: permits selecting the same version file again after an upload failure', async () => {
    const user = setupDocumentUser();
    vi.mocked(apiService.uploadCaseDocumentVersion).mockRejectedValueOnce(new Error('Синтетический отказ загрузки версии'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const details = await openDocumentDetails();
    const input = within(details).getByLabelText('Загрузить новую версию документа Заявление.docx') as HTMLInputElement;
    const file = new File(['synthetic retry content'], 'same-version.pdf', { type: 'application/pdf' });
    await user.upload(input, file);
    expect(await screen.findByText('Синтетический отказ загрузки версии')).toBeTruthy();
    expect(input.value).toBe('');
    expect(input.disabled).toBe(false);
    await user.upload(input, file);
    await waitFor(() => expect(apiService.uploadCaseDocumentVersion).toHaveBeenCalledTimes(2));
    for (const call of vi.mocked(apiService.uploadCaseDocumentVersion).mock.calls) {
      expect(call).toEqual([7, file, { clientCaseId: 15, documentKey: 'claim', documentType: 'Заявление', status: 'Готово' }]);
    }
    expect(await screen.findByText('Новая версия документа «Заявление.docx» загружена.')).toBeTruthy();
  });

  it('PAY-23 review: renders the upload panel and document list with distinct React keys', async () => {
    const consoleError = vi.spyOn(console, 'error');
    try {
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
      await screen.findByText('Заявление.docx');
      const duplicateKeys = consoleError.mock.calls.filter(([message]) => String(message).includes('same key'));
      expect(duplicateKeys).toHaveLength(0);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('PAY-23 review: searches template metadata without losing document version history', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([1, 2].map((version) => ({
      id: 90 + version, clientCaseId: 15, documentKey: 'template-history', version,
      originalFileName: `Синтетический документ v${version}.pdf`, documentType: 'Иск', status: 'Подготовлен',
      uploadedByName: 'Синтетический автор', templateLabel: version === 2 ? 'Шаблон для поиска' : undefined,
      contentType: 'application/pdf', sizeBytes: 1, uploadedAt: '2026-10-11T12:00:00Z', isLatestVersion: version === 2,
    })));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByText('Синтетический документ v2.pdf');
    const calls = vi.mocked(apiService.getCaseDocuments).mock.calls.length;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск документов дела' }), { target: { value: 'ШАБЛОН ДЛЯ' } });
    expect(screen.queryByText('Синтетический документ v1.pdf')).toBeNull();
    expect(screen.getByText('Синтетический документ v2.pdf')).toBeTruthy();
    await openDocumentDetails('Синтетический документ v2.pdf');
    expect(screen.getByText('История версий: v1, v2 · последняя v2')).toBeTruthy();
    expect(screen.getByText('Показано 1 из 2')).toBeTruthy();
    expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(calls);
  });

  it('PAY-23 review: searches legacy documents with missing text fields without crashing', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([{
      id: 99, clientCaseId: 15, documentKey: 'legacy-doc', version: 1,
      originalFileName: 'legacy.pdf', documentType: null, status: 'Draft', uploadedByName: null,
      contentType: 'application/pdf', sizeBytes: 1, uploadedAt: '2026-10-11T12:00:00Z', isLatestVersion: true,
    } as unknown as ClientCaseDocument]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await screen.findByText('legacy.pdf');
    const search = screen.getByRole('searchbox', { name: 'Поиск документов дела' });
    fireEvent.change(search, { target: { value: 'отсутствует' } });
    expect(screen.getByText('По текущим фильтрам документов нет.')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'LEGACY' } });
    expect(screen.getByText('legacy.pdf')).toBeTruthy();
  });

  it('PAY-23: searches the loaded case documents and shows an honest empty state', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    expect(screen.getByText(/Показано \d+ из \d+/u)).toBeTruthy();

    const search = screen.getByRole('searchbox', { name: 'Поиск документов дела' });
    fireEvent.change(search, { target: { value: 'ЗАЯВЛ' } });
    expect(screen.getByText('Заявление.docx')).toBeTruthy();
    expect(screen.getByText(/Показано \d+ из \d+/u)).toBeTruthy();

    fireEvent.change(search, { target: { value: 'несуществующий файл' } });
    expect(screen.queryByText('Заявление.docx')).toBeNull();
    expect(screen.getByText('По текущим фильтрам документов нет.')).toBeTruthy();

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByText('Заявление.docx')).toBeTruthy();
  });

  it('PAY-21: quick access opens case sections and links to the registry and postal tracking', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    const menu = screen.getByRole('navigation', { name: 'Быстрый доступ к разделам дела' });
    const registryLink = within(menu).getByRole('link', { name: /ЕФРСБ/u });
    fireEvent.click(within(menu).getByRole('button', { name: 'Быстрый доступ: Почта РФ' }));
    const postalLink = within(await screen.findByLabelText('Журнал Почта РФ')).getByRole('link', { name: /Отследить отправление/u });
    expect(registryLink.getAttribute('href')).toBe('https://bankrot.fedresurs.ru/');
    expect(postalLink.getAttribute('href')).toBe('https://www.pochta.ru/tracking');
    for (const link of [registryLink, postalLink]) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }

    fireEvent.click(within(menu).getByRole('button', { name: 'Быстрый доступ: Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    expect(within(menu).getByRole('button', { name: 'Быстрый доступ: Документы' }).getAttribute('aria-current')).toBe('page');
    expect(within(menu).getByRole('button', { name: 'Быстрый доступ: История' }).getAttribute('aria-current')).toBeNull();
  });

  it.each(['ФССП', 'Почта РФ'])('PAY-26/27: %s uses the available card width for the sidebar, links and jump button together', async label => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const menu = await screen.findByRole('navigation', { name: 'Быстрый доступ к разделам дела' });
    const side = menu.closest('aside')!;
    const layout = side.parentElement!;
    const links = within(menu).getByRole('button', { name: `Быстрый доступ: ${label}` });
    const registry = within(menu).getByRole('link', { name: /ЕФРСБ/u });
    const jump = screen.getByRole('button', { name: 'Быстрый доступ' });
    const tabs = within(screen.getByRole('navigation', { name: 'Разделы дела' }));
    const query = '[@container_case-journal_(min-width:930px)]:';

    fireEvent.click(links);
    expect(await screen.findByLabelText(`Журнал ${label}`)).toBeTruthy();
    expect(links.getAttribute('aria-current')).toBe('page');
    expect(layout.parentElement?.className).toContain('[container-type:inline-size] [container-name:case-journal]');
    expect(layout.className).toContain(`${query}grid-cols-[minmax(0,1fr)_clamp(256px,27%,280px)]`);
    expect(layout.className).not.toContain('xl:grid-cols-');
    expect(jump.className).toContain(`${query}hidden`);
    expect(jump.className).not.toContain('xl:hidden');
    for (const link of [links, registry]) {
      expect(link.parentElement?.className).toContain('min-[480px]:grid-cols-2');
      expect(link.parentElement?.className).toContain(`${query}grid-cols-1`);
    }
    fireEvent.click(jump);
    expect(document.activeElement).toBe(side);

    fireEvent.click(tabs.getByRole('button', { name: 'Обзор' }));
    expect(layout.parentElement?.className).not.toContain('container-name:case-journal');
    expect(layout.className).toContain('xl:grid-cols-[minmax(0,1fr)_256px]');
    expect(links.parentElement?.className).toContain('xl:grid-cols-1');
    expect(jump.className).toContain('xl:hidden');
    expect(jump.className).not.toContain(query);
  });

  it('PAY-26/27: journals load on demand and finance revocation hides proceedings even on restore', async () => {
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(apiService.getCaseJournal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Быстрый доступ: ФССП' }));
    expect(await screen.findByLabelText('Журнал ФССП')).toBeTruthy();
    await waitFor(() => expect(apiService.getCaseJournal).toHaveBeenCalledWith(
      15, 'enforcement', expect.objectContaining({ page: 1 }), expect.any(AbortSignal),
    ));
    const reads = vi.mocked(apiService.getCaseJournal).mock.calls.length;
    view.rerender(<CaseDetailPage caseId={15} canViewFinance={false} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.queryByLabelText('Журнал ФССП')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: ФССП' })).toBeNull();
    expect(apiService.getCaseJournal).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByRole('button', { name: 'Быстрый доступ: Почта РФ' }));
    expect(await screen.findByLabelText('Журнал Почта РФ')).toBeTruthy();
    await waitFor(() => expect(apiService.getCaseJournal).toHaveBeenLastCalledWith(
      15, 'postal', expect.objectContaining({ page: 1 }), expect.any(AbortSignal),
    ));
  });

  it('CRT-08 keeps a pending enforcement creation only within the same finance access scope', async () => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true, canViewFinance: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Быстрый доступ: ФССП' }));
    const add = await screen.findByRole('button', { name: 'Добавить производство' });
    await waitFor(() => expect(add).toHaveProperty('disabled', false));
    fireEvent.click(add);
    for (const [name, value] of [
      ['Номер исполнительного производства', '123/26/54001-ИП'], ['Подразделение ФССП', 'Учебное подразделение'],
      ['Должник', 'Учебный должник'], ['Сумма взыскания, ₽', '123'], ['Остаток долга, ₽', '123'], ['Действие', 'Возбуждено'],
    ]) fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
    vi.mocked(apiService.saveCaseJournal).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить запись' }));
    await screen.findByText(/Сохранение не подтверждено/);
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    await screen.findByRole('button', { name: 'Повторить сохранение' });
    expect(screen.getByText(/Сохранение по производству/).textContent).toContain('123/26/54001-ИП');
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} canViewFinance={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(document.body.textContent).not.toContain('123/26/54001-ИП');
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={3} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Быстрый доступ: ФССП' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Добавить производство' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    expect(apiService.saveCaseJournal).toHaveBeenCalledTimes(1);
  });

  it('PAY-27: an interrupted creation survives a reconnect only within the same access scope', async () => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Быстрый доступ: Почта РФ' }));
    const add = await screen.findByRole('button', { name: 'Добавить отправление' });
    await waitFor(() => expect(add).toHaveProperty('disabled', false));
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText('Отправитель'), { target: { value: 'Отдел контроля' } });
    fireEvent.change(screen.getByLabelText('Тема или содержание'), { target: { value: 'Письмо без трека' } });
    vi.mocked(apiService.saveCaseJournal).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить отправление' }));
    expect(await screen.findByText(/Сохранение не подтверждено/)).toBeTruthy();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByRole('button', { name: 'Повторить сохранение' })).toBeTruthy();
    expect(apiService.saveCaseJournal).toHaveBeenCalledTimes(1);
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} canEdit={false} />);
    expect(await screen.findByLabelText('Журнал Почта РФ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={3} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Добавить отправление' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('button', { name: 'Повторить сохранение' })).toBeNull();
    expect(apiService.saveCaseJournal).toHaveBeenCalledTimes(1);
  });

  it('PAY-21: every available quick link selects the matching case section', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    const menu = screen.getByRole('navigation', { name: 'Быстрый доступ к разделам дела' });
    const sections = ['Участники', 'Задачи', 'Суд', 'События', 'ФССП', 'Почта РФ', 'Финансы', 'Заказ-наряд', 'Документы', 'Переписка', 'История'];
    for (const section of sections) {
      const link = within(menu).getByRole('button', { name: `Быстрый доступ: ${section}` });
      fireEvent.click(link);
      expect(link.getAttribute('aria-current')).toBe('page');
      const tabs = screen.getByRole('navigation', { name: 'Разделы дела' });
      expect(within(tabs).getByRole('button', { name: section, current: 'page' })).toBeTruthy();
      expect(within(menu).getAllByRole('button', { current: 'page' })).toHaveLength(1);
    }
  });

  it('does not show documents from the previous case while the new case documents load', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: true }));
    window.sessionStorage.setItem(detailViewStateKey(16), JSON.stringify({ activeTab: 'court', courtOverview: true }));
    let finishNew!: (documents: ClientCaseDocument[]) => void;
    const pending = new Promise<ClientCaseDocument[]>(resolve => { finishNew = resolve; });
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    vi.mocked(apiService.getCaseDocuments).mockImplementation(id => id === 15
      ? Promise.resolve([createCaseDocument({ id: 501, clientCaseId: 15, originalFileName: 'Документ первого дела.pdf' })])
      : pending);
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Дело 15');
    await screen.findByText('Документ первого дела.pdf');

    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
    await screen.findByText('Дело 16');
    expect(screen.queryByText('Документ первого дела.pdf')).toBeNull();
    await act(async () => finishNew([createCaseDocument({ id: 502, clientCaseId: 16, originalFileName: 'Документ второго дела.pdf' })]));
    expect(await screen.findByText('Документ второго дела.pdf')).toBeTruthy();
  });

  it('shows imported court data that moved to the archive as inactive', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 41,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Заседание из судебного источника',
        scheduledAt: '2026-06-12T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'archived',
        movementStatusLabel: 'В архиве',
        sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([
      {
        id: 31,
        clientCaseId: 15,
        deadlineType: 'cassation',
        deadlineTypeLabel: 'Кассация',
        title: 'Архивный срок',
        dueAt: '2026-07-01',
        allDay: true,
        status: 'archived',
        statusLabel: 'В архиве',
        warningDaysBefore: 7,
        sourceType: 'sudrf',
        notes: '',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
        isWarning: false,
      },
    ]);
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      {
        id: 7,
        clientCaseId: 15,
        documentKey: 'sudrf-act',
        version: 1,
        documentType: 'Судебный акт',
        status: 'archived',
        originalFileName: 'Архивное определение.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        uploadedByName: 'Судебный источник',
        uploadedAt: '2026-05-02T10:00:00Z',
        sourceType: 'sudrf',
        isLatestVersion: true,
      },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Заседание из судебного источника')).toBeTruthy();
    expect(screen.getByText('Закрыто и в архиве: 1')).toBeTruthy();
    expect(screen.queryByText('Архивный срок')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Архивное определение.pdf')).toBeTruthy();
    await openDocumentDetails('Архивное определение.pdf');
    expect(screen.getByText(/Судебный акт · v1 · В архиве/u)).toBeTruthy();
  });

  it('hides case tasks and does not load task data when task access is closed', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks={false} canCreateTasks={false} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Задачи' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Создать задачу/u })).toBeNull();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Задача' })).toBeNull();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('does not expose task counts in the court overview without task access', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: true }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.queryByText('Активные задачи')).toBeNull();
    expect(screen.queryByText('Просрочено')).toBeNull();
  });

  it('does not say there are no overdue tasks when task visibility is partial', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ taskSummaryVisibility: 'partial', overdueTaskCount: 0 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    expect(await screen.findByLabelText('Контроль сроков: Не все задачи доступны')).toBeTruthy();
  });

  it('keeps case tasks read-only when task creation is closed', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks canCreateTasks={false} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Создать задачу/u })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Проверить движение по делу')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Создать$/u })).toBeNull();
  });

  it('shows case activity and document upload timestamps in the profile time zone', async () => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      lastViewedByResponsibleAt: '2026-05-12T10:15:00Z',
      lastViewedByResponsibleUserName: 'Кожеваткин Андрей',
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => {
      expect(screen.getAllByText((_text, element) => {
        const value = element?.textContent ?? '';
        return value.includes('14:15') && value.includes('Кожеваткин');
      }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Заявление.docx')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText((_text, element) => {
        const value = element?.textContent ?? '';
        return value.includes('Администратор') && value.includes('02.05.2026') && value.includes('14:00');
      }).length).toBeGreaterThan(0);
    });
  });

  it('shows and saves case hearing times with the profile time zone', async () => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      nextHearingAt: '2026-06-05T12:00:00',
    }));
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 41,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Судебное заседание',
        scheduledAt: '2026-06-05T12:00:00',
        allDay: false,
        previousScheduledAt: '2026-06-02T12:00:00Z',
        previousAllDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        movementStatus: 'scheduled',
        movementStatusLabel: 'Назначено',
        sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => {
      expect(screen.getAllByText((_text, element) => {
        const value = element?.textContent ?? '';
        return value.includes('Заседание') && value.includes('05.06.2026') && value.includes('16:00');
      }).length).toBeGreaterThan(0);
    });

    expect(await screen.findByText('Фактически получено по решению суда')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Судебное заседание')).toBeTruthy();
    expect(await screen.findByText(/Перенесено: 02.06.2026, 16:00 → 05.06.2026, 16:00/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText((_text, element) => {
        const value = element?.textContent ?? '';
        return value.includes('05.06.2026') && value.includes('16:00') && value.includes('Первая инстанция');
      }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    const hearingInput = await screen.findByLabelText('Заседание') as HTMLInputElement;
    expect(hearingInput.value).toBe('2026-06-05T16:00');

    fireEvent.change(hearingInput, { target: { value: '2026-06-05T17:30' } });
    fireEvent.click(screen.getByRole('combobox', { name: /Наша роль в деле/u }));
    fireEvent.click(screen.getByRole('option', { name: 'Третье лицо' }));
    fireEvent.change(screen.getByLabelText('ИНН истца'), { target: { value: '1234567890' } });
    fireEvent.change(screen.getByLabelText('ОГРН/ОГРНИП ответчика'), { target: { value: '1234567890123' } });
    fireEvent.change(screen.getByLabelText('Сумма иска'), { target: { value: '100000,50' } });
    fireEvent.change(screen.getByLabelText('Присуждено судом'), { target: { value: '75000' } });
    fireEvent.change(screen.getByLabelText('Госпошлина по делу'), { target: { value: '3500,25' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);

    await waitFor(() => {
      expect(apiService.updateCaseV2).toHaveBeenCalledWith(
        15,
        expect.objectContaining({
          nextHearingAt: '2026-06-05T13:30:00.000Z',
          ourCourtRole: 'third-party',
          claimantInn: '1234567890',
          defendantOgrn: '1234567890123',
          courtClaimAmount: 100000.5,
          courtAwardedAmount: 75000,
          courtStateFeeAmount: 3500.25,
        }), expect.objectContaining({ id: 15 })
      );
    });
  });

  it('records a hearing result from the court tab without editing the case', async () => {
    const hearing = {
      id: 41,
      clientCaseId: 15,
      eventType: 'hearing',
      eventTypeLabel: 'Заседание',
      title: 'Заседание с результатом',
      scheduledAt: '2026-06-12T09:30:00Z',
      allDay: false,
      courtInstance: 'first',
      courtInstanceLabel: 'Первая инстанция',
      movementStatus: 'scheduled',
      movementStatusLabel: 'Назначено',
      sourceType: 'sudrf',
      createdAt: '2026-05-21T00:00:00Z',
      isOverdue: false,
      canRecordHearingOutcome: true,
    } as const;
    const savedHearing = {
      ...hearing,
      hearingOutcome: 'postponed',
      hearingOutcomeNote: 'Назначат новую дату',
      hearingOutcomeRecordedByUserName: 'Юрист',
    } as const;
    let currentHearing: typeof hearing | typeof savedHearing = hearing;
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(async () => [currentHearing]);
    vi.mocked(apiService.recordCaseHearingOutcome).mockImplementation(async () => {
      currentHearing = savedHearing;
      return savedHearing;
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    await screen.findByText('Заседание с результатом');
    fireEvent.click(screen.getByRole('button', { name: 'Зафиксировать результат' }));
    fireEvent.change(screen.getByLabelText('Результат заседания'), { target: { value: 'postponed' } });
    fireEvent.change(screen.getByLabelText('Пояснение'), { target: { value: 'Назначат новую дату' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить итог' }));

    await waitFor(() => expect(apiService.recordCaseHearingOutcome).toHaveBeenCalledWith(
      15, 41, { outcome: 'postponed', note: 'Назначат новую дату' },
    ));
    expect(await screen.findByText('Итог юриста: отложено')).toBeTruthy();
  });

  it('opens full case editing from the detail header and saves changes', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Редактирование дела' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Карточка дела' })).toBeTruthy();

    const titleInput = await screen.findByLabelText('Название дела');
    fireEvent.change(titleInput, { target: { value: 'ЗЕМЦОВ - обновленная карточка' } });
    fireEvent.change(screen.getByLabelText('Дата вступления решения в силу'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Дата получения исполнительного листа'), { target: { value: '2026-10-03' } });
    fireEvent.change(screen.getByLabelText('Дата подачи исполнительного листа'), { target: { value: '2026-10-04' } });
    fireEvent.change(screen.getByLabelText('Куда подан исполнительный лист'), { target: { value: 'bank' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);

    await waitFor(() => {
      expect(apiService.updateCaseV2).toHaveBeenCalledWith(
        15,
        expect.objectContaining({
          title: 'ЗЕМЦОВ - обновленная карточка',
          courtDecisionEffectiveAt: '2026-10-01',
          executiveWritReceivedAt: '2026-10-03',
          executiveWritSubmittedAt: '2026-10-04',
          executiveWritSubmittedTo: 'bank',
          clearExecutiveWritSubmission: false,
          clientId: 12,
          legalEntityId: null,
          status: 'Open',
        }), expect.objectContaining({ id: 15 })
      );
    });
    expect(await screen.findByText('Карточка дела обновлена.')).toBeTruthy();
  });

  it('uploads the executive writ scan from the full case editor', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([{
      id: 27, clientCaseId: 15, documentKey: 'writ', version: 1,
      documentType: 'Исполнительный лист', status: 'Получен', originalFileName: 'Лист.pdf',
      contentType: 'application/pdf', sizeBytes: 1024, uploadedByName: 'Юрист',
      uploadedAt: '2026-09-27T10:00:00Z', isLatestVersion: true,
    }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(await screen.findByRole('button', { name: 'Скачать скан Лист.pdf' })).toBeTruthy();

    const file = new File(['writ'], 'Лист.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Загрузить скан исполнительного листа'), { target: { files: [file] } });

    await waitFor(() => expect(apiService.uploadCaseDocument).toHaveBeenCalledWith(15, file, {
      documentType: 'Исполнительный лист',
      status: 'Получен',
    }));
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalled());
  });

  it('allows clearing both writ workflow dates in the full case editor', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      courtDecisionEffectiveAt: '2026-10-01',
      executiveWritReceivedAt: '2026-10-03',
      executiveWritSubmittedAt: '2026-10-04',
      executiveWritSubmittedTo: 'bank',
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Дата вступления решения в силу'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Дата получения исполнительного листа'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Дата подачи исполнительного листа'), { target: { value: '' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);

    await waitFor(() => {
      expect(apiService.updateCaseV2).toHaveBeenCalledWith(
        15,
        expect.objectContaining({
          courtDecisionEffectiveAt: null,
          executiveWritReceivedAt: null,
          executiveWritSubmittedAt: null,
          clearExecutiveWritSubmission: true,
        }), expect.objectContaining({ id: 15 })
      );
    });
  });

  it.each(['bank', 'fssp'] as const)('case draft boundary: full editor preserves an untouched historical writ destination without a date (%s)', async destination => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ executiveWritSubmittedAt: null, executiveWritSubmittedTo: destination }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Название дела'), { target: { value: 'Другое название' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalled());
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[0][1]).toMatchObject({ title: 'Другое название', executiveWritSubmittedAt: null, executiveWritSubmittedTo: destination, clearExecutiveWritSubmission: false });
  });

  it('prevents submitting the writ before its receipt in the full editor', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ executiveWritReceivedAt: '2026-10-03' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Дата подачи исполнительного листа'), { target: { value: '2026-10-02' } });
    fireEvent.change(screen.getByLabelText('Куда подан исполнительный лист'), { target: { value: 'fssp' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);
    expect(await screen.findByText('Дата подачи исполнительного листа должна быть не раньше даты получения.')).toBeTruthy();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('offers stage tasks and procedural deadlines after full case stage change', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      stage: 'Первая инстанция',
      appealDeadlineAt: null,
      motionDeadlineAt: null,
      objectionDeadlineAt: null,
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));

    const stageInput = await screen.findByLabelText('Стадия') as HTMLInputElement;
    fireEvent.change(stageInput, { target: { value: 'Апелляция' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u }).at(-1) as HTMLElement);

    expect(await screen.findByText('Этап дела изменён')).toBeTruthy();
    expect(screen.getByText('Первая инстанция → Апелляция')).toBeTruthy();
    expect(screen.getByText('Проверить срок и материалы для апелляции')).toBeTruthy();
    expect(screen.getByText('Добавить срок апелляции')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Создать задачу: Проверить срок и материалы для апелляции/u }));

    await waitFor(() => {
      expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: 15,
        title: 'Проверить срок и материалы для апелляции',
        priority: 'urgent',
        tags: expect.arrayContaining(['апелляция']),
        description: expect.stringContaining('Этап: Апелляция'),
      }));
    });

    fireEvent.click(screen.getByRole('button', { name: /Подготовить срок: Добавить срок апелляции/u }));

    expect(await screen.findByText('Процессуальные сроки 2.0')).toBeTruthy();
    expect((screen.getByPlaceholderText('Например, подать жалобу') as HTMLInputElement).value).toBe('Добавить срок апелляции');
    expect(screen.getByDisplayValue('Проверьте дату решения суда и зафиксируйте срок подачи апелляционной жалобы.')).toBeTruthy();
  });

  it('offers stage actions after quick stage save in the header', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      stage: 'Апелляция',
      cassationDeadlineAt: null,
    })).mockResolvedValueOnce(createCase({ stage: 'Апелляция', cassationDeadlineAt: null }));
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ stage: 'Кассация', cassationDeadlineAt: null }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: 'Кассация' } });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith(expect.objectContaining({
        ids: [15],
        stage: 'Кассация',
      }));
    });
    expect(await screen.findByText('Этап дела изменён')).toBeTruthy();
    expect(screen.getByText('Апелляция → Кассация')).toBeTruthy();
    expect(screen.getByText('Проверить срок и материалы для кассации')).toBeTruthy();
    expect(screen.getByText('Добавить срок кассации')).toBeTruthy();
  });

  it('shows inactivity and court sync indicators in the summary panel', async () => {
    const latestActivityAt = new Date();
    const nextControlAt = new Date(latestActivityAt.getTime() + 14 * 24 * 60 * 60 * 1000);
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      lastTaskAt: latestActivityAt.toISOString(),
      lastMeaningfulActivityAt: latestActivityAt.toISOString(),
      nextInactivityControlAt: nextControlAt.toISOString(),
      eventHistory: '18.05.2026 10:30: Ручная проверка судебного источника зафиксирована.',
    }));
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: latestActivityAt.toISOString(),
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      lastViewedByResponsibleAt: latestActivityAt.toISOString(),
      lastViewedByResponsibleUserId: 7,
      lastViewedByResponsibleUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: null,
      activityConfirmedByUserId: null,
      activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true,
      lastMeaningfulActivityAt: latestActivityAt.toISOString(),
      nextInactivityControlAt: nextControlAt.toISOString(),
      inactivityControlExclusionReason: '',
      eventHistory: '',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const activitySummary = await screen.findByLabelText(/Автоконтроль: Проверка .+ Последнее действие:/u);
    expect(activitySummary.className).toContain('border-l-cyan-500');
    const manualSummary = await screen.findByLabelText('Судебная проверка: Отмечено 18.05.2026');
    expect(manualSummary.className).toContain('border-l-cyan-500');
  });

  it('shows why inactivity control is not needed instead of applying a local day threshold', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      lastMeaningfulActivityAt: '2026-01-01T10:00:00Z',
      nextInactivityControlAt: null,
      inactivityControlExclusionReason: 'Есть активная задача',
    }));
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: '2026-01-01T10:00:00Z',
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      lastViewedByResponsibleAt: '2026-01-01T10:00:00Z',
      lastViewedByResponsibleUserId: 7,
      lastViewedByResponsibleUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: null,
      activityConfirmedByUserId: null,
      activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true,
      lastMeaningfulActivityAt: '2026-01-01T10:00:00Z',
      nextInactivityControlAt: null,
      inactivityControlExclusionReason: 'Есть активная задача',
      eventHistory: '',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const activitySummary = await screen.findByLabelText(/Автоконтроль: Есть активная задача/u);
    expect(activitySummary.className).toContain('border-l-emerald-500');
    expect(screen.getByText('Отдельная контрольная задача пока не требуется')).toBeTruthy();
  });

  it('does not describe restricted control information as paused control', async () => {
    const reason = 'Сведения автоконтроля недоступны из-за ограничений доступа';
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ inactivityControlExclusionReason: reason }));
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: null, lastViewedByUserId: null, lastViewedByUserName: null,
      activityConfirmedAt: null, activityConfirmedByUserId: null, activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true, lastMeaningfulActivityAt: null, nextInactivityControlAt: null,
      inactivityControlExclusionReason: reason, eventHistory: '',
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    expect(await screen.findByLabelText(/Автоконтроль: Сведения недоступны/u)).toBeTruthy();
    expect(screen.queryByText('Контроль приостановлен')).toBeNull();
  });

  it('highlights an inactivity control whose server deadline has arrived', async () => {
    const latestActivityAt = '2026-01-01T10:00:00Z';
    const nextControlAt = '2026-01-15T10:00:00Z';
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      lastMeaningfulActivityAt: latestActivityAt,
      nextInactivityControlAt: nextControlAt,
      inactivityControlExclusionReason: '',
    }));
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: latestActivityAt,
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      lastViewedByResponsibleAt: latestActivityAt,
      lastViewedByResponsibleUserId: 7,
      lastViewedByResponsibleUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: null,
      activityConfirmedByUserId: null,
      activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true,
      lastMeaningfulActivityAt: latestActivityAt,
      nextInactivityControlAt: nextControlAt,
      inactivityControlExclusionReason: '',
      eventHistory: '',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const activitySummary = await screen.findByLabelText(/Автоконтроль: Пора проверить\. Срок контроля:/u);
    expect(activitySummary.className).toContain('border-l-amber-500');
  });

  it('shows the latest confirmed source check instead of a newer manual mark', async () => {
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([
      {
        id: 2,
        clientCaseId: 15,
        status: 'manual-check-recorded',
        message: 'Ручная проверка судебного источника зафиксирована.',
        occurredAt: '2026-05-19T10:30:00Z',
      },
      {
        id: 1,
        clientCaseId: 15,
        status: 'external-sync-completed',
        message: 'Судебный источник проверен, новых изменений не найдено.',
        occurredAt: '2026-05-18T10:30:00Z',
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const sourceSummary = await screen.findByLabelText('Судебная проверка: Проверен 18.05.2026');
    expect(sourceSummary.className).toContain('border-l-emerald-500');
  });

  it('flags conflicts in the latest completed check instead of showing an all-clear', async () => {
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([{
      id: 64, clientCaseId: 15, status: 'external-sync-completed', occurredAt: '2026-12-22T01:28:00Z',
      message: 'Судебный источник обновлен: требует проверки конфликтов: 3. Инициатор: Система.',
    }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const summary = await screen.findByLabelText('Судебная проверка: Расхождения от 22.12.2026');
    expect(summary.className).toContain('border-l-amber-500');
  });

  it('shows a later court sync error even when case history contains a successful phrase', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      eventHistory: '18.05.2026 10:30: Ручная проверка судебного источника зафиксирована.',
    }));
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([
      {
        id: 1,
        clientCaseId: 15,
        status: 'external-sync-completed',
        message: 'Судебный источник проверен, новых изменений не найдено.',
        occurredAt: '2026-05-18T10:30:00Z',
      },
      {
        id: 2,
        clientCaseId: 15,
        status: 'external-sync-error',
        message: 'Проверка судебного источника не выполнена.',
        occurredAt: '2026-05-20T10:30:00Z',
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const errorSummary = await screen.findByLabelText('Судебная проверка: Ошибка 20.05.2026');
    expect(errorSummary.className).toContain('border-l-rose-500');
    expect(screen.queryByLabelText(/Судебная проверка: Проверен/u)).toBeNull();
  });

  it('CRT-03 reports an unavailable court sync status when its journal cannot be loaded', async () => {
    vi.mocked(apiService.getCaseCourtSyncLogs)
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValue([]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const unavailableSummary = await screen.findByLabelText('Судебная проверка: Статус недоступен');
    expect(unavailableSummary.className).toContain('border-l-amber-500');

    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Не удалось получить состояние судебной проверки.')).toBeTruthy();
    expect(screen.queryByText('network unavailable')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => {
      expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Проверок судебного источника по делу пока не было.')).toBeTruthy();
    });
  });

  it('keeps the current case journal request when the court tab confirms a second binding', async () => {
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([{
      id: 81, clientCaseId: 15, instance: 'first', instanceLabel: 'Первая инстанция',
      courtUrl: 'https://kad.arbitr.ru/Card/11111111-1111-1111-1111-111111111111',
      createdAt: '2026-11-18T00:00:00Z', complaints: [],
    }]);
    let finish!: () => void;
    vi.mocked(apiService.getCaseCourtSyncLogs).mockImplementationOnce(() =>
      new Promise(resolve => { finish = () => resolve([]); }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await waitFor(() => expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getCaseCourtSyncLogs).mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Суд' })); });
    expect(apiService.getCaseCourtInstances).toHaveBeenCalledWith(15, expect.anything());
    expect(signal?.aborted).toBe(false);
    expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(await screen.findByText('Проверок судебного источника по делу пока не было.')).toBeTruthy();
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('shows the court binding saved in an instance when the case-level fields are empty', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      courtName: null, courtCaseNumber: null, courtUrl: null, judicialUid: null,
      hasStoredCourtInstanceBinding: true,
    }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      {
        id: 81,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtUrl: 'https://kad.arbitr.ru/Card/11111111-1111-1111-1111-111111111111',
        createdAt: '2026-11-18T00:00:00Z',
        complaints: [],
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByLabelText('Судебная проверка: Реквизиты в инстанции')).toBeTruthy();
    expect(screen.queryByLabelText('Судебная проверка: Нет привязки')).toBeNull();
    await waitFor(() => expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledWith(15, expect.anything()));
    expect(apiService.getCaseCourtInstances).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Судебные реквизиты сохранены в инстанции.')).toBeTruthy();
    await waitFor(() => expect(apiService.getCaseCourtInstances).toHaveBeenCalledWith(15, expect.anything()));
  });

  it('does not require a court binding for a pretrial case', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      stage: 'Досудебная работа',
      caseType: 'Претензионная работа',
      courtName: null,
      courtCaseNumber: null,
      courtUrl: null,
      judicialUid: null,
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    const notRequiredSummary = await screen.findByLabelText('Судебная проверка: Не требуется');
    expect(notRequiredSummary.className).toContain('border-l-slate-300');
    expect(apiService.getCaseCourtSyncLogs).not.toHaveBeenCalled();
  });

  describe('PAY-28: case finance reads', () => {
    const read = vi.mocked(apiService.getCaseFinance);
    const exportCsv = vi.mocked(apiService.exportCaseFinanceCsv);
    const panel = () => within(screen.getByRole('region', { name: 'Финансы дела' }));
    const retry = 'Повторить загрузку финансов';
    const totals = { feeAmount: 0, incomeTotal: 0, incomePaid: 0, incomeOutstanding: 0, incomeCount: 0,
      expenseTotal: 0, expensePaid: 0, expenseOutstanding: 0, expenseCount: 0, paidMargin: 0, plannedMargin: 0, outstandingBalance: 0 };
    const expectUnconfirmed = () => {
      expect(panel().queryByText(/Гонорар|Расходы|Оплачено|Долг|Маржа|План оплат|Календарь оплат/u)).toBeNull();
      expect(panel().queryByText(/не найдены|пока нет|₽|шт\.|\d+ платежей/u)).toBeNull();
      expect(panel().queryAllByRole('link')).toHaveLength(0);
    };
    beforeEach(() => {
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'finance' }));
    });

    const openRegistry = async () => {
      fireEvent.click(panel().getByRole('button', { name: 'Реестр и сверка' }));
      // React.lazy starts a separate module request on the first click.
      await act(async () => { await vi.dynamicImportSettled(); });
    };

    it('loads the registry only when requested, refreshes the summary on return and discards both views on denial', async () => {
      const registry = vi.mocked(apiService.getCaseFinanceRegistry).mockReset();
      registry.mockResolvedValueOnce({
        caseId: 15, page: 1, pageSize: 20, total: 0, items: [], companies: [], totals: [], limited: false,
      }).mockRejectedValueOnce(new ApiHttpFailure(403, 'private reason'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments onCreatePayment={vi.fn()} />);
      await screen.findByText('Счет №8');
      expect(registry).not.toHaveBeenCalled();
      await openRegistry();
      await screen.findByRole('region', { name: 'Записи реестра' });
      expect(registry).toHaveBeenCalledTimes(1);
      expect(registry.mock.calls[0][0]).toBe(15);
      expect(panel().queryByRole('button', { name: 'Платежи в CSV' })).toBeNull();
      expect(panel().queryByText('Счет №8')).toBeNull();
      fireEvent.click(panel().getByRole('button', { name: 'Сводка и календарь' }));
      await screen.findByText('Счет №8');
      expect(read).toHaveBeenCalledTimes(2);
      expect(registry.mock.calls[0][2]?.signal?.aborted).toBe(true);
      await openRegistry();
      await screen.findByText(/Финансы этого дела недоступны/u);
      expectUnconfirmed();
      expect(panel().queryAllByRole('button')).toHaveLength(0);
      expect(panel().queryByText(/private reason/u)).toBeNull();
    });

    it('discards the open registry, summary and finance actions if Excel access is revoked before the download', async () => {
      const company = { companyId: 7, companyName: 'Компания из реестра' };
      vi.mocked(apiService.getCaseFinanceRegistry).mockReset().mockResolvedValueOnce({
        caseId: 15, page: 1, pageSize: 20, total: 1, companies: [company], totals: [], limited: false, canExport: true,
        items: [{ ...company, key: 'contract:8', kind: 'contract', documentId: 8, date: '2026-03-05', number: '008',
          title: 'Договор из реестра', status: null, direction: null, amount: 8900, currency: 'RUB', paid: null, outstanding: null }],
      });
      const exportFile = vi.mocked(apiService.exportCaseFinanceRegistry).mockReset()
        .mockRejectedValueOnce(new ApiHttpFailure(403, 'private reason'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments onCreatePayment={vi.fn()} />);
      await screen.findByText('Счет №8');
      await openRegistry();
      await screen.findByText('Договор из реестра');
      fireEvent.click(panel().getByRole('button', { name: 'Реестр в Excel' }));
      await screen.findByText(/Финансы этого дела недоступны/u);
      expect(exportFile).toHaveBeenCalledTimes(1);
      expect(exportFile.mock.calls[0][0]).toBe(15);
      expectUnconfirmed();
      expect(panel().queryAllByRole('button')).toHaveLength(0);
      expect(panel().queryByText(/Договор из реестра|Компания из реестра|private reason/u)).toBeNull();
    });

    it('filters before paging and exports every matching payment with the same calendar totals', async () => {
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      const detail = await read(15);
      const payments = Array.from({ length: 15 }, (_, i) => ({
        ...detail.payments[0], id: i + 1, description: i === 0 ? 'Первый платеж' : `Расчёт №${i + 1}`,
        plannedDate: i === 1 ? '2026-04-30' : '2026-05-01T00:00:00+07:00',
        amount: 100, paidAmount: 25, outstandingAmount: 75, status: i === 2 ? 'Overdue' : 'Pending', paidDate: null,
      }));
      read.mockClear().mockResolvedValue({
        ...detail, payments, hasCompletePaymentVisibility: false,
        calendar: { ...detail.calendar!, paymentCount: 15, plannedCount: 14, overdueCount: 1, paidCount: 0,
          planTotal: 1500, paidTotal: 375, outstandingTotal: 1125, overdueTotal: 75, nextPaymentDate: '2026-04-30' },
      });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const pages = () => within(panel().getByRole('navigation', { name: 'Страницы платежей' }));
      const search = await screen.findByRole('searchbox', { name: 'Поиск по финансам' });
      const exportButton = panel().getByRole('button', { name: 'Платежи в CSV' });
      const changeDate = (name: string, value: string) => fireEvent.change(panel().getByLabelText(new RegExp(`^${name},`, 'u')), { target: { value } });
      fireEvent.click(pages().getByRole('button', { name: 'Вперёд' }));
      fireEvent.change(search, { target: { value: ' РАСЧЕТ ' } });
      expect(pages().getByRole('button', { name: 'Назад' }).hasAttribute('disabled')).toBe(true);
      expect(panel().queryByText('Первый платеж')).toBeNull();
      changeDate('Период с', '2026-05-01');
      changeDate('Период по', '2026-05-01');
      expect(panel().getByText('Договоров 0 · Счетов 0 · Платежей 13')).toBeTruthy();
      expect(panel().getByText('Нет счетов по выбранным условиям.')).toBeTruthy();
      expect(panel().getByText(/Показаны только доступные вам платежи/u)).toBeTruthy();
      expect(panel().getByText(/115\s*000/u)).toBeTruthy();
      expect(panel().getByText(/май 2026/u)).toBeTruthy();
      expect(panel().queryByText(/апрель 2026/u)).toBeNull();
      const stat = (name: string) => panel().getByText(name).nextElementSibling?.textContent;
      expect(stat('План оплат')).toMatch(/1\s*300/u);
      expect(stat('Остаток')).toContain('975');
      expect(stat('Просрочка')).toContain('75');
      expect(stat('Следующая дата')).toBe('01.05.2026');
      fireEvent.click(pages().getByRole('button', { name: 'Вперёд' }));
      await act(async () => { fireEvent.click(exportButton); });
      expect(download).toHaveBeenCalledOnce();
      const [filename, body] = download.mock.calls[0];
      expect(filename).toBe('case-15-payments.csv');
      expect(body.split('\r\n').slice(1).map(row => row.split(';')[7])).toEqual(payments.slice(2).map(row => `"${row.description}"`));
      changeDate('Период с', '2026-05-02');
      expect(panel().getByRole('alert').textContent).toMatch(/позже/u);
      expect(panel().queryAllByRole('link')).toHaveLength(0);
      expect(exportButton.hasAttribute('disabled')).toBe(true);
      await act(async () => { fireEvent.click(exportButton); });
      expect(download).toHaveBeenCalledOnce();
      fireEvent.click(panel().getByRole('button', { name: 'Сбросить фильтры' }));
      expect(panel().getByText('Счет №8')).toBeTruthy();
      expect(panel().getByText('Договор №1-2026')).toBeTruthy();
      expect(stat('План оплат')).toMatch(/1\s*500/u);
      expect(pages().getByRole('button', { name: 'Назад' }).hasAttribute('disabled')).toBe(true);
      expect(read).toHaveBeenCalledTimes(2); // Initial load and the pre-download permission check.
    });

    it('disables empty downloads and rejects a cached control after a new login or revoked export right', async () => {
      const session = documentCopyTestSession();
      onTestFinished(() => session.restore());
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'finance' }));
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      const props = { caseId: 15, onBack: vi.fn() };
      const { rerender } = render(<CaseDetailPage {...props} canExportPayments />);
      const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
      const search = panel().getByRole('searchbox');
      fireEvent.change(search, { target: { value: 'Банкротство' } });
      expect(panel().getByText('Договор №1-2026')).toBeTruthy();
      expect(panel().getByText('Нет платежей по выбранным условиям.')).toBeTruthy();
      expect(button.hasAttribute('disabled')).toBe(true);
      fireEvent.change(search, { target: { value: 'касса' } });
      expect(button.hasAttribute('disabled')).toBe(false);
      session.replace();
      await act(async () => { fireEvent.click(button); });
      rerender(<CaseDetailPage {...props} />);
      await screen.findByText('Счет №8');
      expect(panel().queryByRole('button', { name: 'Платежи в CSV' })).toBeNull();
      await act(async () => { fireEvent.click(button); });
      expect(download).not.toHaveBeenCalled();
    });

    it('requires narrowing over 5000 rows and allows the exact limit without hiding any matching row', async () => {
      const detail = await read(15);
      // Put the large month on the second calendar page.
      const payments = Array.from({ length: 5001 }, (_, index) => ({
        ...detail.payments[0], id: index + 1, plannedDate: `2026-0${Math.min(9, index + 1)}-01`,
        description: index === 5000 ? 'Последний' : 'Взнос',
      }));
      read.mockClear().mockResolvedValue({ ...detail, calendar: null, payments });
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
      expect(panel().getByText(/не более 5 000 платежей/u)).toBeTruthy();
      expect(button.hasAttribute('disabled')).toBe(true);
      fireEvent.change(panel().getByRole('searchbox'), { target: { value: 'взнос' } });
      expect(panel().queryByText(/не более 5 000 платежей/u)).toBeNull();
      await act(async () => { fireEvent.click(button); });
      expect(download.mock.calls[0][1].split('\r\n')).toHaveLength(5001); // Header plus 5000 payments.
      expect(download.mock.calls[0][1]).not.toContain('Последний');
    });

    it('allows retry after a failed CSV download without exposing the exception', async () => {
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementationOnce(() => {
        throw new Error('private object URL');
      }).mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
      await act(async () => { fireEvent.click(button); });
      expect(panel().getByRole('alert').textContent).toContain('Не удалось скачать');
      expect(panel().queryByText(/private object URL/u)).toBeNull();
      await act(async () => { fireEvent.click(button); });
      expect(download).toHaveBeenCalledTimes(2);
      expect(panel().queryByRole('alert')).toBeNull();
    });

    it('requires an explicit server grant and removes the CSV action when the grant is revoked', async () => {
      const detail = await read(15);
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      const props = { caseId: 15, onBack: vi.fn(), canExportPayments: true };
      const csvAction = () => panel().queryByRole('button', { name: 'Платежи в CSV' });
      read.mockResolvedValueOnce({ ...detail, canExportPayments: undefined });
      const first = render(<CaseDetailPage {...props} />);
      await screen.findByText('Счет №8');
      expect(csvAction()).toBeNull();
      first.unmount();
      render(<CaseDetailPage {...props} />);
      await screen.findByText('Счет №8');
      read.mockResolvedValueOnce({ ...detail, canExportPayments: false });
      fireEvent.click(csvAction()!);
      await screen.findByText(/Выгрузка больше недоступна/u);
      expect(csvAction()).toBeNull();
      expect(download).not.toHaveBeenCalled();
    });

    it('refreshes changed payment rows and rechecks them before allowing a second CSV click', async () => {
      const detail = await read(15);
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
      read.mockResolvedValue({ ...detail, payments: detail.payments.map(row => ({ ...row, description: 'Новый платёж' })) });
      fireEvent.click(button);
      await screen.findByText(/Список обновился/u);
      expect(download).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(button); });
      expect(download).toHaveBeenCalledOnce();
      expect(download.mock.calls[0][1]).toContain('Новый платёж');
    });

    it('cancels a pending CSV on filter change and clears the summary on access denial', async () => {
      const detail = await read(15);
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
      let finish!: (value: typeof detail) => void;
      read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      fireEvent.click(button);
      const pending = read.mock.calls.at(-1)?.[1]?.signal;
      fireEvent.change(panel().getByRole('searchbox'), { target: { value: 'касса' } });
      expect(pending?.aborted).toBe(true);
      await act(async () => { finish(detail); });
      read.mockRejectedValueOnce(new ApiHttpFailure(403, 'private reason'));
      fireEvent.click(button);
      await screen.findByText(/Финансы этого дела недоступны/u);
      expectUnconfirmed();
      expect(download).not.toHaveBeenCalled();
    });

    it('sorts the entire CSV, keeps the calendar page and applies payment direction without hiding contracts', async () => {
      const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
      onTestFinished(() => download.mockRestore());
      const detail = await read(15);
      const payments = Array.from({ length: 14 }, (_, index) => {
        const date = `2026-${String(Math.min(index + 1, 9)).padStart(2, '0')}-10`;
        return { ...detail.payments[0], id: index + 1, description: `Позиция №${index + 1}`,
          type: index === 0 ? 'Income' : 'Expense', amount: index + 1, paidAmount: index + 1,
          date, plannedDate: index === 1 ? '0001-01-01T00:00:00' : date, paidDate: date };
      });
      read.mockClear().mockResolvedValue({ ...detail, payments, calendar: {
        ...detail.calendar!, paymentCount: 14, paidCount: 14, planTotal: 105, paidTotal: 105,
      } });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
      const order = await screen.findByRole('combobox', { name: /Порядок платежей/u });
      const links = () => panel().getAllByRole('link').map(a => a.getAttribute('href')).filter(url => url?.startsWith('/payments/'));
      for (const name of ['Страницы календаря оплат', 'Страницы платежей']) {
        fireEvent.click(within(panel().getByRole('navigation', { name })).getByRole('button', { name: 'Вперёд' }));
      }
      expect(links()[0]).toBe('/payments/13');
      fireEvent.click(order);
      fireEvent.click(screen.getByRole('option', { name: 'Сначала крупные суммы' }));
      expect(links()[0]).toBe('/payments/14');
      expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
      expect(panel().queryByText(/январь 2026/u)).toBeNull();
      fireEvent.click(panel().getByRole('button', { name: 'Расходы' }));
      expect(panel().getByText('Договор №1-2026')).toBeTruthy();
      expect(panel().getByText(/февраль 2026/u)).toBeTruthy();
      expect(panel().getByText('План оплат').nextElementSibling?.textContent).toContain('104');
      await act(async () => { fireEvent.click(panel().getByRole('button', { name: 'Платежи в CSV' })); });
      expect(download).toHaveBeenCalledOnce();
      const lines = download.mock.calls[0][1].split('\r\n').slice(1);
      expect(lines.map(line => line.split(';')[7])).toEqual(payments.slice(1).reverse().map(row => `"${row.description}"`));
      expect(lines.at(-1)?.split(';')[2]).toContain('10.02.2026');
      fireEvent.click(panel().getByRole('button', { name: 'Сбросить фильтры' }));
      expect(links()[0]).toBe('/payments/1');
      expect(panel().getByText('План оплат').nextElementSibling?.textContent).toContain('105');
    });

    it('pages all visible payment links independently of whole calendar months without changing totals', async () => {
      const detail = await read(15);
      const payments = Array.from({ length: 25 }, (_, index) => {
        const date = `2026-${String(Math.min(index + 1, 9)).padStart(2, '0')}-10`;
        return { ...detail.payments[0], id: index + 1, description: `Взнос №${index + 1}`, date, plannedDate: date, paidDate: date };
      });
      read.mockClear().mockResolvedValue({
        ...detail, payments, hasCompletePaymentVisibility: false,
        calendar: { ...detail.calendar!, paymentCount: 25, paidCount: 25, planTotal: 875000, paidTotal: 875000 },
      });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const list = within(await screen.findByRole('navigation', { name: 'Страницы платежей' }));
      const calendar = within(panel().getByRole('navigation', { name: 'Страницы календаря оплат' }));
      const links = () => panel().getAllByRole('link').map(link => link.getAttribute('href')).filter(url => url?.startsWith('/payments/'));
      const seen = links();
      expect(seen).toHaveLength(12);
      expect(list.getByRole('button', { name: 'Назад' }).hasAttribute('disabled')).toBe(true);
      expect(panel().queryByText(/сентябрь 2026/u)).toBeNull();
      fireEvent.click(list.getByRole('button', { name: 'Вперёд' }));
      seen.push(...links());
      fireEvent.click(list.getByRole('button', { name: 'Вперёд' }));
      seen.push(...links());
      expect(seen).toEqual(payments.map(item => `/payments/${item.id}`));
      expect(list.getByRole('button', { name: 'Вперёд' }).hasAttribute('disabled')).toBe(true);
      expect(panel().getByText(/январь 2026/u)).toBeTruthy();
      fireEvent.click(calendar.getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
      expect(panel().queryByText(/январь 2026/u)).toBeNull();
      expect(panel().getByText(/План: 595\s*000/u)).toBeTruthy();
      const calendarSection = within(panel().getByRole('heading', { name: 'Календарь оплат' }).closest('section')!);
      expect(calendarSection.getAllByText(/875\s*000/u)).toHaveLength(2);
      const breakdown = within(panel().getByRole('region', { name: 'Суммы по платежам' }));
      expect(breakdown.getAllByText(/875\s*000/u)).toHaveLength(2);
      expect(panel().getByText(/Показаны только доступные вам платежи/u)).toBeTruthy();
      expect(links()).toEqual(['/payments/25']);
      fireEvent.click(list.getByRole('combobox'));
      fireEvent.click(screen.getByRole('option', { name: '24' }));
      expect(links()).toHaveLength(24);
      expect(links()[0]).toBe('/payments/1');
      expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
      expect(read).toHaveBeenCalledOnce();
    });

    it('pages invoices and contracts separately and drops their navigation on access denial', async () => {
      const detail = await read(15);
      read.mockClear().mockResolvedValueOnce({
        ...detail,
        invoices: Array.from({ length: 13 }, (_, i) => ({ ...detail.invoices[0], id: i + 1, number: `С-${i + 1}` })),
        contracts: Array.from({ length: 13 }, (_, i) => ({ ...detail.contracts[0], id: i + 1, number: `Д-${i + 1}` })),
      }).mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ закрыт'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      const invoices = within(await screen.findByRole('navigation', { name: 'Страницы счетов' }));
      const contracts = within(panel().getByRole('navigation', { name: 'Страницы договоров' }));
      expect(panel().queryByRole('navigation', { name: 'Страницы платежей' })).toBeNull();
      fireEvent.click(invoices.getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByText('Счет №С-13').closest('a')?.pathname).toBe('/invoices/13');
      expect(panel().getByText('Договор №Д-1')).toBeTruthy();
      fireEvent.click(contracts.getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByText('Договор №Д-13').closest('a')?.pathname).toBe('/contracts/13');
      fireEvent.click(invoices.getByRole('button', { name: 'Назад' }));
      expect(panel().getByText('Счет №С-1')).toBeTruthy();
      const tabs = within(screen.getByRole('navigation', { name: 'Разделы дела' }));
      fireEvent.click(tabs.getByRole('button', { name: 'Обзор' }));
      fireEvent.click(tabs.getByRole('button', { name: 'Финансы' }));
      await screen.findByText(/Финансы этого дела недоступны/u);
      expectUnconfirmed();
      expect(panel().queryByRole('navigation')).toBeNull();
    });

    async function longFinance() {
      const detail = await apiService.getCaseFinance(15);
      const payments = Array.from({ length: 13 }, (_, index) => {
        const month = Math.max(1, 9 - index);
        const date = `2026-0${month}-${25 - index}`;
        return { ...detail.payments[0], id: 101 + index, description: `Платёж ${index + 1}`, date, plannedDate: date, paidDate: date };
      });
      return {
        ...detail, payments, hasCompletePaymentVisibility: false,
        calendar: { ...detail.calendar!, paymentCount: 13, paidCount: 13, planTotal: 455000, paidTotal: 455000 },
        contracts: payments.map((_, i) => ({ ...detail.contracts[0], id: 201 + i, number: String(i + 1) })),
        invoices: payments.map((_, i) => ({ ...detail.invoices[0], id: 301 + i, number: String(i + 1) })),
      };
    }

    const editFilter = (label: string, value: string) =>
      fireEvent.change(panel().getByLabelText(label, { selector: 'input, select' }), { target: { value } });
    const clickFinance = (name: string) => fireEvent.click(panel().getByRole('button', { name }));
    const expectExportUnavailable = () =>
      expect(panel().queryByRole<HTMLButtonElement>('button', { name: 'Экспорт CSV' })?.disabled ?? true).toBe(true);
    function captureDownload() {
      const download = vi.spyOn(downloads, 'downloadBlob').mockImplementation(() => undefined);
      onTestFinished(() => download.mockRestore());
      return download;
    }

    it('PAY-28 clears the server selection and cancels a pending document export on return to the summary', async () => {
      const detail = { ...await read(15), canExport: true, canExportPayments: true };
      const filters = { order: 'asc' } as const;
      read.mockClear().mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, filters })
        .mockResolvedValueOnce({ ...detail, canExportPayments: false });
      const download = captureDownload();
      let finish!: (value: Blob) => void;
      exportCsv.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance canExportPayments />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      editFilter('Сортировка по дате', 'asc');
      clickFinance('Применить');
      await panel().findByRole('button', { name: 'Экспорт CSV' });
      clickFinance('Экспорт CSV');
      expect(exportCsv).toHaveBeenCalledWith(15, filters, expect.any(AbortSignal));
      clickFinance('Сводка и календарь');
      await screen.findByText('Счет №8');
      expect(read).toHaveBeenCalledTimes(3);
      expect(read.mock.calls.at(-1)?.[1]?.filters).toBeUndefined();
      expect(exportCsv.mock.calls[0][2]?.aborted).toBe(true);
      await act(async () => finish(new Blob(['old'])));
      expect(download).not.toHaveBeenCalled();
      expect(panel().queryByRole('button', { name: 'Платежи в CSV' })).toBeNull();
      expect(panel().queryByRole('button', { name: 'Экспорт CSV' })).toBeNull();
    });

    it('applies a trimmed search and payment period, resets pages and exports the confirmed selection across pages', async () => {
      const detail = { ...await longFinance(), canExport: true };
      const filters = { search: 'платёж', dateFrom: '2026-01-01', dateTo: '2026-09-30', dateField: 'paid' } as const;
      read.mockClear().mockResolvedValueOnce(detail).mockResolvedValue({
        ...detail, filters, invoices: [], contracts: [],
        totals: { ...totals, incomeCount: 13, incomeTotal: 455000, incomePaid: 455000, paidMargin: 455000, plannedMargin: 455000 },
      });
      const download = captureDownload();
      const csv = new Blob(['выборка'], { type: 'text/csv' });
      exportCsv.mockResolvedValue(csv);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      const next = () => fireEvent.click(within(panel().getByRole('navigation', { name: 'Страницы платежей и начислений' }))
        .getByRole('button', { name: 'Вперёд' }));
      await screen.findByText('Календарь оплат');
      next();
      editFilter('Период с', filters.dateFrom);
      editFilter('Период по', filters.dateTo);
      editFilter('Дата платежа для отбора', filters.dateField);
      editFilter('Поиск по финансам', '  платёж  ');
      expect(read).toHaveBeenCalledOnce();
      expectExportUnavailable();
      clickFinance('Применить');
      await panel().findByRole('link', { name: /Платёж 1\b/u });
      expect(read).toHaveBeenLastCalledWith(15, { filters, signal: expect.any(AbortSignal) });
      expect(panel().queryByText('Гонорар')).toBeNull();
      expect(panel().queryByText(/115\s*000\s*₽/u)).toBeNull();
      expect(panel().getByText(/Показаны только доступные вам платежи/u)).toBeTruthy();
      expect(panel().queryByText('Счет №1')).toBeNull();
      next();
      expect(panel().getByRole('link', { name: /Платёж 13/u })).toBeTruthy();
      clickFinance('Экспорт CSV');
      await waitFor(() => expect(download).toHaveBeenCalledExactlyOnceWith(csv, expect.stringMatching(/\.csv$/i)));
      expect(exportCsv).toHaveBeenCalledExactlyOnceWith(15, filters, expect.any(AbortSignal));
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('applies sorting alone, then selects a section with the default descending order', async () => {
      const detail = await read(15);
      read.mockClear().mockResolvedValueOnce(detail)
        .mockResolvedValueOnce({ ...detail, filters: { order: 'asc' }, invoices: [{ ...detail.invoices[0], number: '9' }] })
        .mockResolvedValueOnce({ ...detail, filters: { section: 'invoices', order: 'desc' }, contracts: [], payments: [], calendar: null, totals });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      editFilter('Сортировка по дате', 'asc');
      clickFinance('Применить');
      await panel().findByText('Счет №9');
      expect(panel().getByText('Гонорар')).toBeTruthy();
      expect(read.mock.calls.at(-1)?.[1]?.filters).toEqual({ order: 'asc' });
      editFilter('Раздел финансов', 'invoices');
      editFilter('Сортировка по дате', '');
      clickFinance('Применить');
      await panel().findByText('Счет №8');
      expect(read.mock.calls.at(-1)?.[1]?.filters).toEqual({ section: 'invoices' });
      expect(panel().queryByText('Договор №1-2026')).toBeNull();
    });

    it('opens actual invoice and act cards only and downloads a power by its case document id', async () => {
      const detail = await read(15);
      read.mockResolvedValue({
        ...detail, invoices: [{ ...detail.invoices[0], canOpen: false }],
        acts: [{ id: 21, number: '24', date: '2026-04-30', title: 'Акт сдачи', status: 'Создан', amount: 800 }],
        powers: [{ id: 22, fileName: 'Выданная.pdf', date: '2026-05-01', status: 'Действует' }],
      });
      const blob = new Blob(['тест'], { type: 'application/pdf' });
      const download = captureDownload();
      vi.mocked(apiService.downloadCaseDocument).mockResolvedValueOnce({ blob, fileName: 'Выданная.pdf' });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      expect(panel().queryByRole('link', { name: /Счет №8/u })).toBeNull();
      expect(panel().getByRole('link', { name: /Акт №24/u }).getAttribute('href')).toBe('/acts/21');
      fireEvent.click(panel().getByRole('button', { name: /Скачать Выданная/u }));
      await waitFor(() => expect(download).toHaveBeenCalledWith(blob, 'Выданная.pdf'));
      expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(15, 22, { signal: expect.any(AbortSignal) });
    });

    it('keeps actual journal movements separate from the payment plan and exports their own selection', async () => {
      const detail = { ...await read(15), canExport: true };
      const filters = { section: 'operations', search: 'возврат' } as const;
      read.mockResolvedValueOnce(detail).mockResolvedValueOnce({
        ...detail, filters, payments: [], invoices: [], contracts: [], calendar: null, totals,
        operations: [{ id: 901, date: '2026-05-16', direction: 'Расход', category: 'Возврат клиенту',
          amount: 514.25, currency: 'RUB', counterpartyName: 'Заказчик', number: 'ПК-17', description: 'Возврат аванса' }],
      });
      const download = captureDownload();
      exportCsv.mockResolvedValueOnce(new Blob(['Операция'], { type: 'text/csv' }));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      editFilter('Раздел финансов', 'operations');
      editFilter('Поиск по финансам', 'возврат');
      clickFinance('Применить');
      await panel().findByText('Возврат аванса');
      expect(panel().getByText(/514,25 RUB/u)).toBeTruthy();
      expect(panel().queryByText('Календарь оплат')).toBeNull();
      expect(panel().queryByText('Гонорар')).toBeNull();
      clickFinance('Экспорт CSV');
      await waitFor(() => expect(download).toHaveBeenCalledOnce());
      expect(exportCsv).toHaveBeenCalledWith(15, filters, expect.any(AbortSignal));
    });

    it('rejects a response with rows outside the selected section', async () => {
      const detail = { ...await read(15), canExport: true };
      read.mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, filters: { section: 'acts' } });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      editFilter('Раздел финансов', 'acts');
      clickFinance('Применить');
      await panel().findByRole('button', { name: retry });
      expectUnconfirmed();
      expectExportUnavailable();
    });

    it('blocks a reversed range, accepts an open period and clears a confirmed empty selection', async () => {
      const detail = { ...await read(15), canExport: true };
      const filters = { dateFrom: '2027-01-01', dateField: 'document' } as const;
      read.mockClear().mockResolvedValueOnce(detail)
        .mockResolvedValueOnce({ ...detail, filters, invoices: [], contracts: [], payments: [], calendar: null, totals })
        .mockResolvedValue(detail);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      editFilter('Период с', filters.dateFrom);
      editFilter('Период по', '2026-12-31');
      clickFinance('Применить');
      expect(read).toHaveBeenCalledOnce();
      expectExportUnavailable();
      editFilter('Период по', '');
      clickFinance('Применить');
      await waitFor(() => expect(read).toHaveBeenLastCalledWith(15, { filters, signal: expect.any(AbortSignal) }));
      expect(panel().queryAllByRole('link')).toHaveLength(0);
      expectExportUnavailable();
      clickFinance('Сбросить');
      expect(await panel().findByText('Счет №8')).toBeTruthy();
      expect(read.mock.calls.at(-1)?.[1]?.filters).toBeUndefined();
      expect(panel().getByLabelText<HTMLInputElement>('Период с', { selector: 'input' }).value).toBe('');
    });

    it('rejects a mismatched search echo and never filters the document invoice source', async () => {
      const detail = { ...await read(15), canExport: true };
      read.mockClear().mockResolvedValueOnce(detail).mockResolvedValueOnce({ ...detail, filters: { search: 'другой запрос' } })
        .mockResolvedValueOnce({ ...detail, filters: { search: 'договор' }, invoices: [] }).mockResolvedValue(detail);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      editFilter('Поиск по финансам', ' договор ');
      clickFinance('Применить');
      await panel().findByRole('button', { name: retry });
      expectUnconfirmed();
      expectExportUnavailable();
      clickFinance(retry);
      await panel().findByText('Договор №1-2026');
      expect(read).toHaveBeenLastCalledWith(15, { filters: { search: 'договор' }, signal: expect.any(AbortSignal) });
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы дела' })).getByRole('button', { name: 'Документы' }));
      const source = await screen.findByLabelText('Источник документа');
      await waitFor(() => expect(source.querySelector<HTMLOptionElement>('option[value="invoice"]')?.disabled).toBe(false));
      expect(read.mock.calls.at(-1)?.[1]?.filters).toBeUndefined();
    });

    it.each([[false, true], [true, false], [true, undefined]] as const)(
      'requires both the role and the server grant to export (role %s, grant %s)', async (role, grant) => {
        read.mockResolvedValue({ ...await read(15), canExport: grant });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance={role} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
        await screen.findByText('Счет №8');
        expectExportUnavailable();
        expect(exportCsv).not.toHaveBeenCalled();
      });

    it('reports an export failure without downloading or displaying private details', async () => {
      read.mockResolvedValue({ ...await read(15), canExport: true });
      const download = captureDownload();
      exportCsv.mockRejectedValueOnce(new ApiHttpFailure(403, 'private response'));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      clickFinance('Экспорт CSV');
      await panel().findByRole('alert');
      expect(panel().queryByText(/private response/u)).toBeNull();
      expect(download).not.toHaveBeenCalled();
      expect(exportCsv).toHaveBeenCalledOnce();
    });

    it.each(['case', 'filter', 'permission'])('discards an in-flight CSV on a change of %s', async change => {
      const detail = { ...await read(15), canExport: true };
      read.mockImplementation(async (caseId, options) => ({ ...detail, caseId, filters: options?.filters }));
      const download = captureDownload();
      let finish!: (file: Blob) => void;
      exportCsv.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportFinance />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Счет №8');
      clickFinance('Экспорт CSV');
      await waitFor(() => expect(exportCsv).toHaveBeenCalledOnce());
      const signal = exportCsv.mock.calls[0][2];
      if (change === 'filter') {
        editFilter('Поиск по финансам', 'договор');
        clickFinance('Применить');
      } else {
        view.rerender(<CaseDetailPage caseId={change === 'case' ? 16 : 15} onBack={vi.fn()} canExportFinance={change !== 'permission'} />);
      }
      expect(signal.aborted).toBe(true);
      await act(async () => finish(new Blob(['private'], { type: 'text/csv' })));
      expect(download).not.toHaveBeenCalled();
    });

    it('pages finance lists independently, keeping months intact and totals across all visible payments', async () => {
      const detail = await longFinance();
      read.mockClear().mockResolvedValue(detail);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Календарь оплат');
      const pages = (name: string) => within(panel().getByRole('navigation', { name }));
      const payments = pages('Страницы платежей и начислений');
      const months = pages('Страницы календаря оплат');
      expect(payments.getByText('1–12 из 13')).toBeTruthy();
      expect(months.getByText('1–8 из 9')).toBeTruthy();
      expect(payments.getByRole<HTMLButtonElement>('button', { name: 'Назад' }).disabled).toBe(true);
      expect(panel().queryByRole('link', { name: /Платёж 13/u })).toBeNull();
      expect(panel().queryByText(/сентябрь 2026/u)).toBeNull();
      // January contains five payments, including the last one in the descending list.
      expect(panel().getByText('Платёж 13')).toBeTruthy();
      expect(panel().getByText(/План: 175\s*000/u)).toBeTruthy();
      fireEvent.click(payments.getByRole('button', { name: 'Вперёд' }));
      expect(payments.getByText('13–13 из 13')).toBeTruthy();
      expect(payments.getByRole<HTMLButtonElement>('button', { name: 'Вперёд' }).disabled).toBe(true);
      expect(panel().getByRole('link', { name: /Платёж 13/u }).getAttribute('href')).toBe('/payments/113');
      expect(panel().getAllByText('Платёж 13')).toHaveLength(2);
      fireEvent.click(months.getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
      expect(panel().queryByText(/январь 2026/u)).toBeNull();
      expect(panel().getByText('Платёж 1')).toBeTruthy();
      expect(panel().getByText('Платёж 13')).toBeTruthy();
      expect(panel().getAllByText(/455\s*000\s*₽/u)).toHaveLength(2);
      expect(panel().getByText(/Показаны только доступные вам платежи/u)).toBeTruthy();
      fireEvent.click(pages('Страницы договоров').getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByRole('link', { name: /Договор №13/u }).getAttribute('href')).toBe('/contracts/213');
      expect(panel().queryByText('Счет №13')).toBeNull();
      fireEvent.click(pages('Страницы счетов').getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByRole('link', { name: /Счет №13/u }).getAttribute('href')).toBe('/invoices/313');
      fireEvent.click(payments.getByRole('button', { name: 'Назад' }));
      expect(panel().queryByText('Платёж 13')).toBeNull();
      expect(months.getByText('9–9 из 9')).toBeTruthy();
      expect(read).toHaveBeenCalledOnce();
    });

    it('hides pagination at exactly twelve rows and eight months', async () => {
      const detail = await longFinance();
      read.mockClear().mockResolvedValue({
        ...detail, payments: detail.payments.slice(1), calendar: null, invoices: [], contracts: [],
      });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByText('Нет доступных вам счетов по делу.');
      expect(panel().queryByRole('navigation')).toBeNull();
      expect(panel().getAllByRole('link')).toHaveLength(12);
      expect(panel().getByText(/август 2026/u)).toBeTruthy();
    });

    it('starts another case on page one and removes the current page when finance access is revoked', async () => {
      const detail = await longFinance();
      window.sessionStorage.setItem(detailViewStateKey(16), JSON.stringify({ activeTab: 'finance' }));
      vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id }));
      read.mockClear().mockImplementation(async caseId => caseId === 15 ? detail : {
        ...detail, caseId, invoices: [], contracts: [],
        payments: detail.payments.map(payment => ({ ...payment, id: payment.id + 1000, description: `Дело 16 · ${payment.description}` })),
      });
      const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      const pager = () => within(panel().getByRole('navigation', { name: 'Страницы платежей и начислений' }));
      await screen.findByText('Календарь оплат');
      fireEvent.click(pager().getByRole('button', { name: 'Вперёд' }));
      expect(pager().getByText('13–13 из 13')).toBeTruthy();
      view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Документы и операции' }));
      await screen.findByRole('link', { name: /Дело 16 · Платёж 1\b/u });
      expect(pager().getByText('1–12 из 13')).toBeTruthy();
      expect(panel().queryByText('Платёж 13')).toBeNull();
      fireEvent.click(pager().getByRole('button', { name: 'Вперёд' }));
      expect(panel().getByRole('link', { name: /Дело 16 · Платёж 13/u }).getAttribute('href')).toBe('/payments/1113');
      view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} canViewFinance={false} />);
      expect(screen.queryByRole('region', { name: 'Финансы дела' })).toBeNull();
      expect(screen.queryByText(/Дело 16 · Платёж/u)).toBeNull();
    });

    it('waits for confirmed totals and retries only the failed finance request', async () => {
      let fail!: (error: Error) => void;
      read.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      await screen.findByRole('region', { name: 'Финансы дела' });
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      expect(panel().getByRole('status').textContent).toContain('Загрузка финансов');
      expectUnconfirmed();
      await act(async () => { fail(new ApiHttpFailure(503, 'Private database response')); });
      expect(panel().getByRole('alert').textContent).toContain('Не удалось загрузить финансы дела');
      expect(panel().queryByText(/Private database/u)).toBeNull();
      expectUnconfirmed();
      fireEvent.click(panel().getByRole('button', { name: retry }));
      expect(await panel().findByText('Счет №8')).toBeTruthy();
      expect(panel().getByText('Календарь оплат')).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(2);
      expect(apiService.getCaseV2).toHaveBeenCalledOnce();
    });

    it.each([401, 403, 404])('hides previous totals and offers no retry after HTTP %i', async status => {
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} onCreateInvoice={vi.fn()} onCreatePayment={vi.fn()} onOpenFinance={vi.fn()} />);
      await screen.findByText('Счет №8');
      const tabs = within(screen.getByRole('navigation', { name: 'Разделы дела' }));
      fireEvent.click(tabs.getByRole('button', { name: 'Обзор' }));
      read.mockRejectedValueOnce(status === 403 ? new ApiHttpFailure(status, 'Доступ закрыт') : new Error(`HTTP ${status} Forbidden`));
      fireEvent.click(tabs.getByRole('button', { name: 'Финансы' }));
      expectUnconfirmed();
      expect((await panel().findByRole('alert')).textContent).toContain('Финансы этого дела недоступны');
      expectUnconfirmed();
      expect(panel().queryAllByRole('button')).toHaveLength(0);
      fireEvent.click(tabs.getByRole('button', { name: 'Обзор' }));
      expect(screen.queryByText('Оплачено / долг')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Счет' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Платеж' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Финансы дела' })).toBeNull();
      expect(tabs.getByRole('button', { name: 'Финансы' })).toBeTruthy();
    });

    it('keeps denial across refresh and a failed recheck until the finance source confirms access', async () => {
      const props = { caseId: 15, onBack: vi.fn(), onOpenFinance: vi.fn(), onCreatePayment: vi.fn() };
      read.mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ закрыт'));
      const view = render(<CaseDetailPage {...props} caseRefreshKey={1} />);
      await screen.findByText(/Финансы этого дела недоступны/u);
      const switchTab = (name: string) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы дела' })).getByRole('button', { name }));
      switchTab('Обзор');
      view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} />);
      await screen.findByText('Краткая информация');
      expect(screen.queryByText('Оплачено / долг')).toBeNull();
      read.mockRejectedValueOnce(new ApiHttpFailure(503, 'Ошибка'));
      switchTab('Финансы');
      const button = await screen.findByRole('button', { name: retry });
      expect(screen.queryByRole('button', { name: 'Новый платеж' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Финансы дела' })).toBeNull();
      fireEvent.click(button);
      await screen.findByText('Счет №8');
      expect(screen.getByRole('button', { name: 'Новый платеж' })).toBeTruthy();
      switchTab('Обзор');
      expect(screen.getByText('Оплачено / долг')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Финансы дела' })).toBeTruthy();
    });

    it('rejects incomplete or inconsistent calendar data but accepts a legacy null calendar', async () => {
      const detail = await apiService.getCaseFinance(15);
      const calendar = detail.calendar!;
      read.mockClear()
        .mockResolvedValueOnce({ ...detail, calendar: { ...calendar, planTotal: Number.POSITIVE_INFINITY } })
        .mockResolvedValueOnce({ ...detail, calendar: { ...calendar, paymentCount: 2 } })
        .mockResolvedValueOnce({ ...detail, calendar: { ...calendar, overdueCount: -1 } })
        .mockResolvedValueOnce({ ...detail, calendar: { ...calendar, paidCount: 0, plannedCount: 1 } })
        .mockResolvedValueOnce({ ...detail, payments: [] })
        .mockResolvedValueOnce({ ...detail, calendar: null });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      for (let attempt = 0; attempt < 5; attempt++) {
        const button = await screen.findByRole('button', { name: retry });
        expectUnconfirmed();
        fireEvent.click(button);
      }
      expect(await panel().findByText('Календарь оплат')).toBeTruthy();
      expect(panel().getAllByText('Оплата по счету №8').length).toBeGreaterThan(0);
    });

    describe('case finance pagination', () => {
      const paymentsNav = 'Страницы платежей';
      const calendarNav = 'Страницы календаря оплат';
      const pages = (name: string) => within(panel().getByRole('navigation', { name }));
      const months = [9, 8, 7, 6, 5, 4, 3, 2, 1, 1, 1, 1, 1];

      async function financeForMonths(paymentMonths = months) {
        const detail = await read(15);
        const payments = paymentMonths.map((month, index) => {
          const date = `2026-0${month}-15`;
          return { ...detail.payments[0], id: index + 1, description: `Взнос №${index + 1}`, date, plannedDate: date, paidDate: date };
        });
        const total = payments.reduce((sum, payment) => sum + payment.amount, 0);
        return {
          ...detail, payments,
          calendar: { ...detail.calendar!, paymentCount: payments.length, paidCount: payments.length, planTotal: total, paidTotal: total },
        };
      }

      it('pages payments and calendar months independently without refetching or changing restricted totals', async () => {
        const detail = await financeForMonths();
        read.mockClear().mockResolvedValue({
          ...detail, hasCompletePaymentVisibility: false, calendar: { ...detail.calendar, planTotal: 456000 },
        });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
        await screen.findByText('Календарь оплат');
        const payments = pages(paymentsNav);
        const calendar = pages(calendarNav);
        const paymentLinks = () => panel().getAllByRole('link', { name: /Взнос №/u });
        expect(payments.getByText('1–12 из 13')).toBeTruthy();
        expect(calendar.getByText('1–8 из 9')).toBeTruthy();
        expect(paymentLinks()).toHaveLength(12);
        expect(panel().queryByRole('link', { name: /Взнос №13/u })).toBeNull();
        expect(panel().getByText(/август 2026/u)).toBeTruthy();
        expect(panel().queryByText(/сентябрь 2026/u)).toBeNull();
        for (const nav of [payments, calendar]) {
          const previous = nav.getByRole('button', { name: 'Назад' });
          expect(previous.hasAttribute('disabled')).toBe(true);
          fireEvent.click(previous);
        }

        const nextPayment = payments.getByRole('button', { name: 'Вперёд' });
        nextPayment.focus();
        await userEvent.keyboard('{Enter}');
        expect(document.activeElement).toBe(nextPayment);
        expect(nextPayment.hasAttribute('disabled')).toBe(true);
        fireEvent.click(nextPayment);
        expect(payments.getByText('13 из 13')).toBeTruthy();
        expect(paymentLinks()).toHaveLength(1);
        expect(panel().getByRole('link', { name: /Взнос №13/u }).getAttribute('href')).toBe('/payments/13');
        expect(calendar.getByText('1–8 из 9')).toBeTruthy();
        expect(panel().getByText(/январь 2026/u)).toBeTruthy();

        const nextMonth = calendar.getByRole('button', { name: 'Вперёд' });
        fireEvent.click(nextMonth);
        expect(nextMonth.hasAttribute('disabled')).toBe(true);
        fireEvent.click(nextMonth);
        expect(calendar.getByText('9 из 9')).toBeTruthy();
        expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
        expect(panel().queryByText(/январь 2026/u)).toBeNull();
        expect(panel().getByRole('link', { name: /Взнос №13/u })).toBeTruthy();
        expect(panel().getByRole('note').textContent).toContain('Показаны только доступные вам платежи');
        expect(panel().getByRole('group', { name: /Долг: 115\s*000\s*₽/u })).toBeTruthy();
        expect(panel().getByText(/456\s*000\s*₽/u)).toBeTruthy();

        fireEvent.click(payments.getByRole('button', { name: 'Назад' }));
        expect(paymentLinks()).toHaveLength(12);
        expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
        fireEvent.click(calendar.getByRole('button', { name: 'Назад' }));
        expect(panel().getByText(/январь 2026/u)).toBeTruthy();
        expect(panel().queryByText(/сентябрь 2026/u)).toBeNull();
        expect(read).toHaveBeenCalledOnce();
      });

      it('shares an inclusive calendar period and search across pages without changing the overall totals', async () => {
        const detail = await financeForMonths();
        detail.payments[12].plannedDate = '2026-01-15T00:00:00+07:00';
        detail.payments[12].date = '2025-12-01';
        detail.payments[12].paymentOrderNumber = 'Счёт-13';
        read.mockClear().mockResolvedValue(detail);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
        const search = await screen.findByRole('searchbox', { name: 'Поиск по финансам' });
        const overall = panel().getByRole('group', { name: 'Итоги по делу за всё время' }).textContent;
        const from = panel().getByLabelText('Период с, Любая дата');
        const to = panel().getByLabelText('Период по, Любая дата');
        const enter = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        fireEvent.click(pages(calendarNav).getByRole('button', { name: 'Вперёд' }));
        enter(search, 'Взнос');
        expect(pages(paymentsNav).getByText('1–12 из 13')).toBeTruthy();
        expect(pages(calendarNav).getByText('1–8 из 9')).toBeTruthy();
        enter(from, '2026-01-15');
        enter(to, '2026-01-15');
        expect(panel().getByRole('button', { name: 'Выбрать: Период по, 15.01.2026' })).toBeTruthy();
        expect(panel().getByText('Найдено: 5 из 13')).toBeTruthy();
        enter(search, '  СЧЕТ-13  ');
        expect(panel().getByText('Найдено: 1 из 13')).toBeTruthy();
        expect(panel().getByText('1 платёж')).toBeTruthy();
        expect(panel().getAllByText('Взнос №13')).toHaveLength(2);
        expect(panel().getByText('План оплат').parentElement?.textContent?.replace(/\s/gu, '')).toContain('35000');
        expect(panel().getByRole('group', { name: 'Итоги по делу за всё время' }).textContent).toBe(overall);
        expect(panel().queryByRole('button', { name: 'Платежи в CSV' })).toBeNull();
        enter(to, '2026-01-14');
        expect(panel().getByRole('alert').textContent).toContain('Дата начала');
        expect(panel().queryByText('Взнос №13')).toBeNull();
        enter(from, '');
        expect(panel().getByText('Нет платежей по выбранным условиям.')).toBeTruthy();
        fireEvent.click(panel().getByRole('button', { name: 'Сбросить фильтры' }));
        expect(document.activeElement).toBe(search);
        expect(panel().getByText('Найдено: 13 из 13')).toBeTruthy();
        expect(read).toHaveBeenCalledOnce();
      });

      it('keeps reversed rows out of planned and overdue amounts and uses the payment date when no plan is set', async () => {
        const detail = await financeForMonths([1, 2, 3, 4]);
        const [reversed, planned, overdue, outside] = detail.payments;
        const payments = [
          { ...reversed, amount: 0, paidAmount: 0, status: 'ClosedByTermination' },
          { ...planned, plannedDate: '', paidDate: null, paidAmount: 0, outstandingAmount: 35000, status: 'Pending' },
          { ...overdue, paidDate: null, paidAmount: 5000, outstandingAmount: 30000, status: 'Overdue' },
          outside,
        ];
        read.mockClear().mockResolvedValue({ ...detail, calendar: null, payments });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
        fireEvent.change(await screen.findByLabelText('Период по, Любая дата'), { target: { value: '2026-03-15' } });
        const stat = (label: string) => panel().getByText(label).nextElementSibling?.textContent?.replace(/\s/gu, '');
        expect(panel().getByText('3 платежа')).toBeTruthy();
        expect(stat('Плановые')).toBe('1');
        expect(stat('Следующая дата')).toBe('15.02.2026');
        expect(stat('Просроченные')).toBe('1');
        expect(stat('Просрочка')).toContain('30000');
        expect(stat('Остаток')).toContain('65000');
        expect(panel().queryByText('Взнос №4')).toBeNull();
      });

      it('shows the payment breakdown across pages and narrows it with the list without changing the overall totals', async () => {
        const detail = await financeForMonths();
        detail.payments[12] = { ...detail.payments[12], type: 'Expense', amount: 800, paidAmount: 125,
          outstandingAmount: 675, status: 'Overdue' };
        read.mockClear().mockResolvedValue({ ...detail, calendar: null, hasCompletePaymentVisibility: false });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
        const summary = await screen.findByRole('region', { name: 'Суммы по платежам' });
        const initial = summary.textContent;
        const overall = panel().getByRole('group', { name: 'Итоги по делу за всё время' });
        const before = overall.textContent;
        const row = (name: string) => within(summary).getByRole('group', { name });
        expect(initial).toContain('Только доступные платежи');
        expect(row('Доходы').textContent?.replace(/\s/gu, '')).toContain('420000₽');
        expect(row('Расходы').textContent?.replace(/\s/gu, '')).toContain('Просрочено675₽');
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        expect(summary.textContent).toBe(initial);
        fireEvent.click(panel().getByRole('button', { name: 'Расходы' }));
        expect(within(summary).queryByRole('group', { name: 'Доходы' })).toBeNull();
        expect(row('Расходы').textContent?.replace(/\s/gu, '')).toContain('125₽');
        fireEvent.change(panel().getByRole('searchbox', { name: 'Поиск по финансам' }), { target: { value: 'нет совпадений' } });
        expect(panel().queryByRole('region', { name: 'Суммы по платежам' })).toBeNull();
        expect(overall.textContent).toBe(before);
        expect(read).toHaveBeenCalledTimes(1);
      });

      function observeDownload() {
        const download = vi.spyOn(csv, 'downloadCsv').mockImplementation(() => {});
        onTestFinished(() => { download.mockRestore(); });
        return download;
      }

      it('uses the payment date for a .NET default planned date in rows, calendar, period and CSV', async () => {
        const download = observeDownload();
        const detail = await financeForMonths([2, 3]);
        detail.payments[0].plannedDate = '0001-01-01T00:00:00';
        detail.payments[0].date = '2026-02-15T00:00:00+07:00';
        detail.payments[0].paidDate = '2026-04-04';
        read.mockClear().mockResolvedValue({ ...detail, canExportPayments: true });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        expect(panel().queryAllByText(/01\.01\.0001/u)).toHaveLength(0);
        fireEvent.change(panel().getByLabelText('Период с, Любая дата'), { target: { value: '2026-02-15' } });
        fireEvent.change(panel().getByLabelText('Период по, Любая дата'), { target: { value: '2026-02-15' } });
        expect(panel().getAllByText('Взнос №1')).toHaveLength(2);
        expect(panel().getByText(/февраль 2026/u)).toBeTruthy();
        expect(panel().queryByText('Взнос №2')).toBeNull();
        expect(panel().getByText('План оплат').nextElementSibling?.textContent?.replace(/\s/gu, '')).toContain('35000');
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        const csv = download.mock.calls[0][1];
        expect(csv).toContain('1;"15.02.2026";"15.02.2026";"04.04.2026"');
        expect(csv).not.toContain('01.01.0001');
        expect(csv).not.toContain('Взнос №2');
      });

      function chooseOrder(name: string) {
        fireEvent.click(panel().getByRole('combobox', { name: /Порядок платежей/u }));
        fireEvent.click(screen.getByRole('option', { name }));
      }

      const visiblePaymentIds = () => panel().getAllByRole('link', { name: /Взнос №/u })
        .map(link => link.getAttribute('href')?.split('/').pop());

      it('sorts the whole list and exported selection, preserving the calendar page, totals and API order on reset', async () => {
        const download = observeDownload();
        const detail = await financeForMonths();
        detail.payments[12].amount = 48000;
        detail.payments[12].paidAmount = 48000;
        detail.payments[12].plannedDate = '0001-01-01T00:00:00';
        detail.payments[12].date = '2026-03-16';
        detail.payments[11].amount = 100;
        detail.payments[11].paidAmount = 100;
        read.mockClear().mockResolvedValue({ ...detail, canExportPayments: true,
          calendar: { ...detail.calendar, planTotal: 456000 } });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        fireEvent.click(pages(calendarNav).getByRole('button', { name: 'Вперёд' }));
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        chooseOrder('Сначала крупные суммы');
        expect(pages(paymentsNav).getByText('1–12 из 13')).toBeTruthy();
        expect(visiblePaymentIds().slice(0, 3)).toEqual(['13', '1', '2']);
        expect(pages(calendarNav).getByText('9 из 9')).toBeTruthy();
        expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
        expect(panel().getByText('План оплат').nextElementSibling?.textContent?.replace(/\s/gu, '')).toContain('456000');
        expect(read).toHaveBeenCalledOnce();
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        const csv = download.mock.calls[0][1];
        const ids = csv.split('\r\n').slice(1).map(row => row.split(';')[0]);
        expect(ids).toEqual(['13', ...Array.from({ length: 12 }, (_, i) => String(i + 1))]);
        chooseOrder('Сначала малые суммы');
        expect(visiblePaymentIds()[0]).toBe('12');
        chooseOrder('Сначала ранние');
        expect(visiblePaymentIds().slice(0, 8)).toEqual(['9', '10', '11', '12', '8', '7', '13', '6']);
        chooseOrder('Сначала поздние');
        expect(visiblePaymentIds().slice(0, 8)).toEqual(['1', '2', '3', '4', '5', '6', '13', '7']);
        fireEvent.click(panel().getByRole('button', { name: 'Сбросить фильтры' }));
        expect(visiblePaymentIds()).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
        expect(detail.payments[0].id).toBe(1);
        expect(read).toHaveBeenCalledTimes(2);
      });

      function choosePaymentState(name: string) {
        fireEvent.click(panel().getByRole('combobox', { name: /Состояние платежа/u }));
        fireEvent.click(screen.getByRole('option', { name }));
      }

      it('keeps the case partial filter through an overdue selection and blocks export after settlement', async () => {
        const download = observeDownload();
        const detail = await financeForMonths();
        const payments = detail.payments.map(row => row.id === 13 || row.id === 1
          ? { ...row, paidAmount: 30000, outstandingAmount: 5000, status: row.id === 13 ? 'Overdue' : 'Processing' }
          : row);
        const current = { ...detail, canExportPayments: true, calendar: null, payments };
        read.mockClear().mockResolvedValue(current);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        const partial = () => panel().getByRole('checkbox', { name: 'Только с частичной оплатой' });
        const totals = panel().getByRole('group', { name: 'Итоги по делу за всё время' });
        const before = totals.textContent;
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        fireEvent.click(partial());
        expect(visiblePaymentIds()).toEqual(['1', '13']);
        expect(panel().getByText('Найдено: 2 из 13')).toBeTruthy();
        choosePaymentState('Просрочено');
        expect(visiblePaymentIds()).toEqual(['13']);
        const summary = panel().getByRole('region', { name: 'Суммы по платежам' });
        expect(within(summary).getByText('Просрочено').nextElementSibling?.textContent?.replace(/\s/gu, '')).toBe('5000₽');
        expect(totals.textContent).toBe(before);
        expect(read).toHaveBeenCalledOnce();
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(download.mock.calls[0][1].split('\r\n').slice(1).map(row => row.split(';')[0])).toEqual(['13']);
        choosePaymentState('Все состояния');
        read.mockResolvedValueOnce({ ...current, payments: detail.payments });
        fireEvent.click(button);
        expect(await panel().findByText(/Список обновился/u)).toBeTruthy();
        expect(download).toHaveBeenCalledOnce();
        expect(panel().getByText('Найдено: 0 из 13')).toBeTruthy();
        expect(button.hasAttribute('disabled')).toBe(true);
        fireEvent.click(partial());
        expect(panel().queryByRole('checkbox', { name: 'Только с частичной оплатой' })).toBeNull();
        expect(document.activeElement).toBe(panel().getByRole('searchbox'));
        expect(panel().getByText('Найдено: 13 из 13')).toBeTruthy();
      });

      it('keeps the payment document kind consistent across pages, calendar, summary and authorized export', async () => {
        const download = observeDownload();
        const detail = await financeForMonths();
        const current = {
          ...detail, calendar: null, canExportPayments: true,
          invoices: Array.from({ length: 13 }, (_, i) => ({ ...detail.invoices[0], id: i + 1, number: `С-${i + 1}` })),
          payments: detail.payments.map(row => row.id === 13 ? { ...row, documentKind: 'Accrual' } : row),
        };
        read.mockClear().mockResolvedValue(current);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        const picker = () => panel().getByRole('combobox', { name: /Документ платежа/u });
        const totals = panel().getByRole('group', { name: 'Итоги по делу за всё время' });
        const before = totals.textContent;
        fireEvent.click(pages('Страницы счетов').getByRole('button', { name: 'Вперёд' }));
        const calendar = () => within(panel().getByText('Календарь оплат').closest('section')!);
        fireEvent.click(pages(calendarNav).getByRole('button', { name: 'Вперёд' }));
        expect(calendar().getByText(/сентябрь 2026/u)).toBeTruthy();
        expect(calendar().queryByText(/январь 2026/u)).toBeNull();
        fireEvent.click(picker());
        expect(screen.queryByRole('option', { name: 'Счета' })).toBeNull();
        fireEvent.click(screen.getByRole('option', { name: 'Начисления' }));
        choosePaymentState('Оплачено');
        expect(panel().getByText('Счет №С-13')).toBeTruthy();
        expect(visiblePaymentIds()).toEqual(['13']);
        expect(panel().getByText('Найдено: 1 из 13')).toBeTruthy();
        expect(calendar().getByText('1 платёж')).toBeTruthy();
        expect(calendar().getByText(/январь 2026/u)).toBeTruthy();
        expect(calendar().getByText('Взнос №13')).toBeTruthy();
        expect(calendar().queryByText(/сентябрь 2026/u)).toBeNull();
        const summary = panel().getByRole('region', { name: 'Суммы по платежам' });
        expect(within(summary).getByText('Всего по плану').nextElementSibling?.textContent?.replace(/\s/gu, '')).toBe('35000₽');
        expect(totals.textContent).toBe(before);
        expect(read).toHaveBeenCalledOnce();
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(download.mock.calls[0][1].split('\r\n').slice(1).map(row => row.split(';')[0])).toEqual(['13']);
        read.mockResolvedValueOnce({ ...current, payments: detail.payments });
        fireEvent.click(button);
        expect(await panel().findByText(/Список обновился/u)).toBeTruthy();
        expect(download).toHaveBeenCalledOnce();
        expect(picker().textContent).toContain('Начисления');
        expect(panel().getByText('Найдено: 0 из 13')).toBeTruthy();
        expect(calendar().getByText('Нет дат по выбранным условиям.')).toBeTruthy();
        for (const label of ['План оплат', 'Оплачено', 'Остаток']) {
          expect(calendar().getByText(label).nextElementSibling?.textContent?.replace(/\s/gu, '')).toBe('0₽');
        }
        expect(panel().queryByRole('region', { name: 'Суммы по платежам' })).toBeNull();
        expect(totals.textContent).toBe(before);
        expect(button.hasAttribute('disabled')).toBe(true);
        fireEvent.click(picker());
        fireEvent.click(screen.getByRole('option', { name: 'Все виды' }));
        expect(panel().queryByRole('combobox', { name: /Документ платежа/u })).toBeNull();
        expect(panel().getByText('Найдено: 13 из 13')).toBeTruthy();
        expect(document.activeElement).toBe(panel().getByRole('searchbox'));
      });

      it('keeps distinct partial balances for two document kinds in the same direction across summary, calendar and CSV', async () => {
        const download = observeDownload();
        const detail = await financeForMonths([2, 1]);
        const current = {
          ...detail, calendar: null, canExportPayments: true,
          payments: detail.payments.map(row => ({
            ...row, type: 'Income', status: 'Pending', paidDate: null,
            ...(row.id === 1
              ? { documentKind: 'Payment', amount: 900, paidAmount: 400, outstandingAmount: 500 }
              : { documentKind: 'Accrual', amount: 750, paidAmount: 125, outstandingAmount: 625 }),
          })),
        };
        read.mockClear().mockResolvedValue(current);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const exportButton = await screen.findByRole('button', { name: 'Платежи в CSV' });
        const totals = panel().getByRole('group', { name: 'Итоги по делу за всё время' });
        const original = totals.textContent;
        for (const [name, id, plan, paid, rest] of [
          ['Оплаты', '1', '900', '400', '500'],
          ['Начисления', '2', '750', '125', '625'],
        ] as const) {
          fireEvent.click(panel().getByRole('combobox', { name: /Документ платежа/u }));
          fireEvent.click(screen.getByRole('option', { name }));
          expect(visiblePaymentIds()).toEqual([id]);
          const summary = within(panel().getByRole('region', { name: 'Суммы по платежам' }));
          const calendar = within(panel().getByText('Календарь оплат').closest('section')!);
          const value = (scope: typeof calendar, label: string) =>
            scope.getByText(label).nextElementSibling?.textContent?.replace(/\s/gu, '');
          const expected = [plan, paid, rest].map(n => n + '₽');
          expect(['Всего по плану', 'Оплачено', 'Остаток долга'].map(label => value(summary, label))).toEqual(expected);
          expect(['План оплат', 'Оплачено', 'Остаток'].map(label => value(calendar, label))).toEqual(expected);
          expect(totals.textContent).toBe(original);
          download.mockClear();
          fireEvent.click(exportButton);
          await waitFor(() => expect(download).toHaveBeenCalledOnce());
          const csv = download.mock.calls[0][1].split('\r\n').slice(1);
          expect(csv).toHaveLength(1);
          expect(csv[0].split(';')[0]).toBe(id);
          expect(csv[0].split(';').slice(-3)).toEqual([plan, paid, rest].map(n => '"' + n + ',00"'));
        }
      });

      it('applies calendar state to all pages, summary, calendar and fresh CSV, preserving case totals', async () => {
        const download = observeDownload();
        const detail = await financeForMonths();
        const payments = detail.payments.map(row => row.id === 13
          ? { ...row, status: 'Overdue', paidAmount: 30000, outstandingAmount: 5000 } : row);
        const current = { ...detail, canExportPayments: true, calendar: null, payments };
        read.mockClear().mockResolvedValue(current);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        const totals = panel().getByRole('group', { name: 'Итоги по делу за всё время' });
        const before = totals.textContent;
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        fireEvent.click(pages(calendarNav).getByRole('button', { name: 'Вперёд' }));
        choosePaymentState('Просрочено');
        expect(visiblePaymentIds()).toEqual(['13']);
        expect(panel().getByText('Найдено: 1 из 13')).toBeTruthy();
        expect(panel().getByText(/январь 2026/u)).toBeTruthy();
        expect(panel().queryByText(/сентябрь 2026/u)).toBeNull();
        const summary = panel().getByRole('region', { name: 'Суммы по платежам' });
        expect(within(summary).getByText('Просрочено').nextElementSibling?.textContent?.replace(/\s/gu, '')).toBe('5000₽');
        expect(totals.textContent).toBe(before);
        expect(read).toHaveBeenCalledOnce();
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(download.mock.calls[0][1].split('\r\n').slice(1).map(row => row.split(';')[0])).toEqual(['13']);
        read.mockResolvedValueOnce({ ...current, payments: detail.payments });
        fireEvent.click(button);
        expect(await panel().findByText(/Список обновился/u)).toBeTruthy();
        expect(download).toHaveBeenCalledOnce();
        expect(panel().queryByRole('region', { name: 'Суммы по платежам' })).toBeNull();
        expect(button.hasAttribute('disabled')).toBe(true);
        fireEvent.click(panel().getByRole('button', { name: 'Сбросить фильтры' }));
        expect(visiblePaymentIds()[0]).toBe('1');
        expect(panel().getByText('Найдено: 13 из 13')).toBeTruthy();
        expect(document.activeElement).toBe(panel().getByRole('searchbox'));
      });

      it('filters both lists and CSV by direction without guessing unknown payment types or including other rows', async () => {
        const download = observeDownload();
        const detail = await financeForMonths([1, 2, 3, 4]);
        const [income, first, second, other] = detail.payments;
        const payments = [income, { ...first, type: 'Expense' },
          { ...second, type: 'Expense', paidAmount: 30000, outstandingAmount: 5000, status: 'Pending' },
          { ...other, type: 'Unknown' }];
        read.mockClear().mockResolvedValue({ ...detail, canExportPayments: true, hasCompletePaymentVisibility: false, calendar: null, payments });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        const kind = (name: string) => panel().getByRole('button', { name });
        fireEvent.click(kind('Доходы'));
        expect(visiblePaymentIds()).toEqual(['1']);
        fireEvent.click(kind('Расходы'));
        expect(kind('Расходы').getAttribute('aria-pressed')).toBe('true');
        expect(panel().getByText('Найдено: 2 из 4')).toBeTruthy();
        expect(panel().getByText('План оплат').nextElementSibling?.textContent?.replace(/\s/gu, '')).toContain('70000');
        expect(panel().queryByText(/январь 2026/u)).toBeNull();
        expect(panel().getByText(/февраль 2026/u)).toBeTruthy();
        expect(panel().queryByText(/апрель 2026/u)).toBeNull();
        chooseOrder('Сначала большой остаток');
        expect(visiblePaymentIds()).toEqual(['3', '2']);
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        const csv = download.mock.calls[0][1];
        expect(csv.split('\r\n').slice(1).map(row => row.split(';')[0])).toEqual(['3', '2']);
        fireEvent.change(panel().getByRole('searchbox'), { target: { value: 'Взнос №1' } });
        expect(panel().getByText('Нет платежей по выбранным условиям.')).toBeTruthy();
        expect(button.hasAttribute('disabled')).toBe(true);
        fireEvent.click(kind('Сбросить фильтры'));
        expect(kind('Все').getAttribute('aria-pressed')).toBe('true');
        expect(visiblePaymentIds()).toEqual(['1', '2', '3', '4']);
        expect(read).toHaveBeenCalledTimes(2);
      });

      it('exports all matching visible pages after a fresh check and a retry, escaping spreadsheet cells', async () => {
        const download = observeDownload();
        const detail = await financeForMonths([...months, 1]);
        detail.payments[12].paymentOrderNumber = '  =1+1;"test"\n';
        detail.payments[13].description = 'Другой документ';
        read.mockClear().mockResolvedValue({ ...detail, canExportPayments: true, hasCompletePaymentVisibility: false });
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        fireEvent.change(panel().getByRole('searchbox'), { target: { value: 'взнос' } });
        read.mockRejectedValueOnce(new ApiHttpFailure(503, 'Private database response'));
        fireEvent.click(button);
        expect((await panel().findByRole('alert')).textContent).toContain('Попробуйте ещё раз');
        expect(download).not.toHaveBeenCalled();
        fireEvent.click(button);
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(read).toHaveBeenCalledTimes(3);
        const [name, text] = download.mock.calls[0];
        expect(name).toBe('case-15-payments.csv');
        expect(text.split('\r\n')).toHaveLength(14);
        expect(text).toContain('Взнос №13');
        expect(text).toContain(`"'  =1+1;""test"" "`);
        expect(text).not.toContain('Другой документ');
      });

      it('does not export after an access change, a revised amount or a denied recheck', async () => {
        const download = observeDownload();
        const detail = { ...await financeForMonths(), canExportPayments: true };
        read.mockClear().mockResolvedValue(detail);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        read.mockResolvedValueOnce({ ...detail, payments: detail.payments.map(row => ({ ...row, amount: 25 })) });
        fireEvent.click(button);
        await panel().findByText(/Список обновился/u);
        read.mockResolvedValueOnce({ ...detail, canExportPayments: false });
        fireEvent.click(button);
        await panel().findByText(/Выгрузка больше недоступна/u);
        expect(panel().queryByRole('button', { name: 'Платежи в CSV' })).toBeNull();
        expect(panel().getByText('План оплат')).toBeTruthy();
        const tabs = within(screen.getByRole('navigation', { name: 'Разделы дела' }));
        fireEvent.click(tabs.getByRole('button', { name: 'Обзор' }));
        fireEvent.click(tabs.getByRole('button', { name: 'Финансы' }));
        const again = await screen.findByRole('button', { name: 'Платежи в CSV' });
        read.mockRejectedValueOnce(new ApiHttpFailure(403, 'Denied'));
        fireEvent.click(again);
        await panel().findByText(/Финансы этого дела недоступны/u);
        expectUnconfirmed();
        expect(download).not.toHaveBeenCalled();
      });

      it('discards an export after a session change even before the next render', async () => {
        const session = documentCopyTestSession();
        onTestFinished(() => session.restore());
        window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'finance' }));
        const download = observeDownload();
        const detail = { ...await financeForMonths(), canExportPayments: true };
        read.mockClear().mockResolvedValue(detail);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        let finish!: () => void;
        read.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(detail); }));
        fireEvent.click(button);
        expect(read).toHaveBeenCalledTimes(2);
        session.replace();
        await act(async () => { finish(); });
        expect(download).not.toHaveBeenCalled();
      });

      it('cancels a pending export when the selection or the tab changes', async () => {
        const download = observeDownload();
        const detail = { ...await financeForMonths(), canExportPayments: true };
        read.mockClear().mockResolvedValue(detail);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        const button = await screen.findByRole('button', { name: 'Платежи в CSV' });
        for (const change of ['search', 'sort', 'direction', 'tab']) {
          let finish!: () => void;
          read.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(detail); }));
          fireEvent.click(button);
          const signal = read.mock.calls.at(-1)?.[1]?.signal;
          expect(signal?.aborted).toBe(false);
          if (change === 'search') fireEvent.change(panel().getByRole('searchbox'), { target: { value: 'Касса' } });
          else if (change === 'sort') chooseOrder('Сначала ранние');
          else if (change === 'direction') fireEvent.click(panel().getByRole('button', { name: 'Доходы' }));
          else fireEvent.click(within(screen.getByRole('navigation', { name: 'Разделы дела' })).getByRole('button', { name: 'Обзор' }));
          expect(signal?.aborted).toBe(true);
          await act(async () => { finish(); });
        }
        expect(download).not.toHaveBeenCalled();
      });

      it('omits controls for exactly twelve payments in eight months', async () => {
        const detail = await financeForMonths(months.slice(1));
        read.mockClear().mockResolvedValue(detail);
        render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        await screen.findByText('Календарь оплат');
        expect(panel().getAllByRole('link', { name: /Взнос №/u })).toHaveLength(12);
        expect(panel().getByText(/август 2026/u)).toBeTruthy();
        expect(panel().queryByRole('navigation', { name: paymentsNav })).toBeNull();
        expect(panel().queryByRole('navigation', { name: calendarNav })).toBeNull();
      });

      it('starts both lists on their first page for another case', async () => {
        const detail = await financeForMonths();
        window.sessionStorage.setItem(detailViewStateKey(16), JSON.stringify({ activeTab: 'finance' }));
        vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id }));
        read.mockClear().mockResolvedValueOnce(detail).mockResolvedValue({ ...detail, caseId: 16, invoices: [] });
        const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canExportPayments />);
        await screen.findByText('Счет №8');
        fireEvent.click(pages(paymentsNav).getByRole('button', { name: 'Вперёд' }));
        fireEvent.click(pages(calendarNav).getByRole('button', { name: 'Вперёд' }));
        expect(panel().getByRole('link', { name: /Взнос №13/u })).toBeTruthy();
        expect(panel().getByText(/сентябрь 2026/u)).toBeTruthy();
        view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} canExportPayments />);
        await screen.findByText('Счета по делу пока не найдены.');
        expect(pages(paymentsNav).getByText('1–12 из 13')).toBeTruthy();
        expect(pages(calendarNav).getByText('1–8 из 9')).toBeTruthy();
        expect(read).toHaveBeenCalledTimes(2);
      });
    });

    it.each(['denied', 'replaced'] as const)('blocks uploading to a pending or %s invoice source', async outcome => {
      const detail = await apiService.getCaseFinance(15);
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'documents' }));
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      const file = new File(['synthetic'], 'source.pdf', { type: 'application/pdf' });
      fireEvent.change(await screen.findByLabelText('Файл документа'), { target: { files: [file] } });
      const source = screen.getByLabelText('Источник документа') as HTMLSelectElement;
      await waitFor(() => expect(source.querySelector<HTMLOptionElement>('option[value="invoice"]')?.disabled).toBe(false));
      fireEvent.change(source, { target: { value: 'invoice' } });
      fireEvent.change(screen.getByLabelText('Объект документа'), { target: { value: '8' } });
      const upload = () => screen.getByRole('button', { name: 'Загрузить' }) as HTMLButtonElement;
      expect(upload().disabled).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
      let finish!: () => void;
      read.mockReturnValueOnce(new Promise((resolve, reject) => {
        finish = () => outcome === 'denied' ? reject(new ApiHttpFailure(403, 'Нет доступа'))
          : resolve({ ...detail, invoices: [{ ...detail.invoices[0], id: 99, number: '99' }] });
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
      expect(upload().disabled).toBe(true);
      fireEvent.click(upload());
      await act(async () => { finish(); });
      expect(upload().disabled).toBe(true);
      expect((screen.getByLabelText('Объект документа') as HTMLSelectElement).value).toBe('');
      fireEvent.click(upload());
      expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
      if (outcome === 'replaced') {
        fireEvent.change(screen.getByLabelText('Объект документа'), { target: { value: '99' } });
        fireEvent.click(upload());
        await waitFor(() => expect(apiService.uploadCaseDocument).toHaveBeenCalledWith(15, file, expect.objectContaining({ documentKey: 'invoice-99' })));
      }
    });

    it('blocks a work order source while reloading and after a mismatched response', async () => {
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'documents' }));
      vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
      const source = await screen.findByLabelText('Источник документа');
      await waitFor(() => expect(source.querySelector<HTMLOptionElement>('option[value="workOrder"]')?.disabled).toBe(false));
      fireEvent.change(source, { target: { value: 'workOrder' } });
      fireEvent.change(screen.getByLabelText('Файл документа'), { target: { files: [new File(['synthetic'], 'order.pdf')] } });
      const upload = () => screen.getByRole('button', { name: 'Загрузить' }) as HTMLButtonElement;
      expect(upload().disabled).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
      let finish!: (order: ClientCaseWorkOrder) => void;
      vi.mocked(apiService.getCaseWorkOrder).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
      expect(upload().disabled).toBe(true);
      await act(async () => { finish({ ...publicationWorkOrder(), clientCaseId: 16 }); });
      expect(upload().disabled).toBe(true);
      fireEvent.click(upload());
      expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
    });

    it('distinguishes another case or incomplete data from a confirmed empty result', async () => {
      const detail = await apiService.getCaseFinance(15);
      read.mockClear()
        .mockResolvedValueOnce({ ...detail, caseId: 16 })
        .mockResolvedValueOnce({ ...detail, totals: { ...totals, paidMargin: Number.NaN } })
        .mockResolvedValueOnce({ ...detail, totals, payments: [], contracts: [], invoices: [], calendar: null });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      for (let attempt = 0; attempt < 2; attempt++) {
        const button = await screen.findByRole('button', { name: retry });
        expectUnconfirmed();
        fireEvent.click(button);
      }
      expect(await panel().findByText('Счета по делу пока не найдены.')).toBeTruthy();
      expect(panel().getByText('Платежи по делу пока не найдены.')).toBeTruthy();
      expect(panel().getByText('Плановых дат оплат пока нет.')).toBeTruthy();
      expect(panel().getAllByText(/0\s*₽/u).length).toBeGreaterThan(0);
    });

    it('limits empty-state claims to visible data when payment visibility is partial', async () => {
      const detail = await apiService.getCaseFinance(15);
      read.mockResolvedValue({ ...detail, totals, payments: [], contracts: [], invoices: [], calendar: null, hasCompletePaymentVisibility: false });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      await screen.findByText(/Показаны только доступные вам платежи/u);
      expect(panel().getByText('Нет доступных вам счетов по делу.')).toBeTruthy();
      expect(panel().getByText('Нет доступных вам платежей по делу.')).toBeTruthy();
      expect(panel().getByText('Нет плановых дат для доступных вам платежей.')).toBeTruthy();
      expect(panel().queryByText(/пока не найдены|пока нет/u)).toBeNull();
    });

    it.each(['case', 'access', 'revoked'] as const)('discards a late success after a change of %s', async change => {
      const previous = await apiService.getCaseFinance(15);
      let finish!: (value: typeof previous) => void;
      const nextCaseId = change === 'case' ? 16 : 15;
      window.sessionStorage.setItem(detailViewStateKey(nextCaseId), JSON.stringify({ activeTab: 'finance' }));
      vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
      read.mockClear().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockResolvedValue({ ...previous, caseId: nextCaseId, totals, invoices: [], payments: [], contracts: [], calendar: null });
      const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} caseAccessKey="initial" />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      const signal = read.mock.calls[0][1]!.signal!;
      view.rerender(<CaseDetailPage caseId={nextCaseId} onBack={vi.fn()} caseAccessKey={change === 'access' ? 'next' : 'initial'} canViewFinance={change !== 'revoked'} />);
      expect(signal.aborted).toBe(true);
      if (change === 'revoked') await screen.findByText('Дело 15');
      else await screen.findByText('Счета по делу пока не найдены.');
      await act(async () => { finish(previous); });
      expect(screen.queryByText('Счет №8')).toBeNull();
      expect(screen.queryByText('Договор №1-2026')).toBeNull();
      if (change === 'revoked') {
        expect(read).toHaveBeenCalledOnce();
        expect(screen.queryByRole('region', { name: 'Финансы дела' })).toBeNull();
      } else {
        expect(read).toHaveBeenLastCalledWith(nextCaseId, { signal: expect.any(AbortSignal) });
        expect(panel().getByText('Счета по делу пока не найдены.')).toBeTruthy();
      }
    });
  });

  it('loads linked finance documents for the finance tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    const financeTab = screen.getAllByRole('button', { name: 'Финансы' }).at(-1);
    expect(financeTab).toBeTruthy();
    fireEvent.click(financeTab!);

    await waitFor(() => {
      expect(apiService.getCaseFinance).toHaveBeenCalledWith(15, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
    expect(await screen.findByText('Договор №1-2026')).toBeTruthy();
    expect(screen.getByText('Счет №8')).toBeTruthy();
    expect(screen.getAllByText('Оплата по счету №8').length).toBeGreaterThan(0);
    expect(screen.getByText('Календарь оплат')).toBeTruthy();
    expect(screen.getByText(/май 2026/u)).toBeTruthy();
    expect(screen.getByText('План оплат')).toBeTruthy();
    expect(screen.getByText('Следующая дата')).toBeTruthy();
    expect(screen.getByText('Просрочка')).toBeTruthy();
    expect(screen.getAllByText('Оплачено').length).toBeGreaterThan(0);
    expect(screen.getByText(/115\s*000\s*₽/u)).toBeTruthy();
  });

  it('warns when finance totals include only visible payments', async () => {
    const fullFinance = await apiService.getCaseFinance(15);
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ hasCompletePaymentVisibility: false }));
    vi.mocked(apiService.getCaseFinance).mockResolvedValue({
      ...fullFinance,
      hasCompletePaymentVisibility: false,
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(await screen.findByText(/Финансовые суммы выше учитывают только доступные вам платежи/u)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Финансы' }).at(-1)!);

    expect(await screen.findByText(/Показаны только доступные вам платежи/u)).toBeTruthy();
  });

  it('shows a reversed installment separately from recorded payments in the finance calendar', async () => {
    const finance = await apiService.getCaseFinance(15);
    vi.mocked(apiService.getCaseFinance).mockResolvedValue({
      ...finance,
      calendar: { ...finance.calendar!, paymentCount: finance.payments.length + 1 },
      invoices: finance.invoices.map(invoice => ({
        ...invoice, amount: 35000, outstandingAmount: 0, status: 'ClosedByTermination',
      })),
      payments: [...finance.payments, {
        id: 102, documentKind: 'Payment', type: 'Income', amount: 0, paidAmount: 0, outstandingAmount: 0,
        status: 'ClosedByTermination', date: '2026-05-11', plannedDate: '2026-05-11', description: 'Закрытый взнос',
      }],
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByRole('button', { name: 'Финансы' }).at(-1)!);

    expect((await screen.findAllByText('Закрыт сторно')).length).toBeGreaterThan(0);
    const calendar = within(screen.getByRole('heading', { name: 'Календарь оплат' }).closest('section')!);
    const installment = (description: string) => within(calendar.getByText(description).parentElement!.parentElement!);
    expect(installment('Закрытый взнос').getByText('Списано сторно')).toBeTruthy();
    expect(installment('Закрытый взнос').queryByText('Оплачено')).toBeNull();
    expect(installment('Оплата по счету №8').getByText('Оплачено')).toBeTruthy();
  });

  it('hides finance tab and skips finance loading without finance permission', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'finance' }),
    );

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewFinance={false} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    expect(screen.queryByRole('button', { name: 'Финансы' })).toBeNull();
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
  });

  it.each([
    { reason: 'denied', taskSummaryVisibility: 'none', openTaskCount: 7, overdueTaskCount: 5 },
    { reason: 'unconfirmed', taskSummaryVisibility: undefined, openTaskCount: 7, overdueTaskCount: 5 },
    { reason: 'missing overdue count', taskSummaryVisibility: 'full', openTaskCount: 7, overdueTaskCount: undefined },
    { reason: 'inconsistent totals', taskSummaryVisibility: 'partial', openTaskCount: 2, overdueTaskCount: 5 },
  ] as const)('PAY-21: $reason task summary leaves navigation available without unverified counts', async row => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      taskSummaryVisibility: row.taskSummaryVisibility, openTaskCount: row.openTaskCount, overdueTaskCount: row.overdueTaskCount,
    }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByLabelText('Контроль сроков: Сводка задач недоступна')).toBeTruthy();
    expect(screen.queryByText('Просрочек нет')).toBeNull();
    const shortcut = screen.getByRole('button', { name: 'Быстрый доступ: Задачи', description: 'Текущие и просроченные' });
    expect(shortcut.textContent).not.toMatch(/\d/u);
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('PAY-21: full summary distinguishes confirmed zero from overdue tasks on refresh', async () => {
    vi.mocked(apiService.getCaseV2)
      .mockResolvedValueOnce(createCase({ openTaskCount: 0, overdueTaskCount: 0 }))
      .mockResolvedValue(createCase({ openTaskCount: 6, overdueTaskCount: 4 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByLabelText('Контроль сроков: Просрочек нет')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Быстрый доступ: Задачи', description: 'Активные: 0, просрочено: 0' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    expect(await screen.findByLabelText('Контроль сроков: Просрочено задач: 4')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Быстрый доступ: Задачи', description: 'Активные: 6, просрочено: 4' })).toBeTruthy();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
  });

  it('PAY-21: keeps overdue procedural deadlines without exposing task activity when task access is absent', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ openTaskCount: 8, overdueTaskCount: 6 }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([{
      id: 31, clientCaseId: 15, deadlineType: 'appeal', deadlineTypeLabel: 'Апелляция', title: 'Апелляционная жалоба',
      dueAt: '2026-07-01', allDay: true, status: 'active', statusLabel: 'Просрочен', warningDaysBefore: 7,
      sourceType: 'manual', createdAt: '2026-05-21T00:00:00Z', isOverdue: true, isWarning: true,
    }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks={false} />);

    expect(await screen.findByLabelText('Контроль сроков: Просрочено сроков: 1')).toBeTruthy();
    expect(screen.getByLabelText(/Автоконтроль: Сведения недоступны/u)).toBeTruthy();
    expect(screen.queryByText(/Последнее действие:/u)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: Задачи' })).toBeNull();
  });

  it('PAY-21: hides task and finance summaries and shortcuts after access is revoked', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ taskSummaryVisibility: 'partial', openTaskCount: 3, overdueTaskCount: 2 }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.getByText('Оплачено / долг')).toBeTruthy();
    expect(screen.getByText('Доступные задачи · Активные: 3, просрочено: 2')).toBeTruthy();
    expect(await screen.findByLabelText('Контроль сроков: Просрочено доступных задач: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', {
      name: 'Быстрый доступ: Задачи', description: 'Доступные задачи · Активные: 3, просрочено: 2',
    }));
    expect(await screen.findByText(/Задачи по делу \(/u)).toBeTruthy();

    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewTasks={false} canViewFinance={false} />);
    expect(await screen.findByLabelText('Контроль сроков: Сводка задач недоступна')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/Задачи по делу \(/u)).toBeNull());
    expect(screen.queryByText('Оплачено / долг')).toBeNull();
    expect(screen.queryByText('Доступные задачи · Активные: 3, просрочено: 2')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: Задачи' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Быстрый доступ: Финансы' })).toBeNull();
  });

  it('SEC-01 shows only case invoices to a reader without payments and clears them on revocation', async () => {
    const onCreateInvoice = vi.fn();
    vi.mocked(apiService.getInvoices).mockResolvedValue({
      items: [{ id: 71, invoiceEntityId: 102, clientCaseId: 15, number: 'DOC-71', date: '2026-10-20',
        amount: 1000, type: 'Income', status: 'Pending', paidAmount: 750, outstandingAmount: 250 } as import('../../types').Invoice],
      page: 1, pageSize: 10, total: 1,
    });
    const props = { caseId: 15, onBack: vi.fn(), canViewFinance: false, canExportFinance: true,
      onCreateInvoice, onCreatePayment: vi.fn(), canCreateInvoices: false, canViewInvoices: true };
    const view = render(<CaseDetailPage {...props} />);
    await screen.findByText('Клиент по делу');
    expect(apiService.getInvoices).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Счета' }));
    expect((await screen.findByRole('link', { name: /DOC-71/ })).getAttribute('href')).toBe('/invoices/71');
    expect(apiService.getInvoices).toHaveBeenCalledWith(expect.objectContaining({ caseId: 15 }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    for (const name of ['Финансы', 'Платеж', 'Счет', 'Создать счёт', 'Финансы дела', 'Исполнение']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByText('Оплачено / долг')).toBeNull();
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
    expect(apiService.exportCaseFinanceCsv).not.toHaveBeenCalled();
    view.rerender(<CaseDetailPage {...props} canViewInvoices={false} />);
    expect(screen.queryByText(/DOC-71/)).toBeNull();
    await screen.findByText('Клиент по делу');
    expect(screen.queryByRole('button', { name: 'Счета' })).toBeNull();
    expect(apiService.getInvoices).toHaveBeenCalledTimes(1);
    expect(onCreateInvoice).not.toHaveBeenCalled();
  });

  it('SEC-01 restores the invoices tab and permits independent creation without loading payments', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'finance' }));
    vi.mocked(apiService.getInvoices).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
    const onCreateInvoice = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewFinance={false} canViewInvoices canCreateInvoices
      onCreateInvoice={onCreateInvoice} onCreatePayment={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Создать счёт' }));
    fireEvent.click(screen.getByRole('button', { name: 'Счет' }));
    expect(onCreateInvoice).toHaveBeenCalledTimes(2);
    expect(onCreateInvoice).toHaveBeenCalledWith(expect.objectContaining({ id: 15 }));
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Платеж' })).toBeNull();
  });

  it('SEC-01 keeps both invoice creation actions hidden after a denial until a successful read', async () => {
    const invoices = vi.mocked(apiService.getInvoices);
    invoices.mockRejectedValueOnce(new ApiHttpFailure(403, 'Access denied'))
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue({ items: [], page: 1, pageSize: 10, total: 0 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewFinance={false} canViewInvoices canCreateInvoices
      onCreateInvoice={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Счета' }));
    await screen.findByText(/Нет доступа к записям этого дела/);
    expect(screen.queryByRole('button', { name: /^(Счет|Создать счёт)$/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    expect(screen.queryByRole('button', { name: 'Счет' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Счета' }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку счетов' });
    expect(screen.queryByRole('button', { name: /^(Счет|Создать счёт)$/ })).toBeNull();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: 'Создать счёт' });
    expect(screen.getByRole('button', { name: 'Счет' })).toBeTruthy();
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
  });

  it('SEC-01 hides invoice creation for payment readers without account creation rights', async () => {
    const onCreateInvoice = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewFinance canViewInvoices canCreateInvoices={false}
      onCreateInvoice={onCreateInvoice} />);
    await screen.findByText('Клиент по делу');
    expect(screen.queryByRole('button', { name: 'Счет' })).toBeNull();
    const tabs = screen.getByRole('navigation', { name: 'Разделы дела' });
    fireEvent.click(within(tabs).getByRole('button', { name: 'Финансы' }));
    await screen.findByText('Счет №8');
    expect(screen.queryByRole('button', { name: /^(Счет|Новый счет|Создать сч[её]т)$/ })).toBeNull();
    expect(onCreateInvoice).not.toHaveBeenCalled();
  });

  it('hides case sidebar finance shortcuts without finance permission', async () => {
    const onCreateInvoice = vi.fn();
    const onCreatePayment = vi.fn();

    render(
      <CaseDetailPage
        caseId={15}
        onBack={vi.fn()}
        canViewFinance={false}
        onCreateInvoice={onCreateInvoice}
        onCreatePayment={onCreatePayment}
      />,
    );

    await screen.findByText('Клиент по делу');

    expect(screen.queryByRole('button', { name: 'Счет' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Платеж' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Финансы дела' })).toBeNull();
    expect(onCreateInvoice).not.toHaveBeenCalled();
    expect(onCreatePayment).not.toHaveBeenCalled();
  });

  const externalPreview: ExternalWorkOrderApprovalPreview = {
    recipientName: 'Представитель', recipientEmail: 'representative@example.test', recipientType: 'representative',
    previewKey: 'synthetic-preview-key',
    snapshot: {
      version: 2, organizationName: 'Организация', clientName: 'Клиент', caseTitle: 'Дело', caseNumber: '1',
      title: 'Заказ-наряд на проверку', currency: 'RUB', totalAmount: 24000,
      items: [{ serviceName: 'Подготовка заявления', quantity: 2, unitPrice: 12000, totalAmount: 24000 }],
      attachments: [],
    },
  };
  const externalStatus: ExternalWorkOrderApprovalStatus = {
    publicId: 'version-2', version: 2, status: 'pending', recipientName: externalPreview.recipientName,
    recipientEmail: externalPreview.recipientEmail, recipientType: externalPreview.recipientType,
    createdAt: '2026-11-20T10:00:00Z', expiresAt: '2026-11-23T10:00:00Z',
  };

  async function openExternalApprovalPanel(canEdit = true, workOrderCaseId = 15, status: ClientCaseWorkOrder['status'] = 'draft') {
    vi.mocked(apiService.getFeatureFlags).mockResolvedValue({ legal: {
      externalCourtSync: false, externalCalendarSync: false, courtEvents: false, documentTemplateLibrary: false,
      externalWorkOrderApproval: true, clientPortal: false, offlineCalendarReadOnly: false,
    } });
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      id: 31, clientCaseId: workOrderCaseId, title: 'Наряд', status, statusLabel: 'Черновик', currency: 'RUB', totalAmount: 24000,
      items: [{ ...externalPreview.snapshot.items[0], id: 41, clientCaseWorkOrderId: 31, sortOrder: 1 }],
    });
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={canEdit} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
    if (workOrderCaseId === 15) {
      await screen.findByDisplayValue('Наряд');
      await screen.findByText('Внешнее согласование с клиентом');
    } else {
      await screen.findByRole('button', { name: 'Повторить загрузку заказ-наряда' });
      expect(screen.queryByDisplayValue('Наряд')).toBeNull();
    }
    return view;
  }

  function selectExternalApprovalRecipient() {
    fireEvent.change(screen.getByLabelText('Тип получателя согласования'), { target: { value: 'representative' } });
    fireEvent.change(screen.getByPlaceholderText('ФИО получателя'), { target: { value: externalPreview.recipientName } });
    fireEvent.change(screen.getByPlaceholderText('Email получателя'), { target: { value: externalPreview.recipientEmail } });
  }

  it('external approval requires a fresh preview and sends its exact confirmation key', async () => {
    const attachment = { publicId: 'public-file', fileName: 'Согласованный документ.pdf', contentType: 'application/pdf', sizeBytes: 256 };
    const withFile = { ...externalPreview, snapshot: { ...externalPreview.snapshot, attachments: [attachment] } };
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([createCaseDocument({ originalFileName: attachment.fileName, sizeBytes: attachment.sizeBytes })]);
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockResolvedValue(withFile);
    vi.mocked(apiService.createExternalWorkOrderApproval).mockResolvedValue({ ...externalStatus, recipientEmail: 'changed@example.test' });
    await openExternalApprovalPanel();
    selectExternalApprovalRecipient();
    fireEvent.click(await screen.findByRole('checkbox', { name: /Согласованный документ\.pdf/u }));
    expect(screen.getByRole('button', { name: /^Отправить$/ }).matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    const preview = await screen.findByRole('region', { name: 'Предпросмотр отправляемой версии' });
    expect(within(preview).getByText(/Версия 2 · Заказ-наряд на проверку/)).toBeTruthy();
    expect(within(preview).getByText(/representative@example.test/)).toBeTruthy();
    expect(within(preview).getByText(/Согласованный документ.pdf/)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Email получателя'), { target: { value: 'changed@example.test' } });
    expect(screen.queryByRole('region', { name: 'Предпросмотр отправляемой версии' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Отправить$/ }).matches(':disabled')).toBe(true);
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockResolvedValue({ ...withFile,
      recipientEmail: 'changed@example.test', previewKey: 'updated-synthetic-key' });
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    expect(await screen.findByText(/Получатель: Представитель · changed@example.test/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Отправить$/ }));
    await waitFor(() => expect(apiService.createExternalWorkOrderApproval).toHaveBeenCalledWith(15, {
      recipientName: 'Представитель', recipientEmail: 'changed@example.test', recipientType: 'representative',
      deliveryChannel: 'email', documentIds: [7], expectedPreviewKey: 'updated-synthetic-key',
    }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Отправить версию 2?' }));
    expect(await screen.findByText('Версия 2 отправлена на changed@example.test.')).toBeTruthy();
  });

  it('APR-01 external approval keeps cleared contact fields empty and separates the representative', async () => {
    const client = { ...createCase().client!, email: 'client@example.test' };
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ client }));
    await openExternalApprovalPanel();
    const name = screen.getByPlaceholderText('ФИО получателя');
    const email = screen.getByPlaceholderText('Email получателя');
    expect(email).toHaveProperty('value', client.email);
    fireEvent.change(email, { target: { value: '' } });
    expect(email).toHaveProperty('value', '');
    fireEvent.change(email, { target: { value: 'manual@example.test' } });
    fireEvent.change(screen.getByLabelText('Тип получателя согласования'), { target: { value: 'representative' } });
    expect(name).toHaveProperty('value', '');
    expect(email).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Предпросмотр' })).toHaveProperty('disabled', true);
    selectExternalApprovalRecipient();
    fireEvent.change(name, { target: { value: '' } });
    expect(name).toHaveProperty('value', '');
    expect(email).toHaveProperty('value', externalPreview.recipientEmail);
    expect(apiService.previewExternalWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('APR-01 external approval leaves the history available for an invoiced work order', async () => {
    vi.mocked(apiService.getExternalWorkOrderApprovalHistory).mockResolvedValueOnce({ items: [externalStatus], nextBeforeVersion: null });
    await openExternalApprovalPanel(true, 15, 'invoice_created');
    expect(screen.getByText(/Отправить новую версию на согласование нельзя/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Предпросмотр' })).toBeNull();
    expect(screen.queryByPlaceholderText('Email получателя')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'История версий' }));
    expect(await screen.findByText('Версия 2 · Отправлено')).toBeTruthy();
    expect(apiService.createExternalWorkOrderApproval).not.toHaveBeenCalled();
  });

  it.each([
    ['incorrect version', { ...externalStatus, version: 1 }],
    ['incorrect contact', { ...externalStatus, recipientEmail: 'unrelated@example.test' }],
    ['failed delivery', { ...externalStatus, status: 'delivery_failed' }],
  ] as const)('APR-01 external approval refreshes by GET instead of confirming %s', async (_, receipt) => {
    const send = vi.mocked(apiService.createExternalWorkOrderApproval).mockResolvedValueOnce(receipt);
    const read = vi.mocked(apiService.getExternalWorkOrderApproval);
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockResolvedValueOnce(externalPreview);
    await openExternalApprovalPanel();
    selectExternalApprovalRecipient();
    read.mockResolvedValueOnce({ ...externalStatus, version: 3, publicId: 'next-version', status: 'rejected', decision: 'rejected' });
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    await screen.findByRole('region', { name: 'Предпросмотр отправляемой версии' });
    fireEvent.click(screen.getByRole('button', { name: /^Отправить$/u }));
    expect(await screen.findByText('Версия 3')).toBeTruthy();
    expect(screen.getByText(/Отправка не подтверждена/u)).toBeTruthy();
    expect(screen.queryByText(/отправлена на|unrelated@example\.test/u)).toBeNull();
    expect(screen.getByPlaceholderText('Email получателя')).toHaveProperty('value', externalPreview.recipientEmail);
    expect(screen.getByRole('button', { name: 'Отправить новую версию' })).toHaveProperty('disabled', true);
    expect(send).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('APR-01 external approval ignores late sending after leaving and reopening the work order', async () => {
    const read = vi.mocked(apiService.getExternalWorkOrderApproval);
    const send = vi.mocked(apiService.createExternalWorkOrderApproval);
    let finish!: (value: ExternalWorkOrderApprovalStatus) => void;
    send.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockResolvedValueOnce(externalPreview);
    await openExternalApprovalPanel();
    selectExternalApprovalRecipient();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    await screen.findByRole('region', { name: 'Предпросмотр отправляемой версии' });
    fireEvent.click(screen.getByRole('button', { name: /^Отправить$/u }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(screen.getByPlaceholderText('Email получателя')).toHaveProperty('disabled', true);
    expect(screen.getByPlaceholderText('ФИО получателя')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Тип получателя согласования')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Канал доставки согласования')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
    read.mockResolvedValue({ ...externalStatus, version: 3, publicId: 'newer', recipientName: 'Новый контакт' });
    fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
    await screen.findByText('Версия 3');
    await act(async () => { finish(externalStatus); });
    expect(screen.getByText('Версия 3')).toBeTruthy();
    expect(screen.queryByText(/Версия 2 отправлена/u)).toBeNull();
    expect(screen.getByPlaceholderText('Email получателя')).toHaveProperty('disabled', false);
    expect(send).toHaveBeenCalledOnce();
  });

  it('external approval preserves confirmed sending while retrying the work order read', async () => {
    const read = vi.mocked(apiService.getCaseWorkOrder);
    const send = vi.mocked(apiService.createExternalWorkOrderApproval);
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockResolvedValue(externalPreview);
    send.mockResolvedValue(externalStatus);
    await openExternalApprovalPanel();
    const initialOrder = await read.mock.results[0].value;
    let finishLate!: (order: ClientCaseWorkOrder) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }))
      .mockResolvedValueOnce({ ...initialOrder, title: 'Наряд после отправки', status: 'pending_approval' });
    selectExternalApprovalRecipient();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    await screen.findByRole('region', { name: 'Предпросмотр отправляемой версии' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Отправить$/ })); });
    const sentText = `Версия 2 отправлена на ${externalStatus.recipientEmail}.`;
    expect(screen.getByText(sentText)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Отправляем…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Создать' })).toBeNull();
    const signal = read.mock.calls[1][1];
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByText(sentText)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку заказ-наряда' })); });
    expect(screen.getByDisplayValue('Наряд после отправки')).toBeTruthy();
    expect(screen.getByPlaceholderText('Email получателя')).toHaveProperty('value', externalPreview.recipientEmail);
    await act(async () => { finishLate({ ...initialOrder, title: 'Запоздавший наряд' }); });
    expect(screen.queryByDisplayValue('Запоздавший наряд')).toBeNull();
    expect(read.mock.calls.map(([id]) => id)).toEqual([15, 15, 15]);
    expect(send).toHaveBeenCalledOnce();
  });

  it('external approval discards a late preview after the recipient changes', async () => {
    let resolve!: (value: ExternalWorkOrderApprovalPreview) => void;
    vi.mocked(apiService.previewExternalWorkOrderApproval).mockReturnValue(new Promise(done => { resolve = done; }));
    await openExternalApprovalPanel();
    selectExternalApprovalRecipient();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }));
    const signal = vi.mocked(apiService.previewExternalWorkOrderApproval).mock.calls[0]?.[2];
    fireEvent.change(screen.getByPlaceholderText('Email получателя'), { target: { value: 'changed@example.test' } });
    expect(signal?.aborted).toBe(true);
    await act(async () => { resolve(externalPreview); });
    expect(screen.queryByRole('region', { name: 'Предпросмотр отправляемой версии' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Отправить$/ }).matches(':disabled')).toBe(true);
  });

  it('external approval history is read-only and loads previous versions on demand', async () => {
    vi.mocked(apiService.getExternalWorkOrderApprovalHistory)
      .mockResolvedValueOnce({ items: [externalStatus], nextBeforeVersion: 2 })
      .mockResolvedValueOnce({ items: [{ ...externalStatus, publicId: 'version-1', version: 1,
        status: 'rejected', decisionAt: '2026-11-21T10:00:00Z', decisionComment: 'Нужна другая услуга.' }], nextBeforeVersion: null });
    await openExternalApprovalPanel(false);
    expect(screen.queryByRole('button', { name: 'Предпросмотр' })).toBeNull();
    expect(apiService.getExternalWorkOrderApprovalHistory).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'История версий' }));
    expect(await screen.findByText(/Версия 2 · Отправлено/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ещё версии' }));
    expect(await screen.findByText(/Версия 1 · Отклонено клиентом/)).toBeTruthy();
    expect(screen.getByText('Нужна другая услуга.')).toBeTruthy();
    expect(screen.getByText(/Версия 2 · Отправлено/)).toBeTruthy();
    expect(apiService.getExternalWorkOrderApprovalHistory).toHaveBeenNthCalledWith(2, 15, 2, expect.any(AbortSignal));
  });

  it('external approval will not preview or open history for an unrelated work order response', async () => {
    await openExternalApprovalPanel(true, 16);
    await waitFor(() => expect(apiService.getExternalWorkOrderApproval).toHaveBeenCalledWith(15, expect.any(Object)));
    expect(screen.queryByRole('button', { name: 'Предпросмотр' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'История версий' })).toBeNull();
    expect(apiService.previewExternalWorkOrderApproval).not.toHaveBeenCalled();
    expect(apiService.getExternalWorkOrderApprovalHistory).not.toHaveBeenCalled();
  });

  it('hides work order document creation actions without finance permission', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      id: 31,
      clientCaseId: 15,
      title: 'Предварительный расчет',
      status: 'approved',
      statusLabel: 'Согласован',
      currency: 'RUB',
      notes: null,
      totalAmount: 24000,
      items: [
        {
          id: 41,
          clientCaseWorkOrderId: 31,
          serviceName: 'Подготовка заявления',
          description: 'Пакет документов',
          executorUserId: 7,
          executorName: 'Кожеваткин Андрей Владимирович',
          dueDate: '2026-06-01',
          quantity: 2,
          unitPrice: 12000,
          totalAmount: 24000,
          sortOrder: 1,
        },
      ],
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canViewFinance={false} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
    await waitFor(() => expect(apiService.getCaseWorkOrder).toHaveBeenCalledWith(15, expect.any(AbortSignal)));

    expect(await screen.findByDisplayValue('Предварительный расчет')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Создать счет' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Создать акт' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Создать договор' })).toBeNull();
  });

  it('opens the work order print form from the work order tab', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      id: 31,
      clientCaseId: 15,
      title: 'Предварительный расчет',
      status: 'approved',
      statusLabel: 'Согласован',
      currency: 'RUB',
      notes: null,
      totalAmount: 24000,
      items: [
        {
          id: 41,
          clientCaseWorkOrderId: 31,
          serviceName: 'Подготовка заявления',
          description: 'Пакет документов',
          executorUserId: 7,
          executorName: 'Кожеваткин Андрей Владимирович',
          dueDate: '2026-06-01',
          quantity: 2,
          unitPrice: 12000,
          totalAmount: 24000,
          sortOrder: 1,
        },
      ],
    });
    vi.mocked(apiService.getObjectAuditHistory).mockImplementation(async (objectType, objectId) => [
      {
        id: objectType === 'client-case-work-order-item' ? 92 : 91,
        objectType,
        objectId,
        action: 'Updated',
        description: objectType === 'client-case-work-order-item' ? 'Обновлена услуга' : 'Обновлен заказ-наряд',
        actorUserName: 'Администратор',
        metadataJson: objectType === 'client-case-work-order-item'
          ? '{"changedFields":["UnitPrice"],"reason":"Уточнена цена услуги"}'
          : '{"changedFields":["Status"],"reason":"Отправлено на согласование"}',
        createdAt: '2026-05-20T08:10:00Z',
      },
    ]);
    const createObjectUrl = vi.fn(() => 'blob:case-work-order');
    const revokeObjectUrl = vi.fn();
    const { tab, open } = mockWorkOrderPrintTab();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });

    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(apiService.getCaseWorkOrder).toHaveBeenCalledWith(15, expect.any(AbortSignal)));
    await waitFor(() => expect(apiService.getObjectAuditHistory).toHaveBeenCalledWith('client-case-work-order', 31));
    expect(await screen.findByText('Причина: Отправлено на согласование')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'История услуги Подготовка заявления' }));
    await waitFor(() => expect(apiService.getObjectAuditHistory).toHaveBeenCalledWith('client-case-work-order-item', 41));
    expect(await screen.findByText('Причина: Уточнена цена услуги')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Печать' }));

    await waitFor(() => {
      expect(apiService.getCaseWorkOrderPrintHtml).toHaveBeenCalledWith(15, expect.any(AbortSignal));
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(open.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(apiService.getCaseWorkOrderPrintHtml).mock.invocationCallOrder[0]);
      expect(tab.opener).toBeNull();
      expect(tab.location.replace).toHaveBeenCalledWith('blob:case-work-order');
      expect(tab.close).not.toHaveBeenCalled();
    });
  });

  it.each(['timeout', 'closed tab', 'access change', 'leave tab'] as const)(
    'discards a pending work order print on %s and can print again',
    async (boundary) => {
      vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
        id: 31, clientCaseId: 15, title: 'Предварительный расчет', status: 'draft',
        statusLabel: 'Черновик', currency: 'RUB', totalAmount: 0, items: [],
      });
      let finishFirst!: (html: string) => void;
      vi.mocked(apiService.getCaseWorkOrderPrintHtml)
        .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }));
      const first = mockWorkOrderPrintTab();
      const props = { caseId: 15, onBack: vi.fn(), caseAccessKey: 'first' };
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
      const view = render(<CaseDetailPage {...props} />);
      const print = await screen.findByRole('button', { name: 'Печать' });
      vi.useFakeTimers();
      try {
        fireEvent.click(print);
        fireEvent.click(print);
        expect(vi.mocked(apiService.getCaseWorkOrderPrintHtml)).toHaveBeenCalledOnce();
        const signal = vi.mocked(apiService.getCaseWorkOrderPrintHtml).mock.calls[0][1];
        expect(signal?.aborted).toBe(false);
        if (boundary === 'timeout') {
          await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
          expect(screen.getByText(/Заказ-наряд не успел подготовиться к печати/)).toBeTruthy();
        } else if (boundary === 'closed tab') {
          first.tab.closed = true;
          await act(async () => { await vi.advanceTimersByTimeAsync(500); });
        } else if (boundary === 'access change') {
          view.rerender(<CaseDetailPage {...props} caseAccessKey="second" />);
        } else {
          fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
        }
        expect(signal?.aborted).toBe(true);
        await act(async () => { finishFirst('<p>Просроченная форма</p>'); });
        expect(first.tab.location.replace).not.toHaveBeenCalled();
        expect(first.tab.close).toHaveBeenCalledTimes(boundary === 'closed tab' ? 0 : 1);
      } finally {
        vi.useRealTimers();
      }
      first.open.mockRestore();
      const retry = mockWorkOrderPrintTab();
      if (boundary === 'leave tab') fireEvent.click(screen.getByRole('button', { name: 'Заказ-наряд' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Печать' }));
      await waitFor(() => expect(retry.tab.location.replace).toHaveBeenCalledOnce());
      expect(apiService.getCaseWorkOrderPrintHtml).toHaveBeenCalledTimes(2);
      expect(apiService.generateCaseWorkOrderDocument).not.toHaveBeenCalled();
    },
  );

  it('downloads the work order print form when the browser blocks its tab', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      id: 31, clientCaseId: 15, title: 'Предварительный расчет', status: 'draft',
      statusLabel: 'Черновик', currency: 'RUB', totalAmount: 0, items: [],
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const downloads: Array<{ name: string; url: string }> = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, url: this.href });
    });
    const objectUrl = vi.fn(() => 'blob:work-order-fallback');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: objectUrl });
    onTestFinished(() => { open.mockRestore(); click.mockRestore(); });
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Печать' }));
    await waitFor(() => expect(downloads).toEqual([{ name: 'case-15-work-order.html', url: 'blob:work-order-fallback' }]));
    expect(objectUrl).toHaveBeenCalledOnce();
    expect(apiService.getCaseWorkOrderPrintHtml).toHaveBeenCalledOnce();
    expect(apiService.generateCaseWorkOrderDocument).not.toHaveBeenCalled();
  });

  it('locks work order editing after approval', async () => {
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      id: 31,
      clientCaseId: 15,
      title: 'Предварительный расчет',
      status: 'approved',
      statusLabel: 'Согласован',
      currency: 'RUB',
      notes: 'Согласовано клиентом',
      totalAmount: 24000,
      items: [
        {
          id: 41,
          clientCaseWorkOrderId: 31,
          serviceName: 'Подготовка заявления',
          description: 'Пакет документов',
          executorUserId: 7,
          executorName: 'Кожеваткин Андрей Владимирович',
          dueDate: '2026-06-01',
          quantity: 2,
          unitPrice: 12000,
          totalAmount: 24000,
          sortOrder: 1,
        },
      ],
    });

    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(await screen.findByText('Согласованный заказ-наряд нельзя редактировать. Можно создать счет, акт, договор или вернуть расчет на доработку.')).toBeTruthy();

    const saveButtons = screen.getAllByRole('button', { name: 'Сохранить' }) as HTMLButtonElement[];
    expect(saveButtons.some((button) => button.disabled)).toBe(true);
    expect((screen.getByRole('button', { name: 'Удалить' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Добавить' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Название') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getAllByLabelText('Услуга')[0] as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Сохранить услугу') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'На доработку' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Создать счет' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('submits and approves a work order from the work order tab', async () => {
    const draftWorkOrder = {
      id: 31,
      clientCaseId: 15,
      title: 'Предварительный расчет',
      status: 'draft',
      statusLabel: 'Черновик',
      currency: 'RUB',
      notes: null,
      totalAmount: 24000,
      items: [
        {
          id: 41,
          clientCaseWorkOrderId: 31,
          serviceName: 'Подготовка заявления',
          description: 'Пакет документов',
          executorUserId: 7,
          executorName: 'Кожеваткин Андрей Владимирович',
          dueDate: '2026-06-01',
          quantity: 2,
          unitPrice: 12000,
          totalAmount: 24000,
          sortOrder: 1,
        },
      ],
    };
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(draftWorkOrder);
    vi.mocked(apiService.submitCaseWorkOrderApproval).mockResolvedValue({
      ...draftWorkOrder,
      status: 'pending_approval',
      statusLabel: 'На согласовании',
      approvalRequestedByUserName: 'Администратор',
      approvalRequestedAt: '2026-05-20T08:00:00Z',
      approvalComment: 'Проверить расчет',
    });
    vi.mocked(apiService.approveCaseWorkOrder).mockResolvedValue({
      ...draftWorkOrder,
      status: 'approved',
      statusLabel: 'Согласован',
      approvalDecisionByUserName: 'Администратор',
      approvalDecisionAt: '2026-05-20T08:05:00Z',
      approvalComment: 'Согласовано',
    });

    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(await screen.findByLabelText('Комментарий к согласованию'), { target: { value: 'Проверить расчет' } });
    fireEvent.click(screen.getByRole('button', { name: 'На согласование' }));

    await waitFor(() => {
      expect(apiService.submitCaseWorkOrderApproval).toHaveBeenCalledWith(15, { comment: 'Проверить расчет' });
      expect(screen.getByText('Заказ-наряд отправлен на согласование.')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('Комментарий к согласованию'), { target: { value: 'Согласовано' } });
    fireEvent.click(screen.getByRole('button', { name: 'Согласовать' }));

    await waitFor(() => {
      expect(apiService.approveCaseWorkOrder).toHaveBeenCalledWith(15, { comment: 'Согласовано' });
      expect(screen.getByText('Заказ-наряд согласован.')).toBeTruthy();
    });
  });

  it('starts invoice and payment creation from the finance tab', async () => {
    const onCreateInvoice = vi.fn();
    const onCreatePayment = vi.fn();
    render(
      <CaseDetailPage
        caseId={15}
        onBack={vi.fn()}
        onCreateInvoice={onCreateInvoice}
        onCreatePayment={onCreatePayment}
      />,
    );

    await screen.findByText('ЗЕМЦОВ - банкротство');
    const financeTab = screen.getAllByRole('button', { name: 'Финансы' }).at(-1);
    expect(financeTab).toBeTruthy();
    fireEvent.click(financeTab!);

    fireEvent.click(await screen.findByRole('button', { name: 'Новый счет' }));
    fireEvent.click(screen.getByRole('button', { name: 'Новый платеж' }));

    expect(onCreateInvoice).toHaveBeenCalledWith(expect.objectContaining({ id: 15 }));
    expect(onCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ id: 15 }));
  });

  it('shows the client summary sidebar with masked contacts and quick actions', async () => {
    const baseCase = createCase();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      client: {
        ...baseCase.client!,
        phone: '89332428978',
        email: 'zemcov@example.com',
        company: 'ООО "Земцов"',
        address: '443001, Самара, ул. Полевая, д. 10, кв. 7',
        legalEntity: {
          id: 25,
          shortName: 'ООО "Земцов"',
          fullName: 'Общество с ограниченной ответственностью "Земцов"',
          inn: '6310000000',
          address: '443001, Самара, ул. Полевая, д. 10',
          clientsCount: 1,
          createdAt: '2026-05-01T00:00:00Z',
        },
      },
    }));
    const onOpenClient = vi.fn();
    const onCreateInvoice = vi.fn();
    const onCreatePayment = vi.fn();

    render(
      <CaseDetailPage
        caseId={15}
        onBack={vi.fn()}
        onOpenClient={onOpenClient}
        onCreateInvoice={onCreateInvoice}
        onCreatePayment={onCreatePayment}
      />,
    );

    expect(await screen.findByText('Клиент по делу')).toBeTruthy();
    expect(screen.queryByText('89332428978')).toBeNull();
    expect(screen.queryByText('6310000000')).toBeNull();
    expect(screen.queryByText('443001, Самара, ул. Полевая, д. 10, кв. 7')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Показать' }));
    expect(screen.getByText('89332428978')).toBeTruthy();
    expect(screen.getByText('zemcov@example.com')).toBeTruthy();
    expect(screen.getByText('6310000000')).toBeTruthy();
    expect(screen.getByText('443001, Самара, ул. Полевая, д. 10, кв. 7')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Карточка клиента' }));
    fireEvent.click(screen.getByRole('button', { name: 'Счет' }));
    fireEvent.click(screen.getByRole('button', { name: 'Платеж' }));

    expect(onOpenClient).toHaveBeenCalledWith(12, 15);
    expect(onCreateInvoice).toHaveBeenCalledWith(expect.objectContaining({ id: 15 }));
    expect(onCreatePayment).toHaveBeenCalledWith(expect.objectContaining({ id: 15 }));
  });

  it('keeps sensitive owner and participant contacts locked for read-only case access', async () => {
    const baseCase = createCase();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      client: {
        ...baseCase.client!,
        phone: '89332428978',
        email: 'zemcov@example.com',
        address: '443001, Самара, ул. Полевая, д. 10, кв. 7',
        legalEntity: {
          id: 25,
          shortName: 'ООО "Земцов"',
          fullName: 'Общество с ограниченной ответственностью "Земцов"',
          inn: '6310000000',
          address: '443001, Самара, ул. Полевая, д. 10',
          clientsCount: 1,
          createdAt: '2026-05-01T00:00:00Z',
        },
      },
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);

    expect(await screen.findByText('Клиент по делу')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Шаблон позиции' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Показать' })).toBeNull();
    expect(screen.getByText('Скрыто по роли')).toBeTruthy();
    expect(screen.queryByText('89332428978')).toBeNull();
    expect(screen.queryByText('zemcov@example.com')).toBeNull();
    expect(screen.queryByText('6310000000')).toBeNull();
    expect(screen.queryByText('443001, Самара, ул. Полевая, д. 10, кв. 7')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Позвонить' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Написать email' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    expect((await screen.findByRole('button', { name: 'Контакты скрыты по роли' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('+79991234567')).toBeNull();
    expect(screen.queryByText('zemtsov@example.test')).toBeNull();
  });

  it('keeps sensitive data locked when backend denies reveal permission', async () => {
    const baseCase = createCase();
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      canRevealSensitiveData: false,
      client: {
        ...baseCase.client!,
        phone: '89332428978',
        email: 'zemcov@example.com',
        address: '443001, Самара, ул. Полевая, д. 10, кв. 7',
        legalEntity: {
          id: 25,
          shortName: 'ООО "Земцов"',
          fullName: 'Общество с ограниченной ответственностью "Земцов"',
          inn: '6310000000',
          address: '443001, Самара, ул. Полевая, д. 10',
          clientsCount: 1,
          createdAt: '2026-05-01T00:00:00Z',
        },
      },
    }));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('Клиент по делу')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Показать' })).toBeNull();
    expect(screen.getByText('Скрыто по роли')).toBeTruthy();
    expect(screen.queryByText('89332428978')).toBeNull();
    expect(screen.queryByText('zemcov@example.com')).toBeNull();
    expect(screen.queryByText('6310000000')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    expect((await screen.findByRole('button', { name: 'Контакты скрыты по роли' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('+79991234567')).toBeNull();
    expect(screen.queryByText('zemtsov@example.test')).toBeNull();
  });

  it('creates a regular task from the case card', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /Создать задачу/u }));

    await waitFor(() => {
      expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: 15,
        clientId: 12,
        title: expect.stringContaining('ЗЕМЦОВ - банкротство'),
        type: 'task',
      }));
      expect(apiService.createTaskJournalCaseAutomationTask).not.toHaveBeenCalled();
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    });
  });

  it('creates a stage template task from the case tasks tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));

    expect(await screen.findByText('Подсказки по этапу')).toBeTruthy();
    expect(screen.getByText('Подготовиться к заседанию первой инстанции')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Создать по шаблону/u }));

    await waitFor(() => {
      expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: 15,
        clientId: 12,
        title: 'Подготовиться к заседанию первой инстанции',
        priority: 'high',
        tags: expect.arrayContaining(['суд', 'первая инстанция']),
        description: expect.stringContaining('Этап: Судебное производство'),
      }));
      expect(apiService.createTaskJournalCaseAutomationTask).not.toHaveBeenCalled();
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['task', 'Задача'], ['budget', 'Бюджет'], ['contact', 'Связаться'], ['document', 'Документ'],
    ['reminder', 'Не забыть'], ['control', 'Контроль'], ['courtHearing', 'Суд. заседание'], ['meeting', 'Встреча'],
    ['legacyUnknown', 'Задача'],
  ])('PAY-24 rows: presents type %s with the journal label %s', async (type, label) => {
    mockCaseTaskServer([createTask({ type: type as TaskJournalItem['type'] })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByRole('img', { name: `Тип задачи: ${label}` })).toBeTruthy();
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(1);
    expect(apiService.getActResponsibles).toHaveBeenCalledTimes(1);
  });

  it('PAY-24 rows: shows full long names with initials and a safe empty assignee', async () => {
    const name = 'Синтетический ОченьДлинныйИсполнитель'.repeat(3);
    mockCaseTaskServer([createTask({ id: 11, title: 'С именем', assigneeName: name }), createTask({ id: 12, title: 'Без имени', assigneeName: '  ' })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText(name)).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Задачи дела' });
    expect(within(table).getByText('СО').getAttribute('aria-hidden')).toBe('true');
    const emptyRow = within(table).getByText('Без имени').closest('tr')!;
    expect(emptyRow.querySelector('td:nth-child(2)')?.textContent).toBe('—');
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(1);
  });

  it('PAY-24 filters: collapses the controls without changing the active filter or fetching again', async () => {
    mockCaseTaskServer([createTask({ id: 51, title: 'Задача фильтров', dueAt: '2100-01-01T10:00:00Z' })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByRole('button', { name: 'Активные · 1' });
    const requests = vi.mocked(apiService.getTaskJournalItems).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры задач' }));
    expect(screen.queryByRole('button', { name: 'Активные · 1' })).toBeNull();
    expect(screen.getByRole('status', { name: 'Текущий фильтр задач: Активные' })).toBeTruthy();
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(requests);
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры задач' }));
    expect(screen.getByRole('button', { name: 'Активные · 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(requests);
  });
  it('PAY-24 filters: restores collapsed controls on return to the same case', async () => {
    mockCaseTaskServer([createTask({ id: 51, title: 'Задача сохранённых фильтров' })]);
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByRole('button', { name: 'Активные · 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Фильтры задач' }));
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(detailViewStateKey(15))!).taskFiltersExpanded).toBe(false));
    view.unmount(); render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Задача сохранённых фильтров');
    expect(screen.getByRole('button', { name: 'Фильтры задач' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('status', { name: 'Текущий фильтр задач: Активные' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Активные · 1' })).toBeNull();
  });

  it('PAY-24 filters: ignores a string masquerading as a saved boolean', async () => {
    sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'tasks', taskFiltersExpanded: 'false' }));
    mockCaseTaskServer([createTask({ id: 51, title: 'Задача неправильного состояния' })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByRole('button', { name: 'Активные · 1' });
    expect(screen.getByRole('button', { name: 'Фильтры задач' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('group', { name: 'Фильтры списка задач' })).toBeTruthy();
  });

  it('PAY-24 menu: opens the same common card without exposing writes to a read-only role', async () => {
    const onOpenTask = vi.fn(); mockCaseTaskServer([createTask({ id: 51, title: 'Задача меню чтения' })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} onOpenTask={onOpenTask} />);
    await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    const trigger = await screen.findByRole('button', { name: 'Действия задачи: Задача меню чтения' });
    fireEvent.click(trigger); expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    expect(screen.queryByRole('checkbox', { name: 'Выбрать задачу: Задача меню чтения' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Открыть карточку' }));
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(51);
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(1);
    expect(apiService.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('PAY-24 menu: selects the existing row and closes when the filter changes', async () => {
    mockCaseTaskServer([createTask({ id: 51, title: 'Задача меню выбора' })]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEditTasks onOpenTask={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    const trigger = await screen.findByRole('button', { name: 'Действия задачи: Задача меню выбора' });
    fireEvent.click(trigger); fireEvent.click(screen.getByRole('menuitem', { name: 'Выбрать задачу' }));
    expect((screen.getByRole('checkbox', { name: 'Выбрать задачу: Задача меню выбора' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Выбрано на этой странице: 1')).toBeTruthy();
    fireEvent.click(trigger); expect(screen.getByRole('menuitem', { name: 'Снять выбор задачи' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Все · 1' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await screen.findByText('Задача меню выбора');
    expect(screen.queryByText('Выбрано на этой странице: 1')).toBeNull();
    expect(apiService.bulkUpdateTaskJournalItems).not.toHaveBeenCalled();
  });

  it('PAY-24 bulk: reports partial changes after reloading the case and preserves its filter', async () => {
    mockCaseTaskServer([createTask({ id: 11, title: 'Массовая первая' }), createTask({ id: 12, title: 'Массовая вторая' })]);
    vi.mocked(apiService.bulkUpdateTaskJournalItems).mockResolvedValue({ requested: 2, updated: 1, skipped: 1 });
    dialogMock.confirm.mockResolvedValue(true);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEditTasks canExportTasks />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Массовая первая');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все задачи на этой странице' }));
    fireEvent.click(screen.getByRole('button', { name: 'Применить к выбранным' }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    await screen.findByText('Массовая первая');
    expect(screen.getByText(/Изменено: 1. Пропущено: 1/)).toBeTruthy();
    expect(apiService.bulkUpdateTaskJournalItems).toHaveBeenCalledWith({ ids: [11, 12], status: 'inProgress' });
    expect(screen.getByRole('button', { name: 'Активные · 2' }).getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByRole('checkbox', { name: 'Выбрать все задачи на этой странице' }) as HTMLInputElement).checked).toBe(false);
  });

  it('PAY-24 billing: keeps its page mounted and blocks tabs/back/edit while the bulk response is pending', async () => {
    vi.mocked(apiService.getTaskJournalSettings).mockResolvedValue({ contractTaskBillingMode: 'retainContractTasks' } as Awaited<ReturnType<typeof apiService.getTaskJournalSettings>>);
    const back = vi.fn();
    mockCaseTaskServer([createTask({ id: 11, title: 'Ожидающая смена учёта' })]);
    let resolve!: (value: Awaited<ReturnType<typeof apiService.bulkUpdateTaskJournalItems>>) => void;
    vi.mocked(apiService.bulkUpdateTaskJournalItems).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    dialogMock.confirm.mockResolvedValue(true);
    render(<CaseDetailPage caseId={15} onBack={back} canEditTasks canExportTasks />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' })); await screen.findByText('Ожидающая смена учёта');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Выбрать все задачи на этой странице' }));
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт выбранных' }));
    await waitFor(() => expect(screen.queryByText('Проверяем настройку учёта договорных задач…')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Изменить учёт' }));
    await waitFor(() => expect(apiService.bulkUpdateTaskJournalItems).toHaveBeenCalledOnce());
    for (const name of ['Реестр дел', 'Редактировать дело', 'Документы', 'Быстрый доступ: Документы']) {
      expect(screen.getByRole('button', { name }).matches(':disabled')).toBe(true);
    }
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Массовая смена учёта задач' }), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Массовая смена учёта задач' })).toBeTruthy(); expect(back).not.toHaveBeenCalled();
    await act(async () => resolve({ requested: 1, updated: 1, unchanged: 0, skipped: 0, conflicted: 0,
      items: [{ id: 11, outcome: 'updated', reason: null, updatedAt: '2026-10-24T02:03:04.7654321Z' }] }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Реестр дел' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole('dialog', { name: 'Массовая смена учёта задач' })).toBeTruthy();
    expect(screen.getByLabelText('Построчный итог смены учёта').textContent).toContain('Учёт изменён.');
    expect(apiService.getCaseV2).toHaveBeenCalledOnce();
  });

  it('PAY-24 pages: reaches task 61 with whole-case counters and the same open callback', async () => {
    const onOpenTask = vi.fn();
    mockCaseTaskServer(Array.from({ length: 61 }, (_, index) => createTask({
      id: index + 1, title: `Строка задачи ${index + 1}`, status: 'new', dueAt: '2100-01-01T10:00:00Z',
    })));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} onOpenTask={onOpenTask} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Задачи по делу (61)')).toBeTruthy();
    await screen.findByText('Строка задачи 50');
    expect(screen.getByRole('table', { name: 'Задачи дела' }).querySelectorAll('tbody tr')).toHaveLength(50);
    expect(screen.queryByText('Строка задачи 61')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница задач' }));
    const open = await screen.findByRole('button', { name: 'Открыть задачу: Строка задачи 61' });
    expect(screen.getByText('Показано 11 из 61')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Задачи дела' }).querySelectorAll('tbody tr')).toHaveLength(11);
    fireEvent.click(open);
    expect(onOpenTask).toHaveBeenCalledExactlyOnceWith(61);
    expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(2);
    expect(apiService.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({ clientCaseId: 15, status: 'active', page: 2, pageSize: 50 }), { signal: expect.any(AbortSignal) });
    expect(apiService.getTaskJournalSummary).toHaveBeenCalledTimes(1);
  });

  it('PAY-24 pages: finds overdue and cancelled tasks beyond the first unfiltered page', async () => {
    mockCaseTaskServer([
      ...Array.from({ length: 50 }, (_, index) => createTask({ id: index + 1, title: `Будущая ${index + 1}`, status: 'new', dueAt: '2100-01-01T10:00:00Z' })),
      createTask({ id: 51, title: 'Просроченная за пределом страницы', status: 'inProgress', dueAt: '2020-01-01T10:00:00Z' }),
      createTask({ id: 52, title: 'Выполненная за пределом страницы', status: 'done' }),
      createTask({ id: 53, title: 'Отменённая за пределом страницы', status: 'cancelled' }),
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Будущая 50');
    expect(screen.queryByText('Просроченная за пределом страницы')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Просроченные · 1' }));
    await screen.findByText('Просроченная за пределом страницы');
    const overdueRow = screen.getByText('Просроченная за пределом страницы').closest('tr')!;
    expect(within(overdueRow).getByText('Просрочена')).toBeTruthy();
    expect(within(overdueRow).getByText('В работе')).toBeTruthy();
    expect(screen.getByText('Показано 1 из 1')).toBeTruthy();
    expect(apiService.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'overdue', page: 1 }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Закрытые · 2' }));
    await screen.findByText('Отменённая за пределом страницы');
    expect(within(screen.getByRole('table', { name: 'Задачи дела' })).queryByText('Просрочена')).toBeNull();
    expect(screen.getByText('Выполненная за пределом страницы')).toBeTruthy();
    expect(screen.getByText('Показано 2 из 2')).toBeTruthy();
    expect(apiService.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed', page: 1 }), expect.anything());
    expect(screen.getByRole('button', { name: 'Все · 53' })).toBeTruthy();
  });

  it('PAY-24 pages: reports a failed page without a false empty result and retries', async () => {
    vi.mocked(apiService.getTaskJournalItems).mockRejectedValueOnce(new Error('Unavailable'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Не удалось загрузить задачи дела.');
    expect(screen.queryByText('По выбранному фильтру задач нет.')).toBeNull();
    expect(screen.queryByText(/Показано 0 из/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку задач' }));
    await screen.findByText('Проверить движение по делу');
    expect(screen.queryByText('Не удалось загрузить задачи дела.')).toBeNull();
  });

  it('PAY-24 pages: keeps loaded rows when counters fail and does not invent zero counters', async () => {
    vi.mocked(apiService.getTaskJournalSummary).mockRejectedValueOnce(new Error('Summary unavailable'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Проверить движение по делу');
    await screen.findByText('Не удалось получить счётчики задач.');
    expect(screen.getByRole('button', { name: 'Все · —' })).toBeTruthy();
    expect(screen.queryByText('Задачи по делу (0)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку счётчиков' }));
    await screen.findByText('Задачи по делу (1)');
  });

  it('PAY-24 pages: retains filters during loading and discards a late response after changing filter', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>) => void;
    const old = new Promise<Awaited<ReturnType<typeof apiService.getTaskJournalItems>>>((resolve) => { finish = resolve; });
    vi.mocked(apiService.getTaskJournalItems).mockImplementation(async (query) => query?.status === 'active'
      ? old : { items: [createTask({ id: 302, title: 'Новый результат фильтра', dueAt: '2020-01-01T10:00:00Z' })], total: 1, page: 1, pageSize: 50 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await waitFor(() => expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getTaskJournalItems).mock.calls[0][1]!.signal!;
    expect(screen.getByRole('button', { name: /Просроченные ·/u })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Просроченные ·/u }));
    await screen.findByText('Новый результат фильтра');
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ items: [createTask({ id: 301, title: 'Устаревшая строка' })], total: 1, page: 1, pageSize: 50 }));
    expect(screen.queryByText('Устаревшая строка')).toBeNull();
    expect(screen.getByRole('button', { name: /Просроченные ·/u }).getAttribute('aria-pressed')).toBe('true');
  });

  it('PAY-24 pages: aborts the old case read before exposing rows from the new case', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>) => void;
    const old = new Promise<Awaited<ReturnType<typeof apiService.getTaskJournalItems>>>((resolve) => { finish = resolve; });
    vi.mocked(apiService.getCaseV2).mockImplementation(async (id) => createCase({ id, title: id === 15 ? 'Первое дело' : 'Второе дело' }));
    vi.mocked(apiService.getTaskJournalItems).mockImplementation(async (query) => query?.clientCaseId === 15
      ? old : { items: [createTask({ id: 602, title: 'Строка второго дела', clientCaseId: 16 })], total: 1, page: 1, pageSize: 50 });
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Первое дело');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await waitFor(() => expect(apiService.getTaskJournalItems).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(apiService.getTaskJournalItems).mock.calls[0][1]!.signal!;
    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} />);
    await screen.findByText('Второе дело');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Строка второго дела');
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ items: [createTask({ id: 601, title: 'Строка прежнего дела' })], total: 1, page: 1, pageSize: 50 }));
    expect(screen.queryByText('Строка прежнего дела')).toBeNull();
    expect(apiService.getTaskJournalItems).toHaveBeenLastCalledWith(expect.objectContaining({ clientCaseId: 16 }), expect.anything());
  });

  it('PAY-24 pages: hides the previous task scope immediately when access narrows', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof apiService.getTaskJournalItems>>>(resolve => { finish = resolve; });
    vi.mocked(apiService.getTaskJournalItems)
      .mockResolvedValueOnce({ items: [createTask({ id: 701, title: 'Задача прежней области' })], total: 1, page: 1, pageSize: 50 })
      .mockReturnValueOnce(pending);
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} taskAccessKey="all" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Задача прежней области');
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} taskAccessKey="own" />);
    expect(screen.queryByText('Задача прежней области')).toBeNull();
    await act(async () => finish({ items: [createTask({ id: 702, title: 'Разрешённая задача' })], total: 1, page: 1, pageSize: 50 }));
    expect(await screen.findByText('Разрешённая задача')).toBeTruthy();
  });

  it('hides task sources from the old access scope in document uploads', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof apiService.getTaskJournalItems>>>(resolve => { finish = resolve; });
    vi.mocked(apiService.getTaskJournalItems)
      .mockResolvedValueOnce({ items: [createTask({ id: 711, title: 'Старый источник' })], total: 1, page: 1, pageSize: 50 })
      .mockReturnValueOnce(pending);
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit taskAccessKey="all" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    fireEvent.change(await screen.findByLabelText('Источник документа'), { target: { value: 'task' } });
    await screen.findByRole('option', { name: 'Старый источник', hidden: true });
    fireEvent.change(screen.getByLabelText('Объект документа'), { target: { value: '711' } });
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit taskAccessKey="own" />);
    expect(screen.queryByRole('option', { name: 'Старый источник', hidden: true })).toBeNull();
    await act(async () => finish({ items: [createTask({ id: 712, title: 'Доступный источник' })], total: 1, page: 1, pageSize: 50 }));
    fireEvent.change(await screen.findByLabelText('Источник документа'), { target: { value: 'task' } });
    expect(await screen.findByRole('option', { name: 'Доступный источник', hidden: true })).toBeTruthy();
    expect((screen.getByLabelText('Объект документа') as HTMLSelectElement).value).not.toBe('711');
  });

  it('PAY-24 pages: preserves a selected document source and upload draft across task pages', async () => {
    mockCaseTaskServer(Array.from({ length: 61 }, (_, index) => createTask({ id: index + 1, title: `Источник ${index + 1}`, status: 'new', dueAt: '2100-01-01T10:00:00Z' })));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    const file = new File(['synthetic'], 'source.pdf', { type: 'application/pdf' });
    fireEvent.change(await screen.findByLabelText('Файл документа'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Тип документа'), { target: { value: 'Несохранённый тип' } });
    fireEvent.change(screen.getByLabelText('Источник документа'), { target: { value: 'task' } });
    await screen.findByRole('option', { name: 'Источник 11', hidden: true });
    fireEvent.change(screen.getByLabelText('Объект документа'), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await screen.findByText('Источник 50');
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница задач' }));
    await screen.findByText('Источник 61');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect((await screen.findByLabelText('Объект документа') as HTMLSelectElement).value).toBe('11');
    expect((screen.getByLabelText('Тип документа') as HTMLInputElement).value).toBe('Несохранённый тип');
    fireEvent.click(screen.getByRole('button', { name: /^Загрузить$/u }));
    await waitFor(() => expect(apiService.uploadCaseDocument).toHaveBeenCalledWith(15, file, expect.objectContaining({ documentType: 'Несохранённый тип', documentKey: expect.stringContaining('task-11-') })));
  });

  it('filters case tasks and creates a task from the tasks tab', async () => {
    mockCaseTaskServer([
        createTask({ id: 101, title: 'Будущая задача', status: 'inProgress', dueAt: '2100-01-01T10:00:00Z' }),
        createTask({ id: 102, title: 'Просроченная задача', status: 'inProgress', dueAt: '2020-01-01T10:00:00Z' }),
        createTask({ id: 103, title: 'Закрытая задача', status: 'done', dueAt: '2026-05-01T10:00:00Z' }),
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Будущая задача')).toBeTruthy();
    expect(await screen.findByText('Просроченная задача')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Просроченные/u }));
    expect(screen.queryByText('Будущая задача')).toBeNull();
    expect(await screen.findByText('Просроченная задача')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Закрытые/u }));
    expect(await screen.findByText('Закрытая задача')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Создать$/u }));
    await waitFor(() => {
      expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: 15,
        clientId: 12,
      }));
      expect(apiService.createTaskJournalCaseAutomationTask).not.toHaveBeenCalled();
    });
  });

  it('case navigation: applies and consumes a document target while preserving the current employee filters', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'overview', taskFilter: 'overdue' }));
    window.sessionStorage.setItem('pp.case-detail.15.view.v1', JSON.stringify({ activeTab: 'conversation' }));
    const applied = vi.fn();
    function NavigationHarness({ accessKey = 'first' }: { accessKey?: string }) {
      const [navigation, setNavigation] = useState<CaseDetailNavigation | undefined>({ tab: 'documents' });
      return <CaseDetailPage caseId={15} onBack={vi.fn()} caseAccessKey={accessKey} navigation={navigation}
        onNavigationApplied={target => { applied(target); setNavigation(undefined); }} />;
    }
    const view = render(<NavigationHarness />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('documents'));
    expect(apiService.getCaseDocuments).toHaveBeenCalled();
    expect(applied).toHaveBeenCalledTimes(1);
    expect(applied).toHaveBeenCalledWith({ tab: 'documents' });
    expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).taskFilter).toBe('overdue');
    expect(window.sessionStorage.getItem('pp.case-detail.15.view.v1')).toBe(JSON.stringify({ activeTab: 'conversation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('tasks'));
    view.rerender(<NavigationHarness accessKey="second" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('tasks');
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it.each(['tasks', 'finance'] as const)('case navigation: consumes a forbidden %s target without opening its data', async tab => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const applied = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab }} onNavigationApplied={applied}
      canViewTasks={false} canViewFinance={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(applied).toHaveBeenCalledWith({ tab }));
    expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('overview');
    expect(screen.queryByRole('button', { name: tab === 'tasks' ? 'Задачи' : 'Финансы' })).toBeNull();
    expect(apiService.getTaskJournalItems).not.toHaveBeenCalled();
    expect(apiService.getCaseFinance).not.toHaveBeenCalled();
  });

  it('court monitoring: shows the case switch above the saved links and updates the pause warning', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const url = 'https://court.test/case-15';
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtUrl: url, courtSyncMonitoringEnabled: true }));
    vi.mocked(apiService.getCourtMonitoringStatus).mockImplementation(async () => ({
      caseId: 15, canManage: true, monitoringEnabled: !vi.mocked(apiService.setCourtSyncMonitoring).mock.calls.length, sourceState: 'ready',
      lastAttemptAt: null, lastSuccessAt: null, failureStartedAt: null, hasError: false,
      myNotifications24Hours: 0, myErrorNotifications24Hours: 0,
      scheduler: { state: 'scheduled', intervalMinutes: 60, batchSize: 10, nextBatchAt: '2026-12-12T09:00:00Z', runningSince: null },
    }));
    vi.mocked(apiService.setCourtSyncMonitoring).mockResolvedValue({ caseId: 15, monitoringEnabled: false });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'court', courtOverview: true }} />);
    const control = await screen.findByRole('switch', { name: 'Автообновление этого дела' });
    const links = await screen.findByRole('region', { name: 'Ссылки на судебные источники' });
    expect(control.compareDocumentPosition(links) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect((control as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(control);
    await screen.findByText(/Мониторинг отключён/);
    expect(apiService.setCourtSyncMonitoring).toHaveBeenCalledWith(15, false, url);
    expect(apiService.runCaseCourtSync).not.toHaveBeenCalled();
  });

  it('case navigation follow-up: opens a requested court overview on the current case without repeating its main read', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const applied = vi.fn();
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'documents' }} onNavigationApplied={applied} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} onNavigationApplied={applied} />);
    const reads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    const courtTarget: CaseDetailNavigation = { tab: 'court', courtOverview: true };
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={courtTarget} onNavigationApplied={applied} />);
    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
    expect(applied).toHaveBeenLastCalledWith(courtTarget);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(reads);
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('case navigation follow-up: a repeated document target reopens the tab after the employee changes tabs', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const applied = vi.fn();
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'documents' }} onNavigationApplied={applied} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} onNavigationApplied={applied} />);
    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('participants'));
    const repeatedTarget: CaseDetailNavigation = { tab: 'documents' };
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={repeatedTarget} onNavigationApplied={applied} />);
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('documents'));
    expect(applied).toHaveBeenLastCalledWith(repeatedTarget);
    expect(applied).toHaveBeenCalledTimes(2);
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('case navigation court preference: keeps the saved court overview when a document target does not change it', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: true }));
    const applied = vi.fn();
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'documents' }} onNavigationApplied={applied} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!);
    expect(saved.activeTab).toBe('documents');
    expect(saved.courtOverview).toBe(true);
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} onNavigationApplied={applied} />);
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
  });

  it('restores the last opened tab and task filter for the case card', async () => {
    mockCaseTaskServer([
        createTask({ id: 101, title: 'Будущая задача', status: 'inProgress', dueAt: '2100-01-01T10:00:00Z' }),
        createTask({ id: 102, title: 'Просроченная задача', status: 'inProgress', dueAt: '2020-01-01T10:00:00Z' }),
    ]);

    const firstRender = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Задачи' }));
    expect(await screen.findByText('Будущая задача')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Просроченные/u }));
    expect(screen.queryByText('Будущая задача')).toBeNull();
    expect(await screen.findByText('Просроченная задача')).toBeTruthy();
    firstRender.unmount();

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Просроченная задача')).toBeTruthy();
    expect(screen.queryByText('Будущая задача')).toBeNull();
  });

  it('keeps participant URLs intact in the case feed without unmasking standalone IDs', async () => {
    const url = 'https://example.test/items/@[8]';
    const taskMessage = {
      id: 17, taskId: 42, taskTitle: 'Проверить акт', createdAt: '2026-05-18T11:00:00Z',
      text: `${url} затем @[8] https://example.test/hidden/@[999]`,
      attachments: [], mentions: [], linkParticipantIds: [8],
    };
    vi.mocked(apiService.getCaseConversationFeed).mockResolvedValueOnce({ items: [{ id: 17, taskMessage }] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    const link = await screen.findByRole('link', { name: url });
    expect(link.getAttribute('href')).toBe(url);
    const body = link.closest('[data-conversation-body]')!;
    expect(body.innerHTML).not.toContain('999');
    expect(body.textContent?.match(/@участник/g)).toHaveLength(2);
  });

  it('shows a single chronological feed without merging messages that share a numeric ID', async () => {
    const taskMessage = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Ответ по задаче', createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    const caseMessage = { id: 17, clientCaseId: 15, text: 'Решение по делу', occurredAt: '2026-05-18T10:00:00Z', kind: 'message' };
    vi.mocked(apiService.getCaseConversationFeed)
      .mockResolvedValueOnce({ items: [{ id: 17, taskMessage }, { id: 17, caseMessage }], nextBefore: 'older' })
      .mockResolvedValueOnce({ items: [{ id: 2, caseMessage: { ...caseMessage, id: 2, text: 'Раннее сообщение' } }], nextBefore: 'oldest' })
      .mockRejectedValueOnce(new ApiHttpFailure(409, 'Переписка изменилась'))
      .mockResolvedValueOnce({ items: [{ id: 17, caseMessage }] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    await screen.findByText(taskMessage.text);
    const feed = screen.getByRole('region', { name: 'Вся переписка' });
    expect(Array.from(feed.querySelectorAll('[data-conversation-body]')).map((row) => row.textContent)).toEqual([taskMessage.text, caseMessage.text]);
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText('Раннее сообщение');
    expect(apiService.getCaseConversationFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: 'older' }));
    expect(screen.getByText(caseMessage.text)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText('Переписка изменилась. Загрузите её с начала.');
    expect(screen.queryByText(taskMessage.text)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByText(caseMessage.text);
    expect(apiService.getCaseConversationFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: undefined }));
  });

  it('retries the same older page after a transient conversation error and clears the feed on denied access', async () => {
    const newest = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Последний ответ', createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    const earlier = { ...newest, id: 15, text: 'Ответ на предыдущей странице' };
    const load = vi.mocked(apiService.getCaseConversationFeed);
    load.mockResolvedValueOnce({ items: [{ id: newest.id, taskMessage: newest }], nextBefore: 'older' })
      .mockRejectedValueOnce(new ApiHttpFailure(503, 'Сервис временно недоступен'))
      .mockResolvedValueOnce({ items: [{ id: earlier.id, taskMessage: earlier }], nextBefore: 'oldest' })
      .mockRejectedValueOnce(new ApiHttpFailure(403, 'Доступ закрыт'));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    const initialMessage = await screen.findByText(newest.text);
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText('Не удалось загрузить более ранние сообщения.');
    expect(screen.getByText(newest.text)).toBe(initialMessage);
    expect(screen.queryByText(earlier.text)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    await screen.findByText(earlier.text);
    expect(load).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: 'older' }));
    expect(screen.getByText(newest.text)).toBe(initialMessage);

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText('Не удалось загрузить переписку.');
    expect(load).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: 'oldest' }));
    expect(screen.queryByText(newest.text)).toBeNull();
    expect(screen.queryByText(earlier.text)).toBeNull();
  });

  it('MSG-01 opens task conversation on demand, opens the source task and loads an older page', async () => {
    const message = { id: 53, taskId: 17, taskTitle: 'Подготовить заявление', createdAt: '2026-05-18T11:00:00Z', text: 'Последнее сообщение задачи', attachments: [] };
    vi.mocked(apiService.getCaseTaskConversation)
      .mockResolvedValueOnce({ items: [message], nextBeforeId: 53 })
      .mockResolvedValueOnce({ items: [{ ...message, id: 15, text: 'Более раннее сообщение задачи' }] });
    const onOpenTask = vi.fn();
    const onOpenTaskChat = vi.fn();
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} onOpenTask={onOpenTask} onOpenTaskChat={onOpenTaskChat} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    await screen.findByText('Проверить документы перед заседанием.');
    expect(apiService.getCaseTaskConversation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'По задачам' }));
    expect(await screen.findByText(message.text)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: message.taskTitle }));
    expect(onOpenTask).toHaveBeenCalledWith(17, expect.objectContaining({
      source: 'tasks', messageId: message.id, pageCount: 1,
    }));
    fireEvent.click(screen.getByRole('button', { name: `Открыть чат задачи «${message.taskTitle}»` }));
    expect(onOpenTaskChat).toHaveBeenCalledExactlyOnceWith(17, expect.objectContaining({
      source: 'tasks', messageId: message.id, pageCount: 1,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить более ранние сообщения' }));
    expect(await screen.findByText('Более раннее сообщение задачи')).toBeTruthy();
    expect(screen.getByText(message.text)).toBeTruthy();
    expect(apiService.getCaseTaskConversation).toHaveBeenLastCalledWith(15, expect.objectContaining({ beforeId: 53 }));
    fireEvent.click(screen.getByRole('button', { name: 'По делу' }));
    expect(screen.queryByText(message.text)).toBeNull();
    expect(await screen.findByText('Проверить документы перед заседанием.')).toBeTruthy();
  });

  it.each(['task', 'chat'])('MSG-01 returns from the %s to an older case message and restores the search draft', async destination => {
    const taskMessage = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Ответ по задаче',
      createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    const messagePage = { items: [{ id: 17, taskMessage }] };
    const load = vi.mocked(apiService.getCaseConversationFeed);
    load.mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [], nextBefore: 'previous-cursor' })
      .mockResolvedValueOnce(messagePage)
      .mockResolvedValueOnce({ items: [], nextBefore: 'fresh-cursor' })
      .mockResolvedValueOnce(messagePage);
    const props = { caseId: 15, onBack: vi.fn(), onOpenTask: vi.fn(), onOpenTaskChat: vi.fn() };
    const page = render(<CaseDetailPage {...props} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    await screen.findByText('Пока нет доступных сообщений.');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'акт' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText(taskMessage.text);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  черновик поиска  ' } });
    fireEvent.click(screen.getByRole('button', { name: destination === 'task' ? 'Проверить акт' : 'Открыть чат задачи «Проверить акт»' }));
    const opened = destination === 'task' ? props.onOpenTask : props.onOpenTaskChat;
    const position = opened.mock.calls[0][1];
    expect(opened).toHaveBeenCalledExactlyOnceWith(42, expect.objectContaining({
      source: 'all', messageId: 17, pageCount: 2, filters: expect.objectContaining({ search: 'акт' }),
      searchDraft: expect.objectContaining({ searchInput: '  черновик поиска  ' }),
    }));
    page.unmount();
    render(<CaseDetailPage {...props} navigation={{ tab: 'conversation', conversationPosition: position }} />);
    const returned = await screen.findByText(taskMessage.text);
    expect(screen.getByRole('button', { name: 'Все сообщения' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '  черновик поиска  ');
    expect(load).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: 'fresh-cursor', search: 'акт' }));
    await waitFor(() => expect(document.activeElement).toBe(returned.closest('article')));
  });

  it.each(['поиск', 'композер'])('MSG-01 preserves focus in %s while the return message loads', async control => {
    const taskMessage = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Сообщение из карточки задачи',
      createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    let resolvePage!: (page: Awaited<ReturnType<typeof apiService.getCaseConversationFeed>>) => void;
    vi.mocked(apiService.getCaseConversationFeed).mockImplementationOnce(() => new Promise(resolve => { resolvePage = resolve; }));
    const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    try {
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'conversation',
        conversationPosition: { source: 'all', messageId: 17, pageCount: 1, filters: {} },
      }} />);
      const input = control === 'поиск' ? await screen.findByRole('searchbox', { name: /название задачи/ })
        : await screen.findByLabelText('Сообщение во внутреннюю переписку дела');
      await waitFor(() => expect(apiService.getCaseConversationFeed).toHaveBeenCalled());
      input.focus();
      fireEvent.change(input, { target: { value: 'Новый ввод' } });
      await act(async () => resolvePage({ items: [{ id: 17, taskMessage }] }));
      const returned = await screen.findByText(taskMessage.text);
      expect(document.activeElement).toBe(input);
      expect(input).toHaveProperty('value', 'Новый ввод');
      expect(scroll.mock.contexts).not.toContain(returned.closest('article'));
    } finally {
      if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it.each([409, 503] as const)('MSG-01 restores the return position after a page fails with %s', async status => {
    const taskMessage = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Ответ после обновления',
      createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    const load = vi.mocked(apiService.getCaseConversationFeed);
    load.mockResolvedValueOnce({ items: [], nextBefore: 'first-cursor' })
      .mockRejectedValueOnce(new ApiHttpFailure(status, 'Переписка временно недоступна'))
      .mockResolvedValueOnce({ items: [], nextBefore: 'next-cursor' })
      .mockResolvedValueOnce({ items: [{ id: 17, taskMessage }] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'conversation',
      conversationPosition: { source: 'all', messageId: 17, pageCount: 2, filters: { search: 'акт' } },
    }} />);
    if (status === 503) {
      const retry = await screen.findByRole('button', { name: 'Повторить загрузку' });
      expect(load).toHaveBeenCalledTimes(2);
      fireEvent.click(retry);
    }
    const returned = await screen.findByText(taskMessage.text);
    expect(load.mock.calls.map(([, options]) => options.before)).toEqual([undefined, 'first-cursor', undefined, 'next-cursor']);
    expect(load.mock.calls.every(([, options]) => options.search === 'акт')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(returned.closest('article')));
  });

  it.each(['resume return', 'replace return'] as const)('MSG-01 keeps the current conversation intent during a reconnect (%s)', async scenario => {
    const message = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Исходное сообщение из задачи',
      createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    const newer = { ...message, id: 18, text: 'Сообщение по новому запросу' };
    const load = vi.mocked(apiService.getCaseConversationFeed);
    let completeOldPage!: (page: Awaited<ReturnType<typeof apiService.getCaseConversationFeed>>) => void;
    load.mockResolvedValueOnce({ items: [], nextBefore: 'old-cursor' })
      .mockImplementationOnce(() => new Promise(resolve => { completeOldPage = resolve; }));
    const onNavigationApplied = vi.fn();
    const props = { caseId: 15, onBack: vi.fn(), onNavigationApplied };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} navigation={{ tab: 'conversation',
      conversationPosition: { source: 'all', messageId: 17, pageCount: 2, filters: { search: 'акт' },
        searchDraft: { searchInput: 'Прежний черновик', taskNumber: '', fromDate: '', toDate: '' } },
    }} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(onNavigationApplied).toHaveBeenCalledOnce();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={0} />);
    const oldSignal = load.mock.calls[1][1].signal!;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Новый ввод' } });

    if (scenario === 'replace return') {
      load.mockResolvedValue({ items: [{ id: 18, taskMessage: newer }] });
      fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
      await screen.findByText(newer.text);
    } else {
      load.mockResolvedValueOnce({ items: [], nextBefore: 'new-cursor' })
        .mockResolvedValueOnce({ items: [{ id: 17, taskMessage: message }] });
    }

    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    const expected = scenario === 'resume return' ? message : newer;
    const shown = await screen.findByText(expected.text);
    expect(oldSignal.aborted).toBe(true);
    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'Новый ввод');
    expect(load.mock.calls.slice(2).map(([, options]) => [options.before, options.search])).toEqual(scenario === 'resume return'
      ? [[undefined, 'акт'], ['new-cursor', 'акт']]
      : [[undefined, 'Новый ввод'], [undefined, 'Новый ввод']]);
    await act(async () => completeOldPage({ items: [{ id: 19, taskMessage: { ...message, id: 19, text: 'Устаревший ответ' } }] }));
    expect(screen.queryByText('Устаревший ответ')).toBeNull();
    if (scenario === 'resume return') await waitFor(() => expect(document.activeElement).toBe(shown.closest('article')));
  });

  it('MSG-01 shows fresh history when the message from the return position is no longer available', async () => {
    const message = { id: 7, taskId: 42, taskTitle: 'Проверить акт', createdAt: '2026-05-18T11:00:00Z',
      text: 'Доступное сообщение', attachments: [] };
    vi.mocked(apiService.getCaseTaskConversation).mockResolvedValueOnce({ items: [message] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} navigation={{ tab: 'conversation',
      conversationPosition: { source: 'tasks', messageId: 17, pageCount: 2, filters: {} },
    }} />);
    expect(await screen.findByText('Доступное сообщение')).toBeTruthy();
    expect(screen.getByText('Не удалось вернуться к сообщению. Показана доступная переписка по текущему фильтру.')).toBeTruthy();
    expect(apiService.getCaseTaskConversation).toHaveBeenCalledOnce();
  });

  it('MSG-01 forgets pending message and draft when task access is revoked and restored', async () => {
    const load = vi.mocked(apiService.getCaseTaskConversation);
    let finish!: (page: Awaited<ReturnType<typeof apiService.getCaseTaskConversation>>) => void;
    load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const props = { caseId: 15, onBack: vi.fn(), onOpenTaskChat: vi.fn() };
    const view = render(<CaseDetailPage {...props} navigation={{ tab: 'conversation', conversationPosition: {
      source: 'tasks', messageId: 13, pageCount: 1, filters: { search: 'Уточнить дату' },
      searchDraft: { searchInput: 'Черновик поиска', taskNumber: '', fromDate: '', toDate: '' },
    } }} />);
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'Черновик поиска');
    view.rerender(<CaseDetailPage {...props} canViewTasks={false} />);
    await screen.findByText('Проверить документы перед заседанием.');
    expect(screen.queryByRole('group', { name: 'Источник переписки' })).toBeNull();
    expect(load.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => finish({ items: [{ id: 13, taskId: 42, taskTitle: 'Проверить акт', text: 'Старый ответ',
      createdAt: '2026-05-18T11:00:00Z', attachments: [] }] }));
    view.rerender(<CaseDetailPage {...props} canViewTasks />);
    fireEvent.click(await screen.findByRole('button', { name: 'По задачам' }));
    await screen.findByText('Пока нет доступных сообщений.');
    expect(screen.queryByText('Старый ответ')).toBeNull();
    expect(screen.getByRole('searchbox')).toHaveProperty('value', '');
    expect(load).toHaveBeenLastCalledWith(15, expect.objectContaining({ search: undefined }));
  });

  it('finds task conversations by title from the common feed and narrows them to one task', async () => {
    const taskMessage = { id: 17, taskId: 42, taskTitle: 'Проверить акт', text: 'Согласен, можно отправлять', createdAt: '2026-05-18T11:00:00Z', attachments: [] };
    vi.mocked(apiService.getCaseConversationFeed).mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [{ id: 17, taskMessage }] });
    vi.mocked(apiService.getCaseTaskConversation).mockResolvedValueOnce({ items: [taskMessage] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    await screen.findByText('Пока нет доступных сообщений.');
    fireEvent.change(screen.getByRole('searchbox', { name: /название задачи/ }), { target: { value: ' Проверить акт ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    await screen.findByText(taskMessage.text);
    expect(apiService.getCaseConversationFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({
      search: 'Проверить акт', before: undefined,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Только сообщения задачи «Проверить акт»' }));
    await screen.findByText(taskMessage.text);
    expect(apiService.getCaseTaskConversation).toHaveBeenLastCalledWith(15, expect.objectContaining({
      search: 'Проверить акт', taskId: 42, beforeId: undefined,
    }));
    const numberField = screen.getByRole('textbox', { name: 'Номер задачи' });
    expect(numberField).toHaveProperty('value', '42');
    const taskFeed = vi.mocked(apiService.getCaseTaskConversation);
    fireEvent.change(numberField, { target: { value: '2147483648' } });
    expect(screen.getByRole('button', { name: 'Найти' })).toHaveProperty('disabled', true);
    expect(taskFeed).toHaveBeenCalledTimes(1);

    const secondTaskMessage = { ...taskMessage, id: 18, taskId: 84, taskTitle: 'Проверить акт повторно', text: 'Сообщение другой задачи' };
    taskFeed.mockResolvedValueOnce({ items: [secondTaskMessage] });
    fireEvent.change(numberField, { target: { value: '84' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    expect(await screen.findByText(secondTaskMessage.text)).toBeTruthy();
    expect(screen.queryByText(taskMessage.text)).toBeNull();
    expect(taskFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({ search: 'Проверить акт', taskId: 84, beforeId: undefined }));

    taskFeed.mockResolvedValueOnce({ items: [secondTaskMessage] });
    fireEvent.click(screen.getByRole('button', { name: 'По задачам' }));
    expect(await screen.findByText(secondTaskMessage.text)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Номер задачи' })).toHaveProperty('value', '84');
    expect(screen.getByRole('searchbox')).toHaveProperty('value', ' Проверить акт ');
    expect(taskFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({ search: 'Проверить акт', taskId: 84, beforeId: undefined }));
    taskFeed.mockResolvedValueOnce({ items: [secondTaskMessage] });
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    expect(await screen.findByText(secondTaskMessage.text)).toBeTruthy();

    vi.mocked(apiService.getCaseConversationFeed).mockResolvedValueOnce({ items: [{ id: 17, taskMessage }] });
    fireEvent.click(screen.getByRole('button', { name: 'Показать всю переписку' }));
    expect(await screen.findByText(taskMessage.text)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Номер задачи' })).toHaveProperty('value', '');
  });

  it('validates the conversation period and keeps it when opening the older page', async () => {
    const feed = vi.mocked(apiService.getCaseConversationFeed);
    feed.mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [], nextBefore: 'older-in-period' })
      .mockResolvedValueOnce({ items: [] });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    await screen.findByText('Пока нет доступных сообщений.');
    fireEvent.change(screen.getByLabelText('С даты'), { target: { value: '2026-05-20' } });
    fireEvent.change(screen.getByLabelText('По дату'), { target: { value: '2026-05-19' } });
    expect(screen.getByRole('button', { name: 'Найти' })).toHaveProperty('disabled', true);
    expect(feed).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('По дату'), { target: { value: '2026-05-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await waitFor(() => expect(feed).toHaveBeenLastCalledWith(15, expect.objectContaining({
      fromDate: '2026-05-20', toDate: '2026-05-20', before: 'older-in-period',
    })));
  });

  it('discards a pending task conversation after the case tab closes', async () => {
    let resolvePage!: (page: Awaited<ReturnType<typeof apiService.getCaseTaskConversation>>) => void;
    vi.mocked(apiService.getCaseTaskConversation).mockReturnValueOnce(new Promise((resolve) => { resolvePage = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.click(screen.getByRole('button', { name: 'По задачам' }));
    await waitFor(() => expect(apiService.getCaseTaskConversation).toHaveBeenCalledOnce());
    const signal = vi.mocked(apiService.getCaseTaskConversation).mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByRole('button', { name: 'По делу' }));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolvePage({ items: [{ id: 55, taskId: 17, taskTitle: 'Старая задача', createdAt: '2026-05-18T11:00:00Z', text: 'Запоздалое сообщение', attachments: [] }] }));
    expect(screen.queryByText('Запоздалое сообщение')).toBeNull();
  });

  it('sends a case message from the combined feed and refreshes from the first page', async () => {
    const entry = { id: 19, clientCaseId: 15, text: 'Общий ответ по делу', occurredAt: '2026-05-18T11:00:00Z', kind: 'message' };
    vi.mocked(apiService.getCaseConversationFeed)
      .mockResolvedValueOnce({ items: [], nextBefore: 'older' })
      .mockResolvedValueOnce({ items: [{ id: 4, caseMessage: { ...entry, id: 4, text: 'Прежняя страница' } }] })
      .mockResolvedValueOnce({ items: [{ id: entry.id, caseMessage: entry }] });
    vi.mocked(apiService.addCaseConversationEntry).mockResolvedValueOnce([entry]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    const draft = screen.getByLabelText('Сообщение во внутреннюю переписку дела');
    fireEvent.change(draft, { target: { value: entry.text } });
    fireEvent.click(screen.getByRole('button', { name: 'Все сообщения' }));
    expect(screen.getByLabelText('Сообщение во внутреннюю переписку дела')).toBe(draft);
    fireEvent.click(await screen.findByRole('button', { name: 'Загрузить более ранние сообщения' }));
    await screen.findByText('Прежняя страница');

    const file = new File(['акт'], 'Акт.txt');
    fireEvent.change(screen.getByLabelText('Файлы к сообщению'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));

    const feed = screen.getByRole('region', { name: 'Вся переписка' });
    expect(await within(feed).findByText(entry.text)).toBeTruthy();
    expect(within(feed).queryByText('Прежняя страница')).toBeNull();
    expect(apiService.addCaseConversationEntry).toHaveBeenCalledExactlyOnceWith(15, { text: entry.text, files: [file] });
    expect(apiService.getCaseConversationFeed).toHaveBeenLastCalledWith(15, expect.objectContaining({ before: undefined }));
    expect(draft).toHaveProperty('value', '');
  });

  it('keeps a sent message when an older case conversation read finishes later', async () => {
    let finishRead!: (entries: Awaited<ReturnType<typeof apiService.getCaseConversation>>) => void;
    vi.mocked(apiService.getCaseConversation).mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; }));
    vi.mocked(apiService.addCaseConversationEntry).mockResolvedValueOnce([
      { id: 2, clientCaseId: 15, text: 'Новое сообщение.', kind: 'message' },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    await waitFor(() => expect(apiService.getCaseConversation).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('Сообщение во внутреннюю переписку дела'), { target: { value: 'Новое сообщение.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }));
    expect(await screen.findByText('Новое сообщение.')).toBeTruthy();
    await act(async () => finishRead([{ id: 1, clientCaseId: 15, text: 'Устаревший ответ.', kind: 'message' }]));
    expect(screen.getByText('Новое сообщение.')).toBeTruthy();
    expect(screen.queryByText('Устаревший ответ.')).toBeNull();
  });

  it('shows and adds internal case conversation messages', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));

    expect(await screen.findByText('Проверить документы перед заседанием.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Сообщение во внутреннюю переписку дела'), {
      target: { value: 'Коллеги, срок подачи уточнен.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Отправить/u }));

    await waitFor(() => {
      expect(apiService.addCaseConversationEntry).toHaveBeenCalledWith(15, {
        text: 'Коллеги, срок подачи уточнен.',
      });
    });
    expect(await screen.findByText('Коллеги, срок подачи уточнен.')).toBeTruthy();
    expect(screen.getByText('Сообщение добавлено в переписку по делу.')).toBeTruthy();
  });

  it('adds files to internal case conversation messages', async () => {
    const file = new File(['scan body'], 'scan.pdf', { type: 'application/pdf' });
    vi.mocked(apiService.addCaseConversationEntry).mockResolvedValueOnce([
      {
        id: 2,
        clientCaseId: 15,
        occurredAt: '2026-05-18T11:00:00Z',
        text: 'Прикрепил скан заявления.',
        authorName: 'Кожеваткин Андрей Владимирович',
        kind: 'message',
        attachments: [
          {
            documentId: 19,
            fileName: 'scan.pdf',
            contentType: 'application/pdf',
            sizeBytes: file.size,
            uploadedByName: 'Кожеваткин Андрей Владимирович',
            uploadedAt: '2026-05-18T11:00:00Z',
          },
        ],
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.change(screen.getByLabelText('Сообщение во внутреннюю переписку дела'), {
      target: { value: 'Прикрепил скан заявления.' },
    });
    fireEvent.change(screen.getByLabelText('Файлы к сообщению'), {
      target: { files: [file] },
    });
    expect(screen.getByText('scan.pdf')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Отправить/u }));

    await waitFor(() => {
      expect(apiService.addCaseConversationEntry).toHaveBeenCalledWith(15, {
        text: 'Прикрепил скан заявления.',
        files: [file],
      });
    });
    expect(await screen.findByText('Прикрепил скан заявления.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Скачать вложение scan.pdf/u })).toBeTruthy();
  });

  it('shows an error when internal case conversation file upload fails', async () => {
    const file = new File(['large body'], 'large.pdf', { type: 'application/pdf' });
    vi.mocked(apiService.addCaseConversationEntry).mockRejectedValueOnce(new Error('Файл вложения не должен превышать 25 МБ.'));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));
    fireEvent.change(screen.getByLabelText('Сообщение во внутреннюю переписку дела'), {
      target: { value: 'Пробую отправить файл.' },
    });
    fireEvent.change(screen.getByLabelText('Файлы к сообщению'), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByRole('button', { name: /Отправить/u }));

    expect(await screen.findByText('Файл вложения не должен превышать 25 МБ.')).toBeTruthy();
    expect(screen.getByText('large.pdf')).toBeTruthy();
  });

  it('keeps internal case conversation read-only without edit access', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Переписка' }));

    expect(await screen.findByText('Проверить документы перед заседанием.')).toBeTruthy();
    expect(screen.getByText('Переписка доступна только для просмотра.')).toBeTruthy();
    expect(screen.queryByLabelText('Сообщение во внутреннюю переписку дела')).toBeNull();
    expect(screen.queryByRole('button', { name: /Отправить/u })).toBeNull();
  });

  it('updates status, stage, priority and responsible from the case card header', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(screen.getByLabelText('Статус дела'), { target: { value: 'OnHold' } });
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: 'Апелляция' } });
    fireEvent.change(screen.getByLabelText('Приоритет дела'), { target: { value: 'urgent' } });
    fireEvent.change(screen.getByLabelText('Ответственный по делу'), { target: { value: '8' } });
    fireEvent.click(screen.getByLabelText('Скрыть дело от исполнителя'));
    fireEvent.click(screen.getByRole('button', { name: /Сохранить/u }));

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith({
        ids: [15],
        status: 'OnHold',
        priority: 'urgent',
        stage: 'Апелляция',
        responsibleUserId: 8,
        isHiddenFromExecutor: true,
        inactivityRemindersEnabled: true,
        inactivityRemindersDisabledReason: '',
      });
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    });
  });

  it('saves the inactivity control exclusion reason from the new case card', async () => {
    dialogMock.prompt.mockResolvedValueOnce('Ожидаем решение клиента');
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByLabelText('Учитывать дело в автоконтроле'));

    expect(await screen.findByText('Ожидаем решение клиента')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Сохранить/u }));

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith(expect.objectContaining({
        ids: [15],
        inactivityRemindersEnabled: false,
        inactivityRemindersDisabledReason: 'Ожидаем решение клиента',
      }));
    });
  });

  it('offers an access request when the case is hidden or unavailable', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValueOnce(new Error('HTTP 403 Forbidden - Дело скрыто от исполнителя.'));
    dialogMock.prompt.mockResolvedValueOnce('Нужно проверить сроки');

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText(/Дело скрыто от исполнителя/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Запросить доступ/u }));

    await waitFor(() => {
      expect(apiService.requestCaseAccess).toHaveBeenCalledWith(15, { reason: 'Нужно проверить сроки' });
    });
    expect(await screen.findByText(/Запрос доступа отправлен/u)).toBeTruthy();
  });

  it('archives the case through the header action', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /Архив/u }));

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith({ ids: [15], status: 'Closed' });
    });
  });

  it('generates a case document template from the case card', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Документ$/u }));

    await waitFor(() => {
      expect(apiService.generateCaseDocumentTemplate).toHaveBeenCalledWith(15, {
        templateKey: 'case-summary',
        documentType: 'Карточка дела',
        status: 'Подготовлен',
      }, expect.any(AbortSignal));
      expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(1);
    });
  });

  it('generates a selected document template from the documents tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    fireEvent.change(await screen.findByLabelText('Шаблон документа дела'), { target: { value: 'claim' } });
    fireEvent.click(screen.getByRole('button', { name: /^Сформировать$/u }));

    await waitFor(() => {
      expect(apiService.generateCaseDocumentTemplate).toHaveBeenCalledWith(15, {
        templateKey: 'claim',
        documentType: 'Иск',
        status: 'Подготовлен',
      }, expect.any(AbortSignal));
    });
    expect(await screen.findByText('Документ по шаблону «Исковое заявление» сформирован.')).toBeTruthy();
  });

  it('releases template generation after a timeout and applies only an explicit retry', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const generate = await screen.findByRole<HTMLButtonElement>('button', { name: /^Сформировать$/u });
    await waitFor(() => expect(generate.disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Шаблон документа дела'), { target: { value: 'claim' } });
    const request = vi.mocked(apiService.generateCaseDocumentTemplate);
    let finish!: (result: ClientCaseDocument) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });

    fireEvent.click(generate);
    expect(generate.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(request.mock.calls[0][2]?.aborted).toBe(true);
    expect(generate.disabled).toBe(false);
    expect(screen.getByText(/Формирование документа не подтвердилось/)).toBeTruthy();
    expect(screen.getByLabelText('Шаблон документа дела')).toHaveProperty('value', 'claim');
    await act(async () => { finish(createCaseDocument()); });
    expect(screen.queryByText(/Исковое заявление» сформирован/)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    await act(async () => { fireEvent.click(generate); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Документ по шаблону «Исковое заявление» сформирован.')).toBeTruthy();
  });

  it('filters case documents by search, type, status and latest version', async () => {
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([
      {
        id: 7,
        clientCaseId: 15,
        documentKey: 'claim',
        version: 1,
        documentType: 'Заявление',
        status: 'Черновик',
        originalFileName: 'Иск v1.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 1024,
        uploadedByName: 'Администратор',
        uploadedAt: '2026-05-02T10:00:00Z',
        isLatestVersion: false,
      },
      {
        id: 8,
        clientCaseId: 15,
        documentKey: 'claim',
        version: 2,
        documentType: 'Заявление',
        status: 'Подписан',
        originalFileName: 'Иск v2.pdf',
        contentType: 'application/pdf',
        sizeBytes: 2048,
        uploadedByName: 'Юрист',
        uploadedAt: '2026-05-03T10:00:00Z',
        isLatestVersion: true,
      },
      {
        id: 9,
        clientCaseId: 15,
        documentKey: 'evidence',
        version: 1,
        documentType: 'Доказательство',
        status: 'Готово',
        originalFileName: 'Фото.jpg',
        contentType: 'image/jpeg',
        sizeBytes: 4096,
        uploadedByName: 'Администратор',
        uploadedAt: '2026-05-04T10:00:00Z',
        isLatestVersion: true,
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    expect(await screen.findByText('Иск v1.docx')).toBeTruthy();
    expect(screen.getByRole('row', { name: 'Документ Иск v2.pdf' })).toBeTruthy();
    expect(screen.getByText('Фото.jpg')).toBeTruthy();
    const oldDetails = await openDocumentDetails('Иск v1.docx');
    await openDocumentDetails('Иск v2.pdf');
    expect(screen.getAllByText('История версий: v1, v2 · последняя v2')).toHaveLength(2);
    expect(within(oldDetails).getByText('Не актуальная версия')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Только актуальные версии'));
    expect(screen.queryByText('Иск v1.docx')).toBeNull();
    expect(screen.getByRole('row', { name: 'Документ Иск v2.pdf' })).toBeTruthy();
    expect(screen.getByText('Фото.jpg')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Фильтр документов по типу'), { target: { value: 'Заявление' } });
    expect(screen.getByRole('row', { name: 'Документ Иск v2.pdf' })).toBeTruthy();
    expect(screen.queryByText('Фото.jpg')).toBeNull();

    fireEvent.change(screen.getByLabelText('Фильтр документов по статусу'), { target: { value: 'Подписан' } });
    expect(screen.getByRole('row', { name: 'Документ Иск v2.pdf' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Поиск документов дела'), { target: { value: 'фото' } });
    expect(screen.queryByText('Иск v2.pdf')).toBeNull();
    expect(screen.getByText('По текущим фильтрам документов нет.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Фильтр документов по типу'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Фильтр документов по статусу'), { target: { value: 'all' } });
    expect(screen.getByText('Фото.jpg')).toBeTruthy();
  });

  it('uploads a document file from the documents tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));

    const file = new File(['claim'], 'claim.pdf', { type: 'application/pdf' });
    fireEvent.change(await screen.findByLabelText('Файл документа'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Тип документа'), { target: { value: 'Иск' } });
    fireEvent.change(screen.getByLabelText('Статус документа'), { target: { value: 'Подготовлен' } });
    fireEvent.click(screen.getByRole('button', { name: /^Загрузить$/u }));

    await waitFor(() => {
      expect(apiService.uploadCaseDocument).toHaveBeenCalledWith(15, file, {
        documentType: 'Иск',
        status: 'Подготовлен',
      });
      expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('Документ «claim.pdf» загружен.')).toBeTruthy();
  });

  it.each(['document', 'version'] as const)('refreshes only documents without restarting pending reads after %s upload', async kind => {
    const signals: AbortSignal[] = [];
    let finishRead!: (value: Awaited<ReturnType<typeof apiService.getPendingCaseDocumentUploads>>) => void;
    vi.mocked(apiService.getPendingCaseDocumentUploads).mockImplementation((_id, _after, signal) => {
      signals.push(signal!);
      return signals.length === 1 ? Promise.resolve({ items: [], nextCursor: null })
        : new Promise(resolve => { finishRead = resolve; });
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await waitFor(() => expect(apiService.getPendingCaseDocumentUploads).toHaveBeenCalledTimes(1));
    const financeReads = vi.mocked(apiService.getCaseFinance).mock.calls.length;
    const courtReads = vi.mocked(apiService.getCaseCourtDirectory).mock.calls.length;
    const file = new File(['owned upload'], 'owned-upload.pdf', { type: 'application/pdf' });
    if (kind === 'version') {
      await openDocumentDetails();
      fireEvent.change(screen.getByLabelText('Загрузить новую версию документа Заявление.docx'), { target: { files: [file] } });
    } else {
      fireEvent.change(screen.getByLabelText('Файл документа'), { target: { files: [file] } });
      fireEvent.click(screen.getByRole('button', { name: /^Загрузить$/u }));
    }
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(2));
    await screen.findByText(kind === 'version' ? 'Новая версия документа «Заявление.docx» загружена.' : 'Документ «owned-upload.pdf» загружен.');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(1);
    expect(apiService.getCaseFinance).toHaveBeenCalledTimes(financeReads);
    expect(apiService.getCaseCourtDirectory).toHaveBeenCalledTimes(courtReads);
    expect(apiService.getPendingCaseDocumentUploads).toHaveBeenCalledTimes(2);
    expect(signals[1].aborted).toBe(false);
    await act(async () => { finishRead({ items: [], nextCursor: null }); });
    expect(screen.queryByText('Загрузка карточки дела...')).toBeNull();
  });

  it('uploads a new case document version from the documents tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();

    const file = new File(['claim-v2'], 'claim-v2.pdf', { type: 'application/pdf' });
    fireEvent.change(await screen.findByLabelText('Загрузить новую версию документа Заявление.docx'), { target: { files: [file] } });

    await waitFor(() => {
      expect(apiService.uploadCaseDocumentVersion).toHaveBeenCalledWith(7, file, {
        clientCaseId: 15,
        documentKey: 'claim',
        documentType: 'Заявление',
        status: 'Готово',
      });
      expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Новая версия документа «Заявление.docx» загружена.')).toBeTruthy();
    });
  });

  it('keeps a case document downloadable until the browser consumes its URL', async () => {
    const createObjectUrl = vi.fn(() => 'blob:case-document');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => clickSpy.mockRestore());

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Скачать документ Заявление.docx' }));

    await waitFor(() => {
      expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(15, 7, { signal: expect.any(AbortSignal) });
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Документ «Заявление.docx» подготовлен к скачиванию.')).toBeTruthy();
    });
    expect(revokeObjectUrl).not.toHaveBeenCalled();
    expect(window.document.querySelector('a[download]')).toBeNull();
    await waitFor(() => expect(revokeObjectUrl).toHaveBeenCalledWith('blob:case-document'), { timeout: 2000 });
  });

  it.each([
    { tab: 'Документы', label: 'Скачать документ Заявление.docx', preview: false },
    { tab: 'Документы', label: 'Предпросмотр документа Заявление.docx', preview: true },
    { tab: 'Переписка', label: 'Скачать вложение scan.pdf', preview: false },
  ])('releases $label after a stalled read', async ({ tab, label, preview }) => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:current-document');
    onTestFinished(() => { click.mockRestore(); createUrl.mockRestore(); vi.useRealTimers(); });
    const request = vi.mocked(apiService.downloadCaseDocument);
    const lateBlob = new Blob(['old']);
    const currentBlob = new Blob(['current'], { type: 'application/pdf' });
    request.mockResolvedValue({ blob: currentBlob, fileName: 'Исковое заявление.pdf' });
    let resolveLate!: (result: Awaited<ReturnType<typeof apiService.downloadCaseDocument>>) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { resolveLate = resolve; }));
    vi.mocked(apiService.getCaseConversation).mockResolvedValue([{
      id: 71, clientCaseId: 15, kind: 'message', text: 'Сообщение с вложением', occurredAt: '2026-11-04T00:00:00Z',
      attachments: [{ documentId: 7, fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 12 }],
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: tab }));
    if (tab === 'Документы') await openDocumentDetails();
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: label });
    vi.useFakeTimers();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(request).toHaveBeenCalledOnce();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(request.mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(screen.getByText(/Не удалось дождаться.*Повторите попытку/)).toBeTruthy();
    expect(button.disabled).toBe(false);

    await act(async () => {
      resolveLate({ blob: lateBlob, fileName: 'old.pdf' });
    });
    expect(createUrl.mock.calls.some(([blob]) => blob === lateBlob || blob === currentBlob)).toBe(false);
    const fileDownloads = () => click.mock.contexts.filter(anchor =>
      anchor instanceof HTMLAnchorElement && ['old.pdf', 'Исковое заявление.pdf'].includes(anchor.download),
    );
    expect(fileDownloads()).toHaveLength(0);
    expect(request).toHaveBeenCalledOnce();

    await act(async () => { fireEvent.click(button); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(createUrl.mock.calls.filter(([blob]) => blob === currentBlob)).toHaveLength(1);
    if (preview) expect(screen.getByTitle('Предпросмотр Исковое заявление.pdf')).toBeTruthy();
    else expect(fileDownloads()).toHaveLength(1);
  });

  it('opens a case document preview from the documents tab', async () => {
    const createObjectUrl = vi.fn(() => 'blob:case-document-preview');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));

    expect(await screen.findByText('Предпросмотр документа')).toBeTruthy();
    expect(screen.getByTitle('Предпросмотр Исковое заявление.pdf')).toBeTruthy();
    expect(apiService.downloadCaseDocument).toHaveBeenCalledWith(15, 7, { signal: expect.any(AbortSignal) });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть предпросмотр' }));

    await waitFor(() => {
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:case-document-preview');
    });
  });

  it('renders generated HTML documents through a sandboxed srcDoc preview', async () => {
    const createObjectUrl = vi.fn(() => 'blob:case-document-html-preview');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValueOnce({
      blob: new Blob(['<!doctype html><html><body><h1>Заказ-наряд</h1></body></html>'], { type: 'text/html' }),
      fileName: 'Заказ-наряд.html',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));

    const frame = await screen.findByTitle('Предпросмотр Заказ-наряд.html');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Заказ-наряд</h1>');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('src')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть предпросмотр' }));

    await waitFor(() => {
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:case-document-html-preview');
    });
  });

  it('renders text documents without relying on a blob iframe', async () => {
    const createObjectUrl = vi.fn(() => 'blob:case-document-text-preview');
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl });
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValueOnce({
      blob: new Blob(['# Карточка дела\n\nТекстовая версия документа.'], { type: 'text/markdown' }),
      fileName: 'README.md',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));

    expect(await screen.findByText(/Текстовая версия документа/)).toBeTruthy();
    expect(screen.queryByTitle('Предпросмотр README.md')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть предпросмотр' }));

    await waitFor(() => {
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:case-document-text-preview');
    });
  });

  it('shows a human-readable Yandex Disk error without HTTP internals', async () => {
    vi.mocked(apiService.uploadCaseDocumentToYandexDisk).mockRejectedValueOnce(
      new Error('HTTP 400 Bad Request at http://localhost:5080/api/yandex-disk/upload - Включите правила синхронизации CRM в разделе Я.Диск.'),
    );

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canSendToYandexDisk />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' }));

    expect(await screen.findByText('Включите правила синхронизации CRM в разделе Я.Диск.')).toBeTruthy();
    expect(screen.queryByText(/HTTP 400 Bad Request/)).toBeNull();
  });

  it('shows case documents in read-only mode without mutation actions', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();

    expect(await screen.findByText(/Документы доступны только для просмотра/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Сформировать$/u })).toBeNull();
    expect(screen.queryByLabelText('Файл документа')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Сохранить документ Заявление.docx' })).toBeNull();
    expect(screen.queryByLabelText('Загрузить новую версию документа Заявление.docx')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить документ Заявление.docx' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Скачать документ Заявление.docx' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('hides document delete action when case delete permission is disabled', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canDelete={false} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();

    expect(await screen.findByRole('button', { name: 'Сохранить документ Заявление.docx' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Удалить документ Заявление.docx' })).toBeNull();
  });

  it('updates and deletes a case document from the documents tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.change(await screen.findByLabelText('Статус документа Заявление.docx'), { target: { value: 'Подписан' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить документ Заявление.docx' }));

    await waitFor(() => {
      expect(apiService.updateCaseDocument).toHaveBeenCalledWith(15, 7, {
        documentType: 'Заявление',
        status: 'Подписан',
      });
      expect(screen.getByText('Документ «Заявление.docx» обновлен.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Удалить документ Заявление.docx' }));

    await waitFor(() => {
      expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Удалить документ?', variant: 'danger' }));
      expect(apiService.deleteCaseDocument).toHaveBeenCalledWith(15, 7);
      expect(screen.getByText('Документ «Заявление.docx» удален.')).toBeTruthy();
    });
  });

  it('adds a related participant from the participants tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    await waitFor(() => {
      expect((screen.getByLabelText('Участник дела') as HTMLSelectElement).options.length).toBeGreaterThan(1);
    });
    fireEvent.change(screen.getByLabelText('Участник дела'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: 'Третье лицо' } });
    fireEvent.change(screen.getByLabelText('Основание связи участника'), { target: { value: 'Контрагент по делу' } });
    fireEvent.click(screen.getByRole('button', { name: /^Добавить$/u }));

    await waitFor(() => {
      expect(apiService.addCaseRelatedParty).toHaveBeenCalledWith(15, {
        sourceType: 'legalEntity',
        sourceId: 25,
        role: 'Третье лицо',
        notes: 'Контрагент по делу',
      });
      expect(apiService.getCaseRelatedParties).toHaveBeenCalledTimes(2);
    });
  });

  it('opens a related participant from the participants tab', async () => {
    const onOpenClient = vi.fn();
    vi.mocked(apiService.getObjectAuditHistory).mockResolvedValue([
      {
        id: 92,
        objectType: 'client-case-related-party',
        objectId: 1,
        action: 'Updated',
        description: 'Связанное лицо архивировано',
        actorUserName: 'Администратор',
        metadataJson: '{"changedFields":["IsArchived","ArchiveReason"],"reason":"Связанное лицо архивировано"}',
        createdAt: '2026-05-20T09:10:00Z',
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} onOpenClient={onOpenClient} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Открыть участника Земцов Виктор Александрович' }));

    expect(onOpenClient).toHaveBeenCalledWith(12, 15);
    expect(screen.getByText('Физическое лицо')).toBeTruthy();
    expect(screen.getByText('Представитель по доверенности')).toBeTruthy();
    expect(screen.queryByText(/\+79991234567/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Показать контакты' }));
    expect(screen.getByText(/\+79991234567/u)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'История участника Земцов Виктор Александрович' }));

    await waitFor(() => {
      expect(apiService.getObjectAuditHistory).toHaveBeenCalledWith('client-case-related-party', 1);
    });
    expect(await screen.findByText('Причина: Связанное лицо архивировано')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' }));

    await waitFor(() => {
      expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Удалить участника из дела?', variant: 'danger' }));
      expect(apiService.deleteCaseRelatedParty).toHaveBeenCalledWith(15, 1);
    });
  });

  it('shows a contact organization and the date the participant was added', async () => {
    vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([{
      id: 71,
      clientCaseId: 15,
      sourceType: 'externalContact',
      sourceId: 32,
      displayName: 'Тестовый судья',
      role: 'Судья',
      organizationName: 'Тестовый городской суд',
      createdAt: '2026-11-02T00:00:00Z',
    }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    expect(await screen.findByText('Тестовый городской суд')).toBeTruthy();
    expect(screen.getByText(/Добавлен/).querySelector('time')?.dateTime).toBe('2026-11-02T00:00:00Z');
  });

  it('shows archived related participants on demand', async () => {
    const activeParty = {
      id: 1,
      clientCaseId: 15,
      sourceType: 'client' as const,
      sourceId: 12,
      clientId: 12,
      displayName: 'Земцов Виктор Александрович',
      role: 'Должник',
      phone: '+79991234567',
      email: 'zemtsov@example.test',
      notes: 'Представитель по доверенности',
      createdAt: '2026-05-01T10:00:00Z',
    };
    const archivedParty = {
      ...activeParty,
      id: 2,
      sourceId: 31,
      clientId: 31,
      displayName: 'Архивный участник',
      isArchived: true,
      archivedAt: '2026-05-02T10:00:00Z',
      archivedByUserName: 'Администратор',
      archiveReason: 'Дубль связи',
    };
    vi.mocked(apiService.getCaseRelatedParties).mockImplementation(async (_caseId, includeArchived) => (
      includeArchived ? [activeParty, archivedParty] : [activeParty]
    ));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText(/ЗЕМЦОВ/u);
    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    expect((await screen.findAllByText(activeParty.displayName)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Архивный участник')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Показать архив' }));

    await waitFor(() => {
      expect(apiService.getCaseRelatedParties).toHaveBeenCalledWith(15, true, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });
    expect(await screen.findByText('Архивный участник')).toBeTruthy();
    expect(screen.getByText('Архивная связь')).toBeTruthy();
    expect(screen.getByText(/Архивировано: 02\.05\.2026.*Администратор/u)).toBeTruthy();
    expect(screen.getByText('Причина: Дубль связи')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Восстановить связь с участником Архивный участник' }));

    await waitFor(() => {
      expect(apiService.addCaseRelatedParty).toHaveBeenCalledWith(15, expect.objectContaining({
        sourceType: 'client',
        sourceId: 31,
      }));
      expect(screen.getByText('Связь с участником «Архивный участник» восстановлена.')).toBeTruthy();
    });
  });

  it('runs a manual court source check from the case card', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить суд по делу' }));

    await waitFor(() => {
      expect(apiService.runCaseCourtSync).toHaveBeenCalledWith(15, undefined, expect.any(AbortSignal));
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('Ручная проверка судебного источника зафиксирована.')).toBeTruthy();
  });

  it.each([false, true])('shows pending court summaries while deadline controls are already saved (overview=%s)', async (overview) => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: overview }));
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValue({
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true,
      message: 'Судебный источник обновлен.', checkedAt: '2026-05-18T10:00:00Z',
      checkedByUserName: 'Автор', courtName: 'Суд', courtCaseNumber: '1', courtUrl: 'https://court.example.test/case',
      createdCourtActDocuments: 0, pendingCourtActDocuments: 2, createdProceduralDeadlines: 1,
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить суд по делу' }));
    expect(await screen.findByText(/сводки ожидают обязательных копий: 2; сроки и напоминания сохранены/u)).toBeTruthy();
    expect(screen.queryByText(/новых изменений не найдено/u)).toBeNull();
  });

  it.each([false, true])('preserves the court source conflict message when no documents were published (overview=%s)', async (overview) => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: overview }));
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValue({
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true,
      message: 'Судебный источник обновлен: требует проверки конфликтов: 1.', checkedAt: '2026-05-18T10:00:00Z',
      checkedByUserName: 'Автор', courtName: 'Суд', courtCaseNumber: '1', courtUrl: 'https://court.example.test/case',
      createdCourtActDocuments: 0, pendingCourtActDocuments: 0, conflictItems: ['Сводка требует проверки источника'],
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Проверить суд по делу' }));
    expect(await screen.findByText('Судебный источник обновлен: требует проверки конфликтов: 1.')).toBeTruthy();
    expect(screen.queryByText(/новых изменений не найдено/u)).toBeNull();
  });

  describe('CRT-07 case timeline', () => {
    type Entries = Awaited<ReturnType<typeof apiService.getCaseTimeline>>;
    const read = vi.mocked(apiService.getCaseTimeline);
    const raw = 'Непроверенная история из карточки';
    const denied = 'История дела недоступна. Проверьте доступ к делу.';
    const failed = 'Не удалось загрузить историю дела.';
    const empty = 'История по делу пока не заполнена.';
    const loading = 'Загрузка истории дела...';
    const retry = 'Повторить загрузку истории';
    const entry = { id: 1, clientCaseId: 15, text: 'Запись из истории', occurredAt: null };
    const tab = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    const open = async () => {
      vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело №${id}`, eventHistory: raw }));
      const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      await screen.findByText('Дело №15');
      tab('История');
      return view;
    };

    it.each([401, 403, 404, 500])('shows a safe response for HTTP %s without raw history or false emptiness', async status => {
      read.mockRejectedValueOnce(status === 404 ? new Error('HTTP 404 Private response') : new ApiHttpFailure(status, 'Private response'));
      await open();
      const error = await screen.findByText(status === 500 ? failed : denied);
      expect(error.closest('[role="alert"]')).toBeTruthy();
      expect(screen.getByRole('button', { name: retry })).toBeTruthy();
      expect(document.body.textContent).not.toContain('Private response');
      expect(screen.queryByText(raw)).toBeNull();
      expect(screen.queryByText(empty)).toBeNull();
      expect(read).toHaveBeenCalledExactlyOnceWith(15, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it('retries just the timeline, preserves a comment draft and shows an empty state only after success', async () => {
      let finish!: (entries: Entries) => void;
      read.mockRejectedValueOnce(new ApiHttpFailure(403, 'Denied')).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await open();
      const button = await screen.findByRole('button', { name: retry });
      fireEvent.change(screen.getByLabelText('Комментарий по истории дела'), { target: { value: 'Мой комментарий' } });
      fireEvent.click(button);
      expect(screen.getByText(loading)).toBeTruthy();
      expect(screen.queryByText(denied)).toBeNull();
      expect(screen.queryByText(empty)).toBeNull();
      expect(screen.queryByRole('button', { name: retry })).toBeNull();
      await act(async () => { finish([]); });
      expect(screen.getByText(empty)).toBeTruthy();
      expect(screen.getByDisplayValue('Мой комментарий')).toBeTruthy();
      expect(screen.queryByText(raw)).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(1);
      expect(apiService.addCaseHistoryEntry).not.toHaveBeenCalled();
    });

    it.each([
      { reason: 'foreign case', result: [entry, { ...entry, id: 2, clientCaseId: 16 }] },
      { reason: 'duplicate key', result: [entry, { ...entry, text: 'Дубликат' }] },
      { reason: 'invalid key', result: [{ ...entry, id: 0 }] },
      { reason: 'unsafe key', result: [{ ...entry, id: Number.MAX_SAFE_INTEGER + 1 }] },
      { reason: 'invalid text', result: [{ ...entry, text: 12 }] },
      { reason: 'invalid date', result: [{ ...entry, occurredAt: 'invalid date' }] },
      { reason: 'not an array', result: null },
    ])('rejects the whole response on $reason', async ({ result }) => {
      read.mockResolvedValueOnce(result as unknown as Entries);
      await open();
      await screen.findByText(failed);
      expect(screen.queryByText(entry.text)).toBeNull();
      expect(screen.queryByText(raw)).toBeNull();
      expect(screen.queryByText(empty)).toBeNull();
      expect(screen.queryByText('Хронология дела')).toBeNull();
    });

    it('hides the old list immediately on returning to the tab and does not restore it on failure', async () => {
      let reject!: (error: Error) => void;
      read.mockResolvedValueOnce([entry]).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
      await open();
      await screen.findByText(entry.text);
      tab('Обзор');
      tab('История');
      expect(screen.getByText(loading)).toBeTruthy();
      expect(screen.queryByText(entry.text)).toBeNull();
      await act(async () => { reject(new ApiHttpFailure(403, 'Denied')); });
      expect(screen.getByText(denied)).toBeTruthy();
      expect(screen.queryByText(entry.text)).toBeNull();
      expect(screen.queryByText(raw)).toBeNull();
    });

    it.each(['tab', 'case', 'actor'] as const)('aborts the old request and ignores a late response after a %s change', async reason => {
      const session = documentCopyTestSession();
      onTestFinished(() => session.restore());
      let finish!: (entries: Entries) => void;
      read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
        .mockImplementation(async id => [{ ...entry, clientCaseId: id, text: 'Актуальная история' }]);
      const view = await open();
      const signal = read.mock.calls[0][1]!.signal!;
      const caseId = reason === 'case' ? 16 : 15;
      if (reason === 'tab') {
        tab('Обзор');
      } else {
        if (reason === 'actor') {
          session.replace('actor');
          detailAuth.user = { id: 8, role: { id: 10 } };
        }
        view.rerender(<CaseDetailPage caseId={caseId} onBack={vi.fn()} />);
        await screen.findByText(`Дело №${caseId}`);
      }
      expect(signal.aborted).toBe(true);
      tab('История');
      await screen.findByText('Актуальная история');
      await act(async () => { finish([entry]); });
      expect(screen.getByText('Актуальная история')).toBeTruthy();
      expect(screen.queryByText(entry.text)).toBeNull();
      expect(screen.queryByText(raw)).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('lets the user retry a timed-out request and ignores the late success', async () => {
      let finish!: (entries: Entries) => void;
      read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([entry]);
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      vi.useFakeTimers();
      try {
        tab('История');
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(screen.getByText(failed)).toBeTruthy();
        await act(async () => { tab(retry); });
        await act(async () => { finish([]); });
        expect(screen.getByText(entry.text)).toBeTruthy();
        expect(screen.queryByText(empty)).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the server order and repeated text for distinct entries with the same timestamp', async () => {
      const entries = Array.from({ length: 52 }, (_, index) => ({
        ...entry, id: 52 - index, text: index < 2 ? 'Общий текст' : `Запись ${52 - index}`,
        occurredAt: index === 51 ? null : '2026-05-18T11:15:00Z',
      }));
      read.mockResolvedValueOnce(entries);
      await open();
      const section = (await screen.findByText('Хронология дела')).closest('section')!;
      expect(Array.from(section.querySelectorAll('article p'), node => node.textContent)).toEqual(entries.map(item => item.text));
    });
  });

  it('adds a user comment to the case history tab', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'История' }));
    expect(await screen.findByText('Комментарий по делу: Проверить срок.')).toBeTruthy();
    expect(apiService.getCaseTimeline).toHaveBeenCalledWith(15, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    fireEvent.change(screen.getByLabelText('Комментарий по истории дела'), { target: { value: 'Проверить срок апелляции' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить комментарий' }));

    await waitFor(() => {
      expect(apiService.addCaseHistoryEntry).toHaveBeenCalledWith(15, { text: 'Проверить срок апелляции' });
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
      expect(screen.getByText('Комментарий добавлен в историю дела.')).toBeTruthy();
    });
  });

  it('shows filed complaints from both sides and distinct transfers in the court timeline without duplicates', async () => {
    const rows = await apiService.getCaseCourtInstances(15);
    const complaint: ClientCaseCourtComplaint = {
      id: 91, clientCaseId: 15, courtInstanceId: 81, complaintType: 'appealComplaint', complaintTypeLabel: 'Апелляционная жалоба',
      title: 'Обжалование решения', targetInstance: 'appeal', targetInstanceLabel: 'Апелляция', filedBy: 'opponent',
      filedAt: '2026-10-09', status: 'filed', statusLabel: 'Подана', isArchived: false, createdAt: '2026-10-09T12:00:00Z',
    };
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      { ...rows[0], id: 81, complaints: [
        complaint, { ...complaint, id: 92, filedBy: 'ours', status: 'accepted', statusLabel: 'Принята' },
        { ...complaint, id: 93, status: 'draft' }, { ...complaint, id: 94, isArchived: true },
        { ...complaint, id: 95, filedAt: null }, { ...complaint, id: 96, courtInstanceId: 82 },
      ] }, ...rows.slice(1),
    ]);
    const transfer = createJournalEvent({ eventType: 'movement', title: 'Направлено в областной суд', allDay: true,
      courtInstance: 'appeal', courtInstanceLabel: 'Апелляция', movementStatus: 'completed' });
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      transfer, transfer, { ...transfer, id: 101, movementStatus: 'archived' },
      { ...transfer, id: 102, movementStatus: 'cancelled' }, { ...transfer, id: 103, clientCaseId: 16 },
    ]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    const timeline = within((await screen.findByText('Судебная хронология')).closest('section')!);
    expect(await timeline.findAllByText('Подача жалобы · Обжалование решения')).toHaveLength(2);
    expect(timeline.getAllByText('09.10.2026')).toHaveLength(2);
    expect(timeline.getByText(/Наша сторона · Принята/u)).toBeTruthy();
    expect(timeline.getByText(/Другая сторона · Подана/u)).toBeTruthy();
    expect(await timeline.findAllByText('Движение дела · Направлено в областной суд')).toHaveLength(1);
  });

  it('shows the court tab with source and procedural deadlines', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));

    expect(screen.getByText('Судебный блок')).toBeTruthy();
    expect(await screen.findByDisplayValue('Арбитражный суд Самарской области')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByDisplayValue('https://kad.arbitr.ru/card').length).toBeGreaterThan(0);
    });
    expect(screen.getByText('Судебная хронология')).toBeTruthy();
    expect(screen.getAllByText('Ближайшее заседание').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Апелляция').length).toBeGreaterThan(0);
    expect(screen.getByText('01.07.2026')).toBeTruthy();
    expect(await screen.findByText('Журнал судебных проверок')).toBeTruthy();
    expect(screen.getAllByText('Проверка записана').length).toBeGreaterThan(0);
    expect(screen.getByText('Инициатор: Администратор')).toBeTruthy();
    expect(apiService.getCaseCourtSyncLogs).toHaveBeenCalledWith(15, expect.objectContaining({ signal: expect.any(AbortSignal) }));

    fireEvent.click(screen.getByRole('button', { name: /Проверить источник/u }));
    await waitFor(() => {
      expect(apiService.runCaseCourtSync).toHaveBeenCalledWith(15, undefined, expect.any(AbortSignal));
    });
  });

  it('opens the court card in a read-first overview from the court registry', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'court', courtOverview: true }),
    );
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([{
      id: 91,
      clientCaseId: 15,
      deadlineType: 'motion',
      deadlineTypeLabel: 'Ходатайство',
      title: 'Подать ходатайство до конца дня',
      dueAt: '2099-06-20T00:00:00Z',
      allDay: true,
      status: 'active',
      statusLabel: 'Активен',
      warningDaysBefore: 7,
      sourceType: 'sudrf',
      sourceConfidence: 'official-source',
      createdAt: '2026-05-21T00:00:00Z',
      isOverdue: false,
      isWarning: false,
    }]);
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      {
        id: 81,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        judicialUid: '63RS0018-01-2026-001242-18',
        courtUrl: 'https://kad.arbitr.ru/card',
        createdAt: '2026-05-21T00:00:00Z',
        complaints: [],
      },
      {
        id: 0,
        clientCaseId: 15,
        instance: 'appeal',
        instanceLabel: 'Апелляция',
        judicialUid: '63RS0018-01-2026-001242-18',
        createdAt: '2026-05-21T00:00:00Z',
        complaints: [],
      },
    ]);
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 41,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Предварительное заседание',
        scheduledAt: '2026-06-12T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        movementStatus: 'completed',
        movementStatusLabel: 'Завершено',
        sourceType: 'sudrf',
        sourceConfidence: 'official-source',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
      {
        canRecordHearingOutcome: false,
        id: 42,
        clientCaseId: 15,
        eventType: 'movement',
        eventTypeLabel: 'Движение дела',
        title: 'Срок для представления документов',
        scheduledAt: '2026-06-13T00:00:00Z',
        allDay: true,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        movementStatus: 'completed',
        movementStatusLabel: 'Завершено',
        sourceType: 'sudrf',
        sourceConfidence: 'official-source',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
      {
        canRecordHearingOutcome: false,
        id: 43,
        clientCaseId: 15,
        eventType: 'hearing',
        eventTypeLabel: 'Заседание',
        title: 'Будущее судебное заседание',
        scheduledAt: '2099-06-20T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        movementStatus: 'scheduled',
        movementStatusLabel: 'Назначено',
        sourceType: 'sudrf',
        sourceConfidence: 'official-source',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([
      {
        id: 91,
        clientCaseId: 15,
        status: 'external-sync-completed',
        message: 'Судебный источник успешно проверен, изменений нет.',
        occurredAt: '2026-09-15T06:30:00Z',
        actorName: 'Система',
      },
      {
        id: 90,
        clientCaseId: 15,
        status: 'manual-check-recorded',
        message: 'Ручная проверка зафиксирована.',
        occurredAt: '2026-09-16T07:30:00Z',
        actorName: 'Администратор',
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
    expect(screen.getByText('Что происходит по делу')).toBeTruthy();
    expect(screen.getByText('Следующее действие')).toBeTruthy();
    expect(screen.getByText('Риск')).toBeTruthy();
    expect(screen.getByText('Решение не обнаружено')).toBeTruthy();
    expect(screen.getByText('Обжалование пока не определяется')).toBeTruthy();
    expect(screen.getAllByText('Основание: актуальное движение дела').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Будущее судебное заседание').length).toBeGreaterThan(0);
    expect(screen.getByText(/Дата: 20\.06\.2099, \d{2}:\d{2}/u)).toBeTruthy();
    expect(screen.getByText('до 20.06.2099 · весь день')).toBeTruthy();
    expect(await screen.findByText(/Источник проверен 15\.09\.2026/u)).toBeTruthy();
    expect(screen.getByText('Инстанции и судебные карточки')).toBeTruthy();
    expect(screen.getAllByText('Заседание назначено').length).toBeGreaterThan(0);
    expect(screen.getByText('Стадия по событиям')).toBeTruthy();
    expect(screen.getByText('Заседания и движения')).toBeTruthy();
    expect(screen.getByText('Лента процессуальной истории')).toBeTruthy();
    expect(screen.getAllByText('13.06.2026 · весь день').length).toBeGreaterThan(0);
    expect(screen.getByText('1 заполнено')).toBeTruthy();
    expect(screen.getByTestId('court-event-cards')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Редактировать данные' })).toBeTruthy();
    expect(screen.queryByText('Режим редактирования судебных данных')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Редактировать данные' }));
    expect(await screen.findByText('Режим редактирования судебных данных')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
  });

  it('keeps archived source events in history without showing them as current movement', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'court', courtOverview: true }),
    );
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
      {
        canRecordHearingOutcome: false,
        id: 41,
        clientCaseId: 15,
        eventType: 'movement',
        eventTypeLabel: 'Движение дела',
        title: 'Актуальная передача материалов судье',
        scheduledAt: '2026-06-10T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'completed',
        movementStatusLabel: 'Завершено',
        sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
      {
        canRecordHearingOutcome: false,
        id: 42,
        clientCaseId: 15,
        eventType: 'decision',
        eventTypeLabel: 'Судебное решение',
        title: 'Архивное решение суда',
        scheduledAt: '2026-06-12T09:30:00Z',
        allDay: false,
        courtInstance: 'first',
        courtInstanceLabel: 'Первая инстанция',
        movementStatus: 'archived',
        movementStatusLabel: 'В архиве',
        sourceType: 'sudrf',
        createdAt: '2026-05-21T00:00:00Z',
        isOverdue: false,
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
    expect(screen.getByText('Решение не обнаружено')).toBeTruthy();
    const currentMovementSection = screen.getByText('Заседания и движения').closest('section');
    expect(currentMovementSection).toBeTruthy();
    expect(within(currentMovementSection!).getAllByText('Актуальная передача материалов судье').length).toBe(2);
    expect(within(currentMovementSection!).queryByText('Архивное решение суда')).toBeNull();
    expect(within(currentMovementSection!).getByText('В истории: 1')).toBeTruthy();
    const historySection = screen.getByText('Лента процессуальной истории').closest('section');
    expect(historySection).toBeTruthy();
    expect(within(historySection!).getByText('Архивное решение суда')).toBeTruthy();
    expect(within(historySection!).getByText('Архив источника')).toBeTruthy();
  });

  it('shows an issued appeal decision from the result of a completed complaint hearing', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'court', courtOverview: true }),
    );
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([{
      canRecordHearingOutcome: false,
      id: 51,
      clientCaseId: 15,
      eventType: 'hearing',
      eventTypeLabel: 'Заседание',
      title: 'Рассмотрение апелляционной жалобы',
      scheduledAt: '2026-09-14T10:00:00Z',
      allDay: false,
      courtInstance: 'appeal',
      courtInstanceLabel: 'Апелляция',
      movementStatus: 'completed',
      movementStatusLabel: 'Завершено',
      resultSummary: 'Вынесено решение по делу: решение оставлено без изменения',
      sourceType: 'sudrf',
      createdAt: '2026-09-14T10:00:00Z',
      isOverdue: false,
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
    expect(screen.getByText('Решение апелляции зафиксировано')).toBeTruthy();
    expect(screen.getAllByText('Решение зафиксировано').length).toBeGreaterThan(0);
  });

  describe('PAY-22: court overview', () => {
    const files = () => within(screen.getByRole('region', { name: 'Файлы' }));
    const deadlines = () => within(screen.getByRole('region', { name: 'Процессуальные сроки' }));
    const expectUnconfirmed = () => {
      expect(files().queryByText(/^\d+$|Файлов пока нет|Заявление\.docx/u)).toBeNull();
      expect(deadlines().queryByText(/^\d+$|Активных сроков нет|Апелляционная жалоба/u)).toBeNull();
    };

    beforeEach(() => {
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: true }));
    });

    it('hides previous rows and counts during reload and retries each failed list separately for a reader', async () => {
      const loadFiles = vi.mocked(apiService.getCaseDocuments);
      const loadDeadlines = vi.mocked(apiService.getCaseProceduralDeadlines);
      render(<CaseDetailPage caseId={15} canEdit={false} onBack={vi.fn()} />);
      await screen.findByText('Сводка по судебному делу');
      expect(await files().findByText('Заявление.docx')).toBeTruthy();
      expect(await deadlines().findByText('Апелляционная жалоба')).toBeTruthy();
      let rejectFiles!: (reason: Error) => void;
      let rejectDeadlines!: (reason: Error) => void;
      loadFiles.mockReturnValueOnce(new Promise((_, reject) => { rejectFiles = reject; }));
      loadDeadlines.mockReturnValueOnce(new Promise((_, reject) => { rejectDeadlines = reject; }));
      fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
      await waitFor(() => expect(files().getByRole('status')).toBeTruthy());
      expect(deadlines().getByRole('status')).toBeTruthy();
      expectUnconfirmed();
      await act(async () => {
        rejectFiles(new ApiHttpFailure(403, 'Нет доступа к документам'));
        rejectDeadlines(new Error('Failed to fetch'));
      });
      expect(files().getByRole('alert')).toBeTruthy();
      expect(deadlines().getByRole('alert')).toBeTruthy();
      expectUnconfirmed();

      const caseReads = vi.mocked(apiService.getCaseV2).mock.calls.length;
      const fileReads = loadFiles.mock.calls.length;
      const deadlineReads = loadDeadlines.mock.calls.length;
      loadFiles.mockResolvedValueOnce([]);
      fireEvent.click(files().getByRole('button', { name: 'Повторить' }));
      expect(await files().findByText('Файлов пока нет.')).toBeTruthy();
      expect(files().getByText('0')).toBeTruthy();
      expect(loadDeadlines).toHaveBeenCalledTimes(deadlineReads);
      expect(deadlines().getByRole('alert')).toBeTruthy();
      fireEvent.click(deadlines().getByRole('button', { name: 'Повторить' }));
      expect(await deadlines().findByText('Апелляционная жалоба')).toBeTruthy();
      expect(deadlines().getByText('1')).toBeTruthy();
      expect(loadDeadlines).toHaveBeenCalledTimes(deadlineReads + 1);
      expect(loadFiles).toHaveBeenCalledTimes(fileReads + 1);
      expect(apiService.getCaseV2).toHaveBeenCalledTimes(caseReads);
      expect(screen.queryByRole('button', { name: 'Редактировать данные' })).toBeNull();
    });

    it('rejects rows from another case and ignores a late reply when access changes', async () => {
      const loadFiles = vi.mocked(apiService.getCaseDocuments);
      const loadDeadlines = vi.mocked(apiService.getCaseProceduralDeadlines);
      let finish!: (items: ClientCaseDocument[]) => void;
      loadFiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const props = { caseId: 15, onBack: vi.fn() };
      const view = render(<CaseDetailPage {...props} />);
      await screen.findByText('Сводка по судебному делу');
      expect(files().getByRole('status')).toBeTruthy();
      loadFiles.mockResolvedValueOnce([createCaseDocument({ clientCaseId: 16, originalFileName: 'Недоступный файл' })]);
      loadDeadlines.mockResolvedValueOnce([{
        id: 40, clientCaseId: 16, deadlineType: 'motion', deadlineTypeLabel: 'Ходатайство', title: 'Недоступный срок',
        dueAt: '2099-08-20', allDay: true, status: 'active', statusLabel: 'Активен', warningDaysBefore: 1,
        sourceType: 'manual', createdAt: '2026-05-01T00:00:00Z', isOverdue: false, isWarning: false,
      }]);
      view.rerender(<CaseDetailPage {...props} canEdit={false} />);
      await screen.findByText('Сводка по судебному делу');
      expect(await files().findByRole('alert')).toBeTruthy();
      expect(await deadlines().findByRole('alert')).toBeTruthy();
      await act(async () => finish([createCaseDocument({ originalFileName: 'Прежний файл' })]));
      expect(screen.queryByText(/Недоступный файл|Недоступный срок|Прежний файл/u)).toBeNull();
      expectUnconfirmed();
    });

    it('keeps all four selectable instances without promoting empty stages to a proceeding', async () => {
      render(<CaseDetailPage caseId={15} canEdit={false} onBack={vi.fn()} />);
      const panel = within((await screen.findByText('Инстанции и судебные карточки')).closest('section')!);
      expect(await panel.findByText('1 заполнено')).toBeTruthy();
      expect(panel.getAllByRole('button')).toHaveLength(4);
      expect(panel.getAllByText('Не заполнено')).toHaveLength(3);
      for (const label of ['Апелляция', 'Кассация', 'Верховный суд']) {
        const tab = panel.getByRole('button', { name: `${label} Не заполнено` });
        fireEvent.click(tab);
        expect(tab.getAttribute('aria-pressed')).toBe('true');
        expect(panel.getByText('1 заполнено')).toBeTruthy();
        expect(within(panel.getByText('Номер карточки').parentElement!).getByText('Не указан')).toBeTruthy();
        expect(screen.queryByRole('link', { name: 'Открыть официальную карточку суда' })).toBeNull();
      }
      expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
    });
  });

  it('does not show court conclusions while source data is still loading', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'court', courtOverview: true }),
    );
    vi.mocked(apiService.getCaseCourtEvents).mockImplementation(() => new Promise(() => {}));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByLabelText('Проверяем судебные данные')).toBeTruthy();
    expect(screen.queryByText('Решение не обнаружено')).toBeNull();
    expect(screen.queryByText('Обжалование пока не определяется')).toBeNull();
  });

  it('shows a source warning instead of unsupported court conclusions', async () => {
    window.sessionStorage.setItem(
      detailViewStateKey(15),
      JSON.stringify({ activeTab: 'court', courtOverview: true }),
    );
    vi.mocked(apiService.getCaseCourtEvents).mockRejectedValue(new Error('Failed to fetch'));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Автоматическая оценка недоступна')).toBeTruthy();
    expect(screen.getAllByText(/Не удалось загрузить движение судебного дела/u).length).toBeGreaterThan(0);
    expect(screen.queryByText('Решение не обнаружено')).toBeNull();
    expect(screen.queryByText('Обжалование пока не определяется')).toBeNull();
  });

  it('includes overdue procedural deadlines in the case-wide risk indicator', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ overdueTaskCount: 0 }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([{
      id: 91,
      clientCaseId: 15,
      deadlineType: 'appeal',
      deadlineTypeLabel: 'Апелляция',
      title: 'Срок апелляционного обжалования',
      dueAt: '2026-05-19T00:00:00Z',
      allDay: true,
      status: 'active',
      statusLabel: 'Просрочен',
      warningDaysBefore: 7,
      sourceType: 'sudrf',
      createdAt: '2026-05-01T00:00:00Z',
      isOverdue: true,
      isWarning: true,
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    const riskValue = await screen.findByText('Просрочено сроков: 1');
    expect(riskValue.parentElement?.className).toContain('border-l-rose-500');
    expect(riskValue.parentElement?.className).toContain('bg-rose-50/50');
    expect(screen.getByLabelText('Контроль сроков: Просрочено сроков: 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    expect(await screen.findByText('19.05.2026 · весь день · Просрочен')).toBeTruthy();
    expect(screen.queryByText(/19\.05\.2026, 00:00/u)).toBeNull();
  });

  it('does not show an unverified safe state while procedural deadlines are loading', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ overdueTaskCount: 0 }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockImplementation(() => new Promise(() => {}));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(screen.getByLabelText('Контроль сроков: Проверяем сроки')).toBeTruthy();
    expect(screen.getByLabelText('Ближайший срок: Проверяем сроки')).toBeTruthy();
    expect(screen.queryByText('Без риска')).toBeNull();
  });

  it('shows a visible warning when procedural deadlines cannot be checked', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ overdueTaskCount: 0 }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockRejectedValue(new Error('Failed to fetch'));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByLabelText('Контроль сроков: Сроки недоступны')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Не удалось проверить процессуальные сроки.');
    expect(screen.getByRole('alert').textContent).toContain('Нажмите «Обновить»');
  });

  it('shows the earliest upcoming case date across the case, hearing and procedural deadlines', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      dueDate: '2099-07-01',
      nextHearingAt: '2099-06-20T09:30:00Z',
      overdueTaskCount: 0,
    }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([{
      id: 92,
      clientCaseId: 15,
      deadlineType: 'appeal',
      deadlineTypeLabel: 'Апелляция',
      title: 'Срок апелляционного обжалования',
      dueAt: '2099-06-10T00:00:00Z',
      allDay: true,
      status: 'active',
      statusLabel: 'Активен',
      warningDaysBefore: 7,
      sourceType: 'sudrf',
      createdAt: '2099-05-01T00:00:00Z',
      isOverdue: false,
      isWarning: false,
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('10.06.2099 · весь день · Апелляция')).toBeTruthy();
  });

  it('prioritizes an exact hearing time over all-day dates in the same day', async () => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'Europe/Samara' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      dueDate: '2099-06-20',
      nextHearingAt: '2099-06-20T09:30:00Z',
      overdueTaskCount: 0,
    }));
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([{
      id: 93,
      clientCaseId: 15,
      deadlineType: 'motion',
      deadlineTypeLabel: 'Ходатайство',
      title: 'Подать ходатайство до конца дня',
      dueAt: '2099-06-20T00:00:00Z',
      allDay: true,
      status: 'active',
      statusLabel: 'Активен',
      warningDaysBefore: 7,
      sourceType: 'sudrf',
      createdAt: '2099-05-01T00:00:00Z',
      isOverdue: false,
      isWarning: false,
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('20.06.2099, 13:30 · Заседание')).toBeTruthy();
    expect(screen.getByLabelText('Контроль сроков: Просрочек нет')).toBeTruthy();
  });

  it('keeps the court tab in safe mode for pretrial cases without court data', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({
      caseType: 'Внесудебное урегулирование',
      stage: 'Внесудебное производство',
      courtName: '',
      courtCaseNumber: '',
      courtUrl: '',
      nextHearingAt: null,
      claimFiledAt: null,
      courtDecisionAt: null,
      appealDeadlineAt: null,
      cassationDeadlineAt: null,
      motionDeadlineAt: null,
      objectionDeadlineAt: null,
    }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([]);
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([]);
    vi.mocked(apiService.getCaseProceduralDeadlines).mockResolvedValue([]);
    vi.mocked(apiService.getCaseCourtParties).mockResolvedValue([]);
    vi.mocked(apiService.getCaseCourtSyncLogs).mockResolvedValue([]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));

    expect(await screen.findByText('Внесудебный режим')).toBeTruthy();
    expect(screen.getByText('Судебные данные сейчас не обязательны')).toBeTruthy();
    expect(screen.queryByText('Поиск судебной карточки')).toBeNull();
    expect(screen.queryByText('Инстанции судов')).toBeNull();
    expect(screen.queryByText('Процессуальные сроки 2.0')).toBeNull();
    expect(screen.queryByRole('button', { name: /Проверить источник/u })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Заполнить судебный блок/u }));
    expect(await screen.findByText('Поиск судебной карточки')).toBeTruthy();
    expect(screen.getByText('Инстанции судов')).toBeTruthy();
  });

  it('CRT-03 shows an error when a court source check fails from the court tab', async () => {
    vi.mocked(apiService.runCaseCourtSync).mockRejectedValueOnce(new Error('Судебный источник временно недоступен.'));

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Проверить источник/u }));

    await waitFor(() => {
      expect(apiService.runCaseCourtSync).toHaveBeenCalledWith(15, undefined, expect.any(AbortSignal));
      expect(screen.getByText(/Проверка судебного источника не подтвердилась/u)).toBeTruthy();
      expect(screen.queryByText('Судебный источник временно недоступен.')).toBeNull();
    });
  });

  describe('CRT-03 court check freshness', () => {
    const success = {
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true,
      checkedAt: '2026-05-18T12:00:00Z', message: 'Источник проверен.',
    };
    const log = { id: 41, clientCaseId: 15, status: success.status, occurredAt: success.checkedAt, message: 'Проверка завершена.' };
    const run = vi.mocked(apiService.runCaseCourtSync);
    const logs = vi.mocked(apiService.getCaseCourtSyncLogs);
    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Проверить суд по делу' }));

    it.each([
      { overview: true, delta: { updatedCourtEvents: 1, changedItems: ['Перенос заседания'] }, expected: /1 изменённая запись/u },
      { overview: false, delta: { updatedCourtEvents: 1 }, expected: /1 обновлённое событие/u },
      { overview: false, delta: { updatedFields: ['Судья'] }, expected: /1 обновлённое поле/u },
      { overview: true, delta: { newItems: ['Участник'] }, expected: /1 новая запись/u },
      { overview: false, delta: { removedItems: ['Срок'] }, expected: /1 запись исчезла из источника/u },
    ])('reports $expected without a false all-clear (overview=$overview)', async ({ overview, delta, expected }) => {
      window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview: overview }));
      run.mockResolvedValueOnce({ ...success, ...delta });
      render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      check();
      expect(await screen.findByText(expected)).toBeTruthy();
      expect(screen.queryByText(/новых изменений/u)).toBeNull();
      if ('removedItems' in delta) expect(screen.getByText('Исчезли из источника · 1')).toBeTruthy();
      if ('changedItems' in delta) expect(screen.queryByText(/1 обновлённое событие/u)).toBeNull();
    });

    it.each(['old success', 'new error'])('keeps the last success historical after HTTP 500 and a delayed %s until explicit retry', async (outcome) => {
      logs.mockResolvedValue([log]);
      run.mockResolvedValueOnce(success).mockRejectedValueOnce(new Error('HTTP 500 - private provider failure'))
        .mockResolvedValueOnce({ ...success, checkedAt: '2026-05-20T12:00:00Z', changedItems: ['Судья'] });
      await openCourtCommands();
      check();
      expect(await screen.findByText(/новых изменений не найдено/u)).toBeTruthy();
      const reads = logs.mock.calls.length;
      let finish!: () => void;
      logs.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve(outcome === 'old success' ? [log] : [log, {
          ...log, id: 42, status: 'external-sync-error', occurredAt: '2026-05-19T12:00:00Z', message: 'Проверка не выполнена.',
        }]);
      }));
      check();
      expect(await screen.findByText(/Проверка судебного источника не подтвердилась/u)).toBeTruthy();
      expect(logs).toHaveBeenCalledTimes(reads + 1);
      expect(screen.queryByText(/новых изменений|private provider failure/u)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
      expect(screen.getByLabelText('Судебная проверка: Проверка не подтверждена')).toBeTruthy();
      await act(async () => { finish(); });
      const summary = outcome === 'old success' ? 'Проверка не подтверждена' : 'Ошибка 19.05.2026';
      expect(screen.getByLabelText(`Судебная проверка: ${summary}`)).toBeTruthy();
      expect(run).toHaveBeenCalledTimes(2);
      check();
      expect(await screen.findByText(/1 изменённая запись/u)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Обзор' }));
      expect(screen.getByLabelText('Судебная проверка: Проверен 20.05.2026')).toBeTruthy();
      expect(run).toHaveBeenCalledTimes(3);
    });

    it.each([401, 403])('does not refresh the journal or repeat a denied HTTP %i check', async status => {
      await openCourtCommands();
      const reads = logs.mock.calls.length;
      run.mockRejectedValueOnce(new Error(`HTTP ${status} - private provider failure`));
      check();
      expect(await screen.findByText(status === 401 ? 'Сессия истекла. Войдите снова.' : 'Недостаточно прав для выполнения действия.')).toBeTruthy();
      expect(document.body.textContent).not.toContain('private provider failure');
      expect(screen.queryByText('ЗЕМЦОВ - банкротство')).toBeNull();
      expect(logs).toHaveBeenCalledTimes(reads);
      expect(run).toHaveBeenCalledOnce();
    });

    it('rejects a journal for another case during recovery', async () => {
      await openCourtCommands();
      run.mockRejectedValueOnce(new Error('HTTP 500'));
      logs.mockResolvedValueOnce([{ ...log, clientCaseId: 16, message: 'Чужой журнал' }]);
      check();
      expect(await screen.findByText('Не удалось получить состояние судебной проверки.')).toBeTruthy();
      expect(screen.queryByText('Чужой журнал')).toBeNull();
      expect(run).toHaveBeenCalledOnce();
    });

    it('discards a delayed recovery journal when the user opens another case', async () => {
      const view = await openCourtCommands();
      let finish!: () => void;
      run.mockRejectedValueOnce(new Error('HTTP 500'));
      logs.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve([{ ...log, message: 'Запоздалый журнал' }]);
      })).mockResolvedValue([]);
      check();
      await screen.findByText(/Проверка судебного источника не подтвердилась/u);
      const signal = logs.mock.calls.at(-1)?.[1]?.signal;
      expect(signal?.aborted).toBe(false);
      vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ id: 16, title: 'Другое дело' }));
      view.rerender(<CaseDetailPage caseId={16} canEdit onBack={vi.fn()} />);
      await screen.findByText('Другое дело');
      expect(signal?.aborted).toBe(true);
      await act(async () => { finish(); });
      expect(screen.getByLabelText('Судебная проверка: Нужна проверка')).toBeTruthy();
      expect(screen.queryByText(/Проверка судебного источника не подтвердилась/u)).toBeNull();
      expect(run).toHaveBeenCalledOnce();
    });
  });

  it('keeps the court tab available and shows an error when court card search fails', async () => {
    vi.mocked(apiService.searchCaseCourtSyncCases).mockRejectedValueOnce(
      new Error('Не удалось получить результаты поиска судебной карточки.'),
    );

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Найти/u }));

    await waitFor(() => {
      expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledWith(15, expect.objectContaining({
        sourceUrl: 'https://kad.arbitr.ru/card',
        courtCaseNumber: 'А55-12345/2026',
        instance: 'first',
      }));
      expect(screen.getByText('Не удалось получить результаты поиска судебной карточки.')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /Найти/u })).toBeTruthy();
  });

  it.each([true, false])('waits for the refreshed case before reading hearing tasks after sync (overview=%s)', async (courtOverview) => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court', courtOverview }));
    const hearingReads = vi.mocked(apiService.getHearingTaskReview).mockClear();
    const caseReads = vi.mocked(apiService.getCaseV2);
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValueOnce({
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true,
      checkedAt: '2026-07-29T15:00:00Z', message: 'Судебный источник обновлен.',
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText(courtOverview ? 'Сводка по судебному делу' : 'Режим редактирования судебных данных');
    await waitFor(() => expect(hearingReads).toHaveBeenCalledTimes(1));

    let finishReload!: (value: ClientCase) => void;
    caseReads.mockReturnValueOnce(new Promise(resolve => { finishReload = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /Проверить источник/u }));
    await waitFor(() => expect(caseReads).toHaveBeenCalledTimes(2));
    expect(hearingReads).toHaveBeenCalledTimes(1);

    await act(async () => { finishReload(createCase()); });
    await waitFor(() => expect(hearingReads).toHaveBeenCalledTimes(2));
    expect(hearingReads.mock.calls[1][0]).toBe(15);
    expect(hearingReads.mock.calls[1][1]?.aborted).toBe(false);
  });

  it('shows classified court sync changes and keeps user data conflicts untouched', async () => {
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValueOnce({
      clientCaseId: 15,
      status: 'external-sync-completed',
      hasCourtBinding: true,
      message: 'Судебный источник обновлен.',
      checkedAt: '2026-07-29T15:00:00Z',
      syncedFromExternalSource: true,
      newItems: ['судебное событие «Заседание»'],
      changedItems: ['судья'],
      removedItems: ['участник процесса «Иванов И.И.»'],
      conflictItems: ['ручное событие «Подготовка» совпало с событием источника'],
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Проверить источник/u }));

    expect(await screen.findByText('Результат последней проверки')).toBeTruthy();
    expect(screen.getByText('Новые · 1')).toBeTruthy();
    expect(screen.getByText('Изменённые · 1')).toBeTruthy();
    expect(screen.getByText('Исчезли из источника · 1')).toBeTruthy();
    expect(screen.getByText('Конфликты · 1')).toBeTruthy();
    expect(screen.getByText(/не удаляются и не перезаписываются автоматически/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Проверить источник/u })).toBeTruthy();
  });

  it('lets the lawyer identify who filed a court complaint', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('Режим редактирования судебных данных')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Кем подана жалоба'), { target: { value: 'opponent' } });
    fireEvent.change(screen.getByPlaceholderText('Например, частная жалоба на определение суда'), { target: { value: 'Апелляция против нас' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить жалобу' }));

    await waitFor(() => expect(apiService.createCaseCourtComplaint).toHaveBeenCalledWith(
      15,
      'first',
      expect.objectContaining({ title: 'Апелляция против нас', filedBy: 'opponent' }),
    ));
  });

  it('requires the filing date before saving a filed appeal with a known side', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);

    expect(await screen.findByText('Режим редактирования судебных данных')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Кем подана жалоба'), { target: { value: 'ours' } });
    fireEvent.change(screen.getByLabelText('Статус жалобы'), { target: { value: 'filed' } });
    fireEvent.change(screen.getByPlaceholderText('Например, частная жалоба на определение суда'), { target: { value: 'Наша апелляция' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить жалобу' }));

    expect(await screen.findByText(/Укажите дату подачи апелляционной жалобы/)).toBeTruthy();
    expect(apiService.createCaseCourtComplaint).not.toHaveBeenCalled();
  });

  it('shows a compact court sync summary in overview without duplicating the technical message', async () => {
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'court' }));
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValueOnce({
      clientCaseId: 15,
      status: 'external-sync-completed',
      hasCourtBinding: true,
      message: 'Технический подробный результат синхронизации, который не должен занимать место над карточкой.',
      checkedAt: '2026-07-29T15:00:00Z',
      syncedFromExternalSource: true,
      createdCourtEvents: 13,
      createdCourtParties: 3,
      createdCourtActDocuments: 2,
      createdProceduralDeadlines: 1,
      newItems: [],
      changedItems: [],
      removedItems: [],
      conflictItems: [],
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    expect(await screen.findByText('Режим редактирования судебных данных')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));
    expect(await screen.findByText('Сводка по судебному делу')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Проверить источник/u }));

    expect(await screen.findByText(/Судебный источник обновлён: 13 событий, 3 участника, 2 сводки судебных событий, 1 процессуальный срок/u)).toBeTruthy();
    expect(screen.queryByText(/Технический подробный результат синхронизации/u)).toBeNull();
    expect(screen.getByText('Сводка по судебному делу')).toBeTruthy();
    expect(screen.queryByText('Режим редактирования судебных данных')).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15)) || '{}').courtOverview).toBe(true);
  });

  it('requires an explicit instance confirmation when the court only mentions an appeal in its history', async () => {
    const sourceUrl = 'https://test--sam.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=12';
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([{
      sourceUrl, providerKey: 'sudrf', sourceType: 'sudrf', courtName: 'Тестовый суд',
      courtCaseNumber: 'Т-1/2026', judicialUid: '', instance: 'first', instanceLabel: 'Первая инстанция',
      title: 'Карточка с нестандартным номером', summary: 'Поступила апелляционная жалоба',
      canFetch: true, requiresReview: false, requiresInstanceConfirmation: true, differences: [],
    }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    const sourceInput = await screen.findByPlaceholderText('https://...sudrf.ru/...');
    await screen.findByDisplayValue('Арбитражный суд Самарской области');
    fireEvent.change(sourceInput, { target: { value: sourceUrl } });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    await screen.findByText(/Сайт суда не подтвердил инстанцию/u);
    expect(screen.queryByText('Данные карточки совпадают с делом.')).toBeNull();
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Привязать/u }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining('Первая инстанция'), confirmLabel: 'Подтвердить инстанцию',
    })));
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
    dialogMock.confirm.mockResolvedValueOnce(true);
    await waitFor(() => expect((screen.getByRole('button', { name: /Привязать/u }) as HTMLButtonElement).disabled).toBe(false));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Привязать/u }));
    fireEvent.click(screen.getByRole('button', { name: /Привязать/u }));
    await waitFor(() => expect(apiService.bindCaseCourtSyncCase).toHaveBeenCalledWith(15, expect.objectContaining({
      sourceUrl, instance: 'first', confirmedInstance: 'first', confirmDifferences: false,
    })));
  });

  it('searches and binds an external court card from the court tab', async () => {
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([
      {
        providerKey: 'sudrf',
        sourceType: 'sudrf',
        sourceUrl: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42',
        courtName: 'Хабаровский краевой суд',
        courtCaseNumber: '33а-3390/2026',
        judicialUid: '27RS0005-01-2025-002659-56',
        instance: 'appeal',
        instanceLabel: 'Апелляция',
        title: 'Хабаровский краевой суд',
        summary: 'Хабаровский краевой суд; № 33а-3390/2026; Судья: Казарикова О.В.',
        previewMilestones: [
          { date: '2026-12-12', title: 'Суд выдал исполнительный лист' },
          { date: '2026-12-04', title: 'Направлено в вышестоящую инстанцию' },
        ],
        canFetch: true,
        requiresReview: true,
        differences: [
          {
            field: 'courtName',
            label: 'Суд',
            currentValue: 'Арбитражный суд Самарской области',
            sourceValue: 'Хабаровский краевой суд',
            kind: 'replace',
          },
          {
            field: 'judgeName',
            label: 'Судья',
            currentValue: '',
            sourceValue: 'Казарикова О.В.',
            kind: 'fill',
          },
        ],
      },
    ]);
    vi.mocked(apiService.bindCaseCourtSyncCase).mockResolvedValueOnce({
      clientCaseId: 15,
      instance: 'first',
      providerKey: 'sudrf',
      sourceType: 'sudrf',
      courtName: 'Хабаровский краевой суд',
      courtCaseNumber: '33а-3390/2026',
      courtUrl: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42',
      judicialUid: '27RS0005-01-2025-002659-56',
      message: 'Судебная карточка привязана к делу.',
      courtInstance: {
        id: 81,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtId: null,
        courtName: 'Хабаровский краевой суд',
        courtCaseNumber: '33а-3390/2026',
        courtUrl: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42',
        judgeName: '',
        courtroom: '',
        secretaryName: '',
        notes: '',
        createdAt: '2026-05-18T10:00:00Z',
        complaints: [],
      },
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    const sourceInput = await screen.findByPlaceholderText('https://...sudrf.ru/...');
    // The court-instance request initializes this draft after the tab renders.
    // Wait for that initialization before editing the source and searching.
    await screen.findByDisplayValue('Арбитражный суд Самарской области');
    fireEvent.change(sourceInput, {
      target: { value: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42' },
    });
    fireEvent.change(screen.getByPlaceholderText('33а-3390/2026'), {
      target: { value: '33а-3390/2026' },
    });
    fireEvent.change(screen.getByPlaceholderText('63RS0018-01-2025-003508-91'), {
      target: { value: '27RS0005-01-2025-002659-56' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));

    expect((await screen.findAllByText('Хабаровский краевой суд')).length).toBeGreaterThan(0);
    expect(screen.getByText(/UID 27RS0005-01-2025-002659-56/u)).toBeTruthy();
    expect(screen.getByText('Суд выдал исполнительный лист').closest('li')?.querySelector('time')?.textContent).toBe('12.12.2026');
    expect(screen.getByText('Направлено в вышестоящую инстанцию').closest('li')?.querySelector('time')?.textContent).toBe('04.12.2026');
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
    expect(screen.getByText('Требуется проверка изменений')).toBeTruthy();
    expect(screen.getByText('Арбитражный суд Самарской области')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Привязать/u }));

    await waitFor(() => {
      expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Заменить данные дела?',
        confirmLabel: 'Подтвердить замену',
      }));
      expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledWith(15, {
        sourceUrl: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42',
        courtCaseNumber: '33а-3390/2026',
        judicialUid: '27RS0005-01-2025-002659-56',
        courtName: 'Арбитражный суд Самарской области',
        instance: 'first',
      });
      expect(apiService.bindCaseCourtSyncCase).toHaveBeenCalledWith(15, {
        instance: 'first',
        providerKey: 'sudrf',
        sourceType: 'sudrf',
        sourceUrl: 'https://kraevoy--hbr.sudrf.ru/modules.php?name=sud_delo&name_op=case&delo_id=42',
        courtName: 'Хабаровский краевой суд',
        courtCaseNumber: '33а-3390/2026',
        judicialUid: '27RS0005-01-2025-002659-56',
        judgeName: 'Казарикова О.В.',
        confirmDifferences: true,
      });
      expect(screen.getByText('Судебная карточка привязана к делу.')).toBeTruthy();
    });
  });

  it('does not show first-instance court details in an appeal card with missing fields', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase({ judicialUid: 'UID-FIRST-ONLY' }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValueOnce([
      {
        id: 81,
        clientCaseId: 15,
        instance: 'first',
        instanceLabel: 'Первая инстанция',
        courtName: 'Арбитражный суд Самарской области',
        courtCaseNumber: 'А55-12345/2026',
        judicialUid: 'UID-FIRST-ONLY',
        courtUrl: 'https://kad.arbitr.ru/card',
        createdAt: '2026-05-21T00:00:00Z',
        complaints: [],
      },
      {
        id: 82,
        clientCaseId: 15,
        instance: 'appeal',
        instanceLabel: 'Апелляция',
        courtName: 'Самарский областной суд',
        createdAt: '2026-05-21T00:00:00Z',
        complaints: [],
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуться к обзору' }));
    fireEvent.click(screen.getByRole('button', { name: /Апелляция Номер не указан/u }));

    expect(screen.getAllByText('Самарский областной суд').length).toBeGreaterThan(0);
    expect(screen.queryByText('UID-FIRST-ONLY')).toBeNull();
    expect(within(screen.getByText('Номер карточки').parentElement!).getByText('Не указан')).toBeTruthy();
    expect(within(screen.getByText('Последний зафиксированный итог').parentElement!).getByText('—')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Открыть официальную карточку суда' })).toBeNull();
  });

  it('keeps the first-instance tab visible before an appeal without inventing its result', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([]);
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase({
      courtName: 'Апелляционный суд', courtCaseNumber: '33-42/2026', courtUrl: 'https://court.example.test/appeal', judicialUid: 'UID-APPEAL',
    }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValueOnce([{
      id: 82,
      clientCaseId: 15,
      instance: 'appeal',
      instanceLabel: 'Апелляция',
      courtName: 'Апелляционный суд',
      courtCaseNumber: '33-42/2026',
      courtUrl: 'https://court.example.test/appeal',
      judicialUid: 'UID-APPEAL',
      createdAt: '2026-05-21T00:00:00Z',
      complaints: [],
    }]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуться к обзору' }));
    const section = screen.getByText('Инстанции и судебные карточки').closest('section');
    expect(section).toBeTruthy();
    const courtTabs = within(section!);
    expect(courtTabs.getByRole('button', { name: /1-я инстанция/u })).toBeTruthy();
    expect(courtTabs.getByRole('button', { name: /Апелляция/u })).toBeTruthy();
    expect(courtTabs.getByText('1 заполнено')).toBeTruthy();

    fireEvent.click(courtTabs.getByRole('button', { name: /1-я инстанция/u }));
    expect(courtTabs.getByRole('note').textContent).toContain('Данные и результат первой инстанции пока не подтверждены');
    expect(within(courtTabs.getByText('Суд').parentElement!).getByText('Не указан')).toBeTruthy();
    expect(courtTabs.queryByText('UID-APPEAL')).toBeNull();
  });

  it('keeps a selected empty appeal visible in the court overview', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    fireEvent.click(screen.getByRole('button', { name: /Апелляция/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуться к обзору' }));

    const section = screen.getByText('Инстанции и судебные карточки').closest('section');
    expect(section).toBeTruthy();
    const courtTabs = within(section!);
    expect(courtTabs.getByRole('button', { name: /1-я инстанция/u })).toBeTruthy();
    expect(courtTabs.getByRole('button', { name: /Апелляция/u })).toBeTruthy();
  });

  it('counts a first-instance UID as recorded data even without a court number', async () => {
    vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([]);
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValueOnce([
      {
        id: 81, clientCaseId: 15, instance: 'first', instanceLabel: '1-я инстанция', judicialUid: 'UID-FIRST',
        createdAt: '2026-05-20T00:00:00Z', complaints: [],
      },
      {
        id: 82, clientCaseId: 15, instance: 'appeal', instanceLabel: 'Апелляция', courtName: 'Апелляционный суд',
        courtCaseNumber: '33-42/2026', createdAt: '2026-05-21T00:00:00Z', complaints: [],
      },
    ]);

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Вернуться к обзору' }));
    const section = screen.getByText('Инстанции и судебные карточки').closest('section');
    expect(section).toBeTruthy();
    const courtTabs = within(section!);
    expect(courtTabs.getByText('2 заполнено')).toBeTruthy();
    expect(courtTabs.queryByRole('note')).toBeNull();
  });

  it('normalizes pasted judicial identifiers and requires the source of the selected court', async () => {
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    const section = screen.getByText('Инстанции судов').closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: /Апелляция/u }));
    fireEvent.change(screen.getByPlaceholderText('63RS0018-01-2025-003508-91'), {
      target: { value: 'УИД: 63rs0018 – 01 – 2025 – 003508 – 91' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    expect(apiService.searchCaseCourtSyncCases).not.toHaveBeenCalled();
    expect(screen.getByText(/Для поиска по УИД укажите ссылку/u)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('https://...sudrf.ru/...'), {
      target: { value: 'https://test--sam.sudrf.ru/' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    await waitFor(() => expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledWith(15, {
      sourceUrl: 'https://test--sam.sudrf.ru/',
      courtCaseNumber: null,
      judicialUid: '63RS0018-01-2025-003508-91',
      courtName: null,
      instance: 'appeal',
    }));
  });

  it('offers higher court search after sync and binds only the confirmed related card', async () => {
    const uid = '54RS0001-01-2026-000001-01';
    const source = 'https://district.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=10';
    const appeal = 'https://region.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=20';
    const rows = await apiService.getCaseCourtInstances(15);
    const first = { ...rows[0], courtUrl: source, judicialUid: uid, courtName: 'Синтетический суд', courtCaseNumber: '2-11/2026' };
    const linked = { ...rows[1], id: 82, courtUrl: appeal, judicialUid: uid, courtName: 'Принимающий суд', courtCaseNumber: '33-12/2026' };
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([first, ...rows.slice(1)]);
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtUrl: source, judicialUid: uid, courtName: first.courtName, courtCaseNumber: first.courtCaseNumber }));
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValueOnce({
      clientCaseId: 15, status: 'external-sync-completed', hasCourtBinding: true, message: 'Проверка выполнена.',
      checkedAt: '2026-12-21T12:00:00Z', courtUrl: source, judicialUid: uid, higherCourtInstance: 'appeal',
    });
    const result = { providerKey: 'sudrf', sourceType: 'sudrf', sourceUrl: source, canFetch: true,
      instance: 'first', instanceLabel: 'Первая инстанция', courtName: first.courtName, courtCaseNumber: first.courtCaseNumber,
      judicialUid: uid, requiresReview: false, differences: [], summary: '', title: 'Первая карточка' };
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([result, {
      ...result, instance: 'appeal', instanceLabel: 'Апелляция', sourceUrl: appeal, relatedSourceUrl: source,
      title: 'Найденная апелляция', courtCaseNumber: linked.courtCaseNumber, courtName: linked.courtName,
    }]);
    vi.mocked(apiService.bindCaseCourtSyncCase).mockResolvedValueOnce({
      clientCaseId: 15, instance: 'appeal', providerKey: 'sudrf', sourceType: 'sudrf', courtName: first.courtName,
      courtCaseNumber: first.courtCaseNumber, courtUrl: source, judicialUid: uid, message: 'Апелляция привязана.', courtInstance: linked,
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    await screen.findAllByDisplayValue(source);
    fireEvent.click(screen.getByRole('button', { name: 'Проверить источник' }));
    const search = await screen.findByRole('button', { name: 'Проверить апелляцию по УИД' });
    expect(apiService.searchCaseCourtSyncCases).not.toHaveBeenCalled();
    fireEvent.click(search);
    const choose = await screen.findByRole('button', { name: 'Привязать инстанцию' });
    dialogMock.confirm.mockResolvedValueOnce(false);
    fireEvent.click(choose);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Привязать отдельную карточку «Апелляция»?', description: expect.stringContaining(uid),
    })));
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([first, linked, ...rows.slice(2)]);
    fireEvent.click(choose);
    await waitFor(() => expect(apiService.bindCaseCourtSyncCase).toHaveBeenCalledWith(15, expect.objectContaining({
      instance: 'appeal', relatedSourceUrl: source, sourceUrl: appeal, judicialUid: uid, confirmDifferences: true,
    })));
    await screen.findByText('Апелляция привязана.');
    expect((screen.getByPlaceholderText('https://...sudrf.ru/...') as HTMLInputElement).value).toBe(source);
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps manual appeal details across confirmed binding and reload (saved=%s)', async saved => {
    const uid = '54RS0001-01-2026-000001-01';
    const source = 'https://district.example.sudrf.ru/modules.php?name=sud_delo&name_op=case&case_id=10';
    const site = 'https://region.example.sudrf.ru/';
    const card = `${site}modules.php?name=sud_delo&name_op=case&case_id=20`;
    const rows = await apiService.getCaseCourtInstances(15);
    const details = { courtroom: 'Кабинет 305', secretaryName: 'Секретарь суда', notes: 'Вход со двора' };
    const first = { ...rows[0], id: 81, courtUrl: source, judicialUid: uid, courtCaseNumber: '2-11/2026' };
    const target = saved ? { ...rows[1], id: 82, ...details } : rows[1];
    const linked = { ...target, ...details, id: 82, courtUrl: card, judicialUid: uid,
      courtName: 'Суд апелляции', courtCaseNumber: '33-12/2026' };
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtUrl: source, judicialUid: uid }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([first, target, ...rows.slice(2)]);
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([{
      providerKey: 'sudrf', sourceType: 'sudrf', sourceUrl: card, relatedSourceUrl: source, canFetch: true,
      instance: 'appeal', instanceLabel: 'Апелляция', courtName: linked.courtName, courtCaseNumber: linked.courtCaseNumber,
      judicialUid: uid, requiresReview: false, differences: [], summary: '', title: 'Апелляция по УИД',
    }]);
    vi.mocked(apiService.bindCaseCourtSyncCase).mockResolvedValueOnce({
      clientCaseId: 15, instance: 'appeal', providerKey: 'sudrf', sourceType: 'sudrf', courtName: first.courtName!,
      courtCaseNumber: first.courtCaseNumber, courtUrl: source, judicialUid: uid, message: 'Апелляция привязана.', courtInstance: linked,
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    await screen.findAllByDisplayValue(source);
    const section = within(screen.getByText('Инстанции судов').closest('section')!);
    fireEvent.click(section.getByRole('button', { name: /Апелляция/u }));
    fireEvent.change(screen.getByPlaceholderText('https://...sudrf.ru/...'), { target: { value: site } });
    fireEvent.change(screen.getByPlaceholderText('63RS0018-01-2025-003508-91'), { target: { value: uid } });
    if (!saved) {
      fireEvent.change(section.getByLabelText('Зал / кабинет'), { target: { value: details.courtroom } });
      fireEvent.change(section.getByLabelText('Секретарь / контакты'), { target: { value: details.secretaryName } });
      fireEvent.change(section.getByLabelText('Заметки'), { target: { value: details.notes } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Найти' }));
    const choose = await screen.findByRole('button', { name: 'Привязать инстанцию' });
    expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledWith(15, expect.objectContaining({
      instance: 'appeal', sourceUrl: site, judicialUid: uid,
    }));
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([first, linked, ...rows.slice(2)]);
    const reads = vi.mocked(apiService.getCaseCourtInstances).mock.calls.length;
    fireEvent.click(choose);
    await screen.findByText('Апелляция привязана.');
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Привязать инстанцию' }));
    const payload = vi.mocked(apiService.bindCaseCourtSyncCase).mock.calls[0][1];
    expect(payload).toMatchObject({ instance: 'appeal', sourceUrl: card, relatedSourceUrl: source, judicialUid: uid });
    expect(payload.relatedDraft).toEqual(saved ? undefined : details);
    expect(payload.expectedRelatedInstanceId).toBe(saved ? 82 : undefined);
    await waitFor(() => expect(apiService.getCaseCourtInstances).toHaveBeenCalledTimes(reads + 1));
    for (const value of Object.values(details)) expect(screen.getByDisplayValue(value)).toBeTruthy();
    expect((screen.getByPlaceholderText('https://...sudrf.ru/...') as HTMLInputElement).value).toBe(card);
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
  });

  async function previewTransfer(options: { existing?: boolean; uid?: string; event?: string; dirty?: boolean } = {}) {
    const uid = '63RS0018-01-2025-003508-91';
    const sourceUrl = 'https://first.example.sudrf.ru/modules.php?name=sud_delo';
    const rows = await apiService.getCaseCourtInstances(15);
    vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
      { ...rows[0], courtUrl: sourceUrl, judicialUid: uid },
      options.existing ? { ...rows[1], id: 82, courtName: 'Ранее выбранный суд' } : rows[1], ...rows.slice(2),
    ]);
    const court = { id: 41, name: 'Областной суд', instance: 'appeal', instanceLabel: 'Апелляция',
      url: 'https://regional.example.sudrf.ru/', createdAt: '2026-10-01T00:00:00Z', isActive: true, sortOrder: 1 };
    vi.mocked(apiService.getCaseCourtDirectory).mockResolvedValue([
      court, { ...court, id: 42, instance: 'first', name: 'Районный суд' },
      { ...court, id: 43, isActive: false, name: 'Закрытый суд' },
    ]);
    vi.mocked(apiService.searchCaseCourtSyncCases).mockResolvedValueOnce([{
      providerKey: 'sudrf', sourceType: 'sudrf', sourceUrl, canFetch: true, instance: 'first', instanceLabel: 'Первая инстанция',
      courtName: rows[0].courtName!, courtCaseNumber: rows[0].courtCaseNumber!, judicialUid: options.uid ?? uid.replaceAll('-', '—'),
      requiresReview: false, differences: [], summary: '', title: 'Карточка для проверки перехода',
      previewMilestones: [{ date: '2026-12-04', title: options.event ?? 'Направлено в вышестоящую инстанцию' }],
    }]).mockResolvedValueOnce([]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    await screen.findByDisplayValue('Арбитражный суд Самарской области');
    if (options.dirty) fireEvent.change(screen.getByPlaceholderText('33а-3390/2026'), { target: { value: 'Мои правки' } });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    await screen.findByText('Карточка для проверки перехода');
    return { uid, court };
  }

  it('prepares an appeal search with only the first-instance UID and requires a new court website', async () => {
    const { uid, court } = await previewTransfer();
    fireEvent.click(screen.getByRole('button', { name: 'Подготовить поиск в апелляции' }));
    expect(screen.queryByText('Карточка для проверки перехода')).toBeNull();
    const input = screen.getByPlaceholderText('https://...sudrf.ru/...') as HTMLInputElement;
    expect(input.value).toBe('');
    expect((screen.getByPlaceholderText('33а-3390/2026') as HTMLInputElement).value).toBe('');
    expect((screen.getByPlaceholderText(uid) as HTMLInputElement).value).toBe(uid);
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledTimes(1);
    const websites = screen.getByLabelText(/Сайт суда из справочника/u, { selector: 'select' });
    expect(websites.textContent).toContain(court.name);
    expect(websites.textContent).not.toMatch(/Районный суд|Закрытый суд/u);
    fireEvent.change(websites, { target: { value: String(court.id) } });
    expect(input.value).toBe(court.url);
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));
    await waitFor(() => expect(apiService.searchCaseCourtSyncCases).toHaveBeenLastCalledWith(15, {
      sourceUrl: court.url, judicialUid: uid, courtCaseNumber: null, courtName: null, instance: 'appeal',
    }));
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
  });

  it.each([
    { existing: true }, { uid: '63RS0018-01-2025-003508-92' }, { uid: '' },
    { event: 'Жалоба подана' }, { dirty: true },
  ])('protects the court instance from an unsafe transfer %j', async options => {
    await previewTransfer(options);
    expect(screen.queryByRole('button', { name: 'Подготовить поиск в апелляции' })).toBeNull();
    if ('dirty' in options) expect((screen.getByPlaceholderText('33а-3390/2026') as HTMLInputElement).value).toBe('Мои правки');
    expect(apiService.bindCaseCourtSyncCase).not.toHaveBeenCalled();
    expect(apiService.updateCaseCourtInstance).not.toHaveBeenCalled();
  });

  it('does not include another instance details when searching an appeal court card', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase({ judicialUid: 'UID-FIRST-ONLY' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    const instancesSection = screen.getByText('Инстанции судов').closest('section');
    expect(instancesSection).toBeTruthy();
    fireEvent.click(within(instancesSection!).getByRole('button', { name: /Апелляция/u }));
    fireEvent.change(screen.getByPlaceholderText('https://...sudrf.ru/...'), {
      target: { value: 'https://example.test/appeal' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Найти/u }));

    await waitFor(() => expect(apiService.searchCaseCourtSyncCases).toHaveBeenCalledWith(15, {
      sourceUrl: 'https://example.test/appeal',
      courtCaseNumber: null,
      judicialUid: null,
      courtName: null,
      instance: 'appeal',
    }));
  });

  describe('CRT-02 court event drafts', () => {
    const eventTitle = 'Например, предварительное заседание';
    const form = () => {
      const title = screen.getByPlaceholderText<HTMLInputElement>(eventTitle);
      const grid = title.closest<HTMLElement>('.grid')!;
      const field = (name: string) => within(grid).getByText(name, { selector: 'span' }).closest('label')!;
      const select = (name: string) => field(name).querySelector('select')!;
      return {
        title, type: select('Тип'), status: select('Статус'), document: select('Документ'), court: select('Суд'),
        date: grid.querySelector<HTMLInputElement>('input[type="datetime-local"]')!,
        result: field('Итог').querySelector('input')!,
        add: within(grid).getByRole('button', { name: 'Добавить' }),
      };
    };
    const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
    const selectInstance = (name: RegExp) => {
      const section = screen.getByText('Инстанции судов').closest('section')!;
      fireEvent.click(within(section).getByRole('button', { name }));
    };

    it('keeps all seven fields per instance, rejects detached inputs and clears only the submitted draft', async () => {
      await openCourtCommands();
      const first = form();
      change(first.title, 'Черновик первой');
      change(first.date, '2026-09-24T12:00');
      change(first.type, 'movement');
      change(first.status, 'completed');
      change(first.result, 'Направлено');
      change(first.document, '7');
      change(first.court, '71');
      selectInstance(/^Апелляция/u);
      const appeal = form();
      expect(first.title.isConnected).toBe(false);
      fireEvent.click(first.add);
      change(first.title, 'Устаревший ввод');
      expect([appeal.title.value, appeal.date.value, appeal.type.value, appeal.status.value,
        appeal.result.value, appeal.document.value, appeal.court.value]).toEqual(['', '', 'hearing', 'scheduled', '', '', '']);
      fireEvent.click(appeal.add);
      expect(apiService.createCaseCourtEvent).not.toHaveBeenCalled();
      change(appeal.title, 'Черновик апелляции');
      change(appeal.date, '2026-09-25T12:00');
      selectInstance(/^1-я инстанция/u);
      const restored = form();
      expect([restored.title.value, restored.date.value, restored.type.value, restored.status.value,
        restored.result.value, restored.document.value, restored.court.value])
        .toEqual(['Черновик первой', '2026-09-24T12:00', 'movement', 'completed', 'Направлено', '7', '71']);
      selectInstance(/^Апелляция/u);
      vi.mocked(apiService.createCaseCourtEvent).mockResolvedValue(createJournalEvent({ courtInstance: 'appeal' }));
      fireEvent.click(form().add);
      await screen.findByText('Судебное событие добавлено.');
      await act(async () => {});
      expect(apiService.createCaseCourtEvent).toHaveBeenCalledExactlyOnceWith(15, expect.objectContaining({
        courtInstance: 'appeal', courtId: undefined, title: 'Черновик апелляции', eventType: 'hearing',
        movementStatus: 'scheduled', resultSummary: undefined, clientCaseDocumentId: undefined,
        scheduledAt: expect.stringContaining('2026-09-25'), courtName: undefined, courtCaseNumber: undefined, courtroom: undefined,
      }));
      expect(form().title.value).toBe('');
      selectInstance(/^1-я инстанция/u);
      expect(form().title.value).toBe('Черновик первой');
      expect(form().court.value).toBe('71');
    });

    it('uses the selected directory court without old court details and rejects an unrelated response', async () => {
      prepareCourtLinks(81, linkedCaseUrl, linkedCaseUrl);
      const first = (await apiService.getCaseCourtInstances(15))[0];
      vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([{ ...first, courtroom: 'Старый зал' }]);
      vi.mocked(apiService.createCaseCourtEvent).mockResolvedValue(createJournalEvent({ courtId: 71, courtInstance: 'appeal', title: 'Чужой результат' }));
      await openCourtCommands();
      const fields = form();
      change(fields.title, 'Свой ввод');
      change(fields.court, '71');
      change(fields.date, '2026-09-24T12:00');
      fireEvent.click(fields.add);
      await screen.findByText(/Не удалось подтвердить событие текущей инстанции/u);
      expect(apiService.createCaseCourtEvent).toHaveBeenCalledExactlyOnceWith(15, expect.objectContaining({
        courtInstance: 'first', courtId: 71, courtName: 'Арбитражный суд города Москвы',
        courtCaseNumber: undefined, courtroom: undefined,
      }));
      expect(form().title.value).toBe('Свой ввод');
      expect(screen.queryByText('Судебное событие добавлено.')).toBeNull();
      expect(screen.queryByText('Чужой результат')).toBeNull();
    });

    it('does not copy case details from a URL shared by two instances', async () => {
      vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtUrl: linkedCaseUrl, courtroom: 'Зал дела' }));
      const [first, appeal] = await apiService.getCaseCourtInstances(15);
      vi.mocked(apiService.getCaseCourtInstances).mockResolvedValue([
        { ...first, id: 81, courtUrl: linkedCaseUrl },
        { ...appeal, id: 82, courtUrl: ` ${linkedCaseUrl} ` },
      ]);
      vi.mocked(apiService.createCaseCourtEvent).mockResolvedValue(createJournalEvent({ courtInstance: 'appeal' }));
      await openCourtCommands();
      selectInstance(/^Апелляция/u);
      const fields = form();
      change(fields.date, '2026-09-25T12:00');
      fireEvent.click(fields.add);
      await screen.findByText('Судебное событие добавлено.');
      expect(apiService.createCaseCourtEvent).toHaveBeenCalledExactlyOnceWith(15, expect.objectContaining({
        courtInstance: 'appeal', courtName: undefined, courtCaseNumber: undefined, courtroom: undefined,
      }));
    });

    it('preserves a draft across tabs but requires a replacement for a court from another instance', async () => {
      await openCourtCommands();
      const fields = form();
      change(fields.court, '71');
      change(fields.title, 'Приостановленный ввод');
      change(fields.date, '2026-09-25T12:00');
      fireEvent.click(screen.getByRole('button', { name: 'События' }));
      await screen.findByLabelText('Журнал событий дела');
      const [court] = await apiService.getCaseCourtDirectory(false);
      vi.mocked(apiService.getCaseCourtDirectory).mockResolvedValue([{ ...court, instance: 'appeal' }]);
      fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
      await screen.findByPlaceholderText(eventTitle);
      await waitFor(() => expect(form().add.matches(':disabled')).toBe(false));
      expect(form().title.value).toBe('Приостановленный ввод');
      fireEvent.click(form().add);
      expect(await screen.findByText(/Выберите суд текущей инстанции заново/u)).toBeTruthy();
      expect(apiService.createCaseCourtEvent).not.toHaveBeenCalled();
      change(form().court, '');
      fireEvent.click(form().add);
      await screen.findByText('Судебное событие добавлено.');
      expect(apiService.createCaseCourtEvent).toHaveBeenCalledExactlyOnceWith(15, expect.objectContaining({
        courtInstance: 'first', courtId: undefined, courtCaseNumber: 'А55-12345/2026',
      }));
    });

    it.each(['case', 'login', 'rights'] as const)('forgets drafts and ignores a pending result on %s replacement', async reason => {
      const session = documentCopyTestSession();
      onTestFinished(() => session.restore());
      let finish!: (item: ClientCaseCourtEvent) => void;
      vi.mocked(apiService.createCaseCourtEvent).mockReturnValue(new Promise(resolve => { finish = resolve; }));
      vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id }));
      const view = await openCourtCommands();
      const old = form();
      change(old.title, 'Только старый владелец');
      change(old.date, '2026-09-25T12:00');
      fireEvent.click(old.add);
      await waitFor(() => expect(apiService.createCaseCourtEvent).toHaveBeenCalledOnce());
      if (reason === 'login') session.replace();
      const caseId = reason === 'case' ? 16 : 15;
      view.rerender(<CaseDetailPage caseId={caseId} onBack={vi.fn()} canEdit={reason !== 'rights'} />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
      await screen.findByPlaceholderText(eventTitle);
      await act(async () => {});
      expect(form().title.value).toBe('');
      expect(form().date.value).toBe('');
      expect(form().title.disabled).toBe(reason === 'rights');
      if (reason !== 'rights') change(form().title, 'Текущий ввод');
      await act(async () => { finish(createJournalEvent({ title: 'Старый ответ' })); });
      expect(form().title.value).toBe(reason === 'rights' ? '' : 'Текущий ввод');
      expect(screen.queryByText('Судебное событие добавлено.')).toBeNull();
      expect(screen.queryByText('Старый ответ')).toBeNull();
    });

    it('keeps the timeline across instances and the selected event list read-only', async () => {
      vi.mocked(apiService.getCaseCourtEvents).mockResolvedValue([
        createJournalEvent({ id: 81, eventType: 'movement', title: 'Передача в апелляцию' }),
        createJournalEvent({ id: 82, courtInstance: 'appeal', courtInstanceLabel: 'Апелляция', eventType: 'movement', title: 'Материалы приняты' }),
      ]);
      await openCourtCommands(false);
      selectInstance(/^Апелляция/u);
      const events = within(screen.getByText('Судебные события').closest('section')!);
      expect(await events.findByText('Материалы приняты')).toBeTruthy();
      expect(events.queryByText('Передача в апелляцию')).toBeNull();
      const timeline = within(screen.getByText('Судебная хронология').closest('section')!);
      expect(timeline.getByText('Движение дела · Передача в апелляцию')).toBeTruthy();
      expect(timeline.getByText('Движение дела · Материалы приняты')).toBeTruthy();
      expect(form().add.matches(':disabled')).toBe(true);
      expect(apiService.createCaseCourtEvent).not.toHaveBeenCalled();
    });
  });

  it('does not copy first-instance court details into a new appeal event', async () => {
    vi.mocked(apiService.createCaseCourtEvent).mockResolvedValue(createJournalEvent({ courtInstance: 'appeal' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Суд' }));
    const instancesSection = screen.getByText('Инстанции судов').closest('section');
    expect(instancesSection).toBeTruthy();
    fireEvent.click(within(instancesSection!).getByRole('button', { name: /Апелляция/u }));

    const titleInput = screen.getByPlaceholderText('Например, предварительное заседание');
    const eventForm = titleInput.closest('.grid');
    expect(eventForm).toBeTruthy();
    fireEvent.change(titleInput, { target: { value: 'Заседание апелляции' } });
    fireEvent.change(eventForm!.querySelector('input[type="datetime-local"]')!, {
      target: { value: '2026-09-25T10:00' },
    });
    const submit = within(eventForm as HTMLElement).getByRole<HTMLButtonElement>('button', { name: 'Добавить' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);

    await waitFor(() => expect(apiService.createCaseCourtEvent).toHaveBeenCalledWith(15, expect.objectContaining({
      courtInstance: 'appeal',
      title: 'Заседание апелляции',
      courtName: undefined,
      courtCaseNumber: undefined,
      courtroom: undefined,
    })));
  });

  it('calculates a procedural deadline and shows calculation details', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Рассчитать/u }));

    await waitFor(() => {
      expect(apiService.calculateCaseProceduralDeadline).toHaveBeenCalledWith({
        startAt: '2026-05-20T09:30:00Z',
        rule: 'workingDays',
        monthsToAdd: 0,
        daysToAdd: 5,
        rollForwardToWorkingDay: true,
      });
      expect(screen.getByDisplayValue('2026-06-10')).toBeTruthy();
      expect(screen.getByText('Дата процессуального срока рассчитана.')).toBeTruthy();
      expect(screen.getByText('Расчет срока: 20.05.2026 → 10.06.2026')).toBeTruthy();
      expect(screen.getAllByText(/Базовая дата: 09.06.2026/u).length).toBeGreaterThan(0);
      expect(screen.getByText('Пропущено нерабочих дней: 2')).toBeTruthy();
      expect(screen.getByText('Перенос: 1 дн.')).toBeTruthy();
    });
  });

  it('records a manual court check with a comment from the court tab', async () => {
    dialogMock.prompt.mockResolvedValueOnce('Проверено по телефону суда');
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValueOnce({
      clientCaseId: 15,
      status: 'manual-check-recorded',
      hasCourtBinding: true,
      message: 'Ручная проверка судебного источника зафиксирована без автоматического обновления. Комментарий: Проверено по телефону суда.',
      checkedAt: '2026-05-18T10:00:00Z',
      checkedByUserId: 7,
      checkedByUserName: 'Кожеваткин Андрей Владимирович',
      courtName: 'Арбитражный суд Самарской области',
      courtCaseNumber: 'А55-12345/2026',
      courtUrl: 'https://kad.arbitr.ru/card',
    });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: /Зафиксировать вручную/u }));

    await waitFor(() => {
      expect(apiService.runCaseCourtSync).toHaveBeenCalledWith(15, {
        manualOnly: true,
        comment: 'Проверено по телефону суда',
      });
    });
    expect(screen.getByText(/Комментарий: Проверено по телефону суда/u)).toBeTruthy();
  });

  it('copies a direct case link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('http://localhost:3000/cases/15');
    });
    expect(screen.getByRole('button', { name: 'Ссылка скопирована' })).toBeTruthy();
  });
  it('nested parent boundary: a pending writ upload blocks saving the full editor',async()=>{
    let finish!: (row:ClientCaseDocument)=>void;vi.mocked(apiService.uploadCaseDocument).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit/>);await screen.findByText('ЗЕМЦОВ - банкротство');fireEvent.click(screen.getByRole('button',{name:'Редактировать дело'}));await screen.findByLabelText('Загрузить скан исполнительного листа');fireEvent.change(screen.getByLabelText('Стратегия и план действий'),{target:{value:'Ручная позиция во время скана'}});fireEvent.change(screen.getByLabelText('Загрузить скан исполнительного листа'),{target:{files:[new File(['x'],'writ.pdf')]}});await waitFor(()=>expect(apiService.uploadCaseDocument).toHaveBeenCalledOnce());for(const button of screen.getAllByRole('button',{name:/Сохранить дело/})){expect(button).toHaveProperty('disabled',true);fireEvent.click(button);}expect(apiService.updateCaseV2).not.toHaveBeenCalled();await act(async()=>finish(createCaseDocument({documentType:'Исполнительный лист',status:'Получен'})));await waitFor(()=>expect(screen.getAllByRole('button',{name:/Сохранить дело/}).every(button=>!(button as HTMLButtonElement).disabled)).toBe(true));expect(screen.getByLabelText('Стратегия и план действий')).toHaveProperty('value','Ручная позиция во время скана');
  });
  it('nested parent boundary: revoked edit access prevents old writ followup reads',async()=>{
    let finish!:(row:ClientCaseDocument)=>void;vi.mocked(apiService.uploadCaseDocument).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));const props={caseId:15,onBack:vi.fn(),canEdit:true};const view=render(<CaseDetailPage {...props}/>);await screen.findByText('ЗЕМЦОВ - банкротство');fireEvent.click(screen.getByRole('button',{name:'Редактировать дело'}));fireEvent.change(await screen.findByLabelText('Загрузить скан исполнительного листа'),{target:{files:[new File(['x'],'writ.pdf')]}});view.rerender(<CaseDetailPage {...props} canEdit={false}/>);await act(async()=>{});const reads=vi.mocked(apiService.getCaseDocuments).mock.calls.length;await act(async()=>finish(createCaseDocument({documentType:'Исполнительный лист',status:'Получен'})));expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(reads);expect(screen.queryByRole('heading',{name:'Редактирование дела'})).toBeNull();
  });
  it('nested parent boundary: an already started writ refresh cannot replace files after revocation',async()=>{
    let revoked=false;let finish!:(rows:ClientCaseDocument[])=>void;const refresh=new Promise<ClientCaseDocument[]>(resolve=>{finish=resolve;});vi.mocked(apiService.getCaseDocuments).mockImplementation(async()=>revoked?[]:vi.mocked(apiService.uploadCaseDocument).mock.calls.length?refresh:[]);const props={caseId:15,onBack:vi.fn(),canEdit:true};const view=render(<CaseDetailPage {...props}/>);await screen.findByText('ЗЕМЦОВ - банкротство');fireEvent.click(screen.getByRole('button',{name:'Документы'}));await act(async()=>{});fireEvent.click(screen.getByRole('button',{name:'Редактировать дело'}));fireEvent.change(await screen.findByLabelText('Загрузить скан исполнительного листа'),{target:{files:[new File(['x'],'writ.pdf')]}});await waitFor(()=>expect(vi.mocked(apiService.getCaseDocuments).mock.calls.length).toBeGreaterThanOrEqual(2));const signal=vi.mocked(apiService.getCaseDocuments).mock.calls.slice().reverse().find(([,signal])=>!!signal)?.[1];revoked=true;view.rerender(<CaseDetailPage {...props} canEdit={false}/>);expect(signal?.aborted).toBe(true);await act(async()=>finish([createCaseDocument({originalFileName:'ПРЕЖНИЙ СПИСОК.pdf'})]));expect(screen.getByRole('heading',{name:'Документы дела'})).toBeTruthy();expect(document.body.textContent).not.toContain('ПРЕЖНИЙ СПИСОК.pdf');
  });
  it('nested parent boundary: old full-editor save cannot replace another case',async()=>{
    let finish!:(value:ClientCase)=>void;vi.mocked(apiService.updateCaseV2).mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));vi.mocked(apiService.getCaseV2).mockImplementation(async id=>createCase({id,title:id===16?'Следующее дело':'ЗЕМЦОВ - банкротство'}));const props={caseId:15,onBack:vi.fn(),canEdit:true};const view=render(<CaseDetailPage {...props}/>);await screen.findByText('ЗЕМЦОВ - банкротство');fireEvent.click(screen.getByRole('button',{name:'Редактировать дело'}));fireEvent.click((await screen.findAllByRole('button',{name:/Сохранить дело/}))[0]);await waitFor(()=>expect(apiService.updateCaseV2).toHaveBeenCalledOnce());view.rerender(<CaseDetailPage {...props} caseId={16}/>);await act(async()=>{});await act(async()=>finish(createCase({title:'ПРЕЖНИЙ ОТВЕТ СОХРАНЕНИЯ'})));expect(document.body.textContent).not.toContain('ПРЕЖНИЙ ОТВЕТ СОХРАНЕНИЯ');expect(screen.queryByText('Карточка дела обновлена.')).toBeNull();
  });

  it.each(['hearing', 'appeal'] as const)('task child bridge: %s ignores completion after the parent access key changes', async kind => {
    let finish!: (value: never) => void; const pending = new Promise<never>(resolve => { finish = resolve; });
    if (kind === 'hearing') vi.mocked(apiService.createTaskJournalItem).mockReturnValueOnce(pending);
    else vi.mocked(apiService.createCaseAppealTask).mockReturnValueOnce(pending);
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt: '2099-10-20T15:00:00Z', courtDecisionAt: '2026-09-20', appealDeadlineAt: '2099-10-20' }));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true, canViewTasks: true, canCreateTasks: true, taskAccessKey: 'before', onOpenTask: vi.fn() };
    const view = render(<CaseDetailPage {...props} />); await screen.findByText('ЗЕМЦОВ - банкротство');
    if (kind === 'hearing') fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: kind === 'hearing' ? 'Запланировать командировку' : 'Обжаловать — создать задачу' }));
    if (kind === 'hearing') await waitFor(() => expect(apiService.createTaskJournalItem).toHaveBeenCalledTimes(1));
    view.rerender(<CaseDetailPage {...props} taskAccessKey="after" canViewTasks={false} canCreateTasks={false} canEdit={false} />); await act(async () => {});
    const reads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    await act(async () => finish((kind === 'hearing' ? { id: 91, clientCaseId: 15 } : { id: 8, caseId: 15, choice: 'appeal', taskId: 91, decidedAt: '2026-11-02T00:00:00Z' }) as never));
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(reads); expect(screen.queryByRole('button', { name: 'Открыть задачу' })).toBeNull();
  });
  it('task child bridge: appeal remains available with case edit but without generic task creation', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtDecisionAt: '2026-09-20', appealDeadlineAt: '2099-10-20' }));
    vi.mocked(apiService.createCaseAppealTask).mockResolvedValue({ id: 8, caseId: 15, choice: 'appeal', taskId: 91, decidedAt: '2026-11-02T00:00:00Z' });
    const open = vi.fn(); render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canViewTasks={false} canCreateTasks={false} onOpenTask={open} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Обжаловать — создать задачу' })); await screen.findByText(/Решено обжаловать/); expect(apiService.createCaseAppealTask).toHaveBeenCalledOnce(); expect(screen.queryByRole('button', { name: 'Открыть задачу' })).toBeNull(); expect(open).not.toHaveBeenCalled();
  });

  it('recovery parent bridge: allocation completion cannot refresh a new full-page case',async()=>{
    let finish!:()=>void;vi.mocked(apiService.setCourtRecoveryPayment).mockReset().mockReturnValueOnce(new Promise<void>(resolve=>{finish=resolve;}));vi.mocked(apiService.getCourtRecoveries).mockResolvedValue({awardedAmount:100000,receivedAmount:0,remainingAmount:100000,linkedPayments:[],availablePayments:[{paymentId:7,date:'2026-09-24',description:'Поступление',paidAmount:25000,allocatedAmount:null,effectiveAmount:0,warning:null}],hasMoreAvailablePayments:false,hasCompletePaymentVisibility:true});vi.mocked(apiService.getCaseV2).mockImplementation(async id=>createCase({id,courtAwardedAmount:100000}));const props={caseId:15,onBack:vi.fn(),canViewFinance:true,canEdit:true};const view=render(<CaseDetailPage {...props}/>);fireEvent.change(await screen.findByRole('combobox',{name:'Платёж для взыскания'}),{target:{value:'7'}});fireEvent.click(screen.getByRole('button',{name:'Сохранить связь'}));await waitFor(()=>expect(apiService.setCourtRecoveryPayment).toHaveBeenCalledExactlyOnceWith(15,7,25000));view.rerender(<CaseDetailPage {...props} caseId={16}/>);await act(async()=>{});const reads=vi.mocked(apiService.getCourtRecoveries).mock.calls.length;await act(async()=>finish());expect(apiService.getCourtRecoveries).toHaveBeenCalledTimes(reads);expect(screen.queryByText(/Связь с платежом сохранена/)).toBeNull();
  });

  it.each(['login', 'actor', 'logout'] as const)('page read owner baseline: ignores a late case after %s before React renders', async (change) => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let resolve!: (value: ClientCase) => void;
    vi.mocked(apiService.getCaseV2).mockReturnValue(new Promise<ClientCase>(done => { resolve = done; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    session.replace(change);
    await act(async () => { resolve(createCase({ title: 'Прежнее закрытое дело' })); });
    expect(screen.queryByText('Прежнее закрытое дело')).toBeNull();
    expect(apiService.markCaseActivity).not.toHaveBeenCalled();
  });

  it('page read owner baseline: discards the old page and reloads on a role change', async () => {
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCaseV2).mockReturnValue(new Promise(() => {}));
    detailAuth.user = { id: 7, role: { id: 20 } };
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    expect(screen.queryByText('ЗЕМЦОВ - банкротство')).toBeNull();
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
  });

  it.each(['role', 'access', 'finance', 'edit', 'department'] as const)('page read owner: aborts previous reads and hides an old editor after %s changes', async change => {
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canViewFinance caseAccessKey="first" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Прежний секретный черновик' } });
    const signal = vi.mocked(apiService.getCaseV2).mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    vi.mocked(apiService.getCaseV2).mockReturnValue(new Promise(() => {}));
    if (change === 'role') detailAuth.user = { id: 7, role: { id: 20 } };
    if (change === 'department') Object.assign(detailAuth.user, { departmentId: 20 });
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={change !== 'edit'} canViewFinance={change !== 'finance'} caseAccessKey={change === 'access' ? 'second' : 'first'} />);
    expect(screen.queryByDisplayValue('Прежний секретный черновик')).toBeNull();
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('page read owner: preserves the current editor and request counts through a token refresh and harmless parent render', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Текущий черновик' } });
    const counts = [vi.mocked(apiService.getCaseV2).mock.calls.length, vi.mocked(apiService.getActResponsibles).mock.calls.length, vi.mocked(apiService.getCaseDocumentTemplates).mock.calls.length];
    session.refresh();
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit backLabel="К списку" />);
    expect(screen.getByDisplayValue('Текущий черновик')).toBeTruthy();
    expect([vi.mocked(apiService.getCaseV2).mock.calls.length, vi.mocked(apiService.getActResponsibles).mock.calls.length, vi.mocked(apiService.getCaseDocumentTemplates).mock.calls.length]).toEqual(counts);
  });

  it('page read owner: recovers the current lifetime in StrictMode and records a loaded case only once', async () => {
    render(<StrictMode><CaseDetailPage caseId={15} onBack={vi.fn()} /></StrictMode>);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(apiService.markCaseActivity).toHaveBeenCalledTimes(1));
    const calls = vi.mocked(apiService.getCaseV2).mock.calls;
    expect(calls.at(-1)?.[1]?.signal?.aborted).toBe(false);
    expect(calls.slice(0, -1).every(call => call[1]?.signal?.aborted)).toBe(true);
  });

  it.each(['same session', 'new login'] as const)('revokes only the confirmed version in a %s', async (boundary) => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const status = {
      publicId: 'e1bad13a-009c-4513-8a78-aae2808f92af', version: 2, status: 'pending',
      recipientName: 'Тестовый получатель', recipientEmail: 'client@example.test', recipientType: 'client',
      createdAt: '2026-12-05T10:00:00Z', expiresAt: '2026-12-08T10:00:00Z',
    };
    const flags = await apiService.getFeatureFlags();
    vi.mocked(apiService.getFeatureFlags).mockResolvedValue({ ...flags, legal: { ...flags.legal, externalWorkOrderApproval: true } });
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
    vi.mocked(apiService.getExternalWorkOrderApproval).mockResolvedValue(status);
    vi.mocked(apiService.revokeExternalWorkOrderApproval).mockResolvedValue(undefined);
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValueOnce(new Promise(resolve => { approve = resolve; }));

    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Отозвать ссылку' }));
    expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Отозвать ссылку на версию 2?' }));
    if (boundary === 'new login') session.replace();
    await act(async () => approve(true));

    if (boundary === 'new login') {
      expect(apiService.revokeExternalWorkOrderApproval).not.toHaveBeenCalled();
    } else {
      expect(apiService.revokeExternalWorkOrderApproval).toHaveBeenCalledExactlyOnceWith(15, status.publicId, expect.any(AbortSignal));
      expect(await screen.findByText('Внешняя ссылка отозвана.')).toBeTruthy();
    }
  });

  it('checks the selected revocation after a timeout and keeps the replacement link active', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const selected = {
      publicId: 'e1bad13a-009c-4513-8a78-aae2808f92af', version: 2, status: 'pending',
      recipientName: 'Прежний получатель', recipientEmail: 'previous@example.test', recipientType: 'client',
      createdAt: '2026-12-05T10:00:00Z', expiresAt: '2026-12-08T10:00:00Z',
    };
    const latest = {
      ...selected, publicId: 'e1bad13a-009c-4513-8a78-aae2808f92b0', version: 3,
      recipientName: 'Новый получатель', recipientEmail: 'current@example.test',
    };
    const flags = await apiService.getFeatureFlags();
    vi.mocked(apiService.getFeatureFlags).mockResolvedValue({ ...flags, legal: { ...flags.legal, externalWorkOrderApproval: true } });
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue(publicationWorkOrder());
    vi.mocked(apiService.getExternalWorkOrderApproval).mockResolvedValueOnce(selected).mockResolvedValue(latest);
    vi.mocked(apiService.getExternalWorkOrderApprovalHistory)
      .mockRejectedValueOnce(new Error('История недоступна'))
      .mockResolvedValue({ items: [{ ...selected, status: 'revoked' }], nextBeforeVersion: null });
    let finish!: () => void;
    vi.mocked(apiService.revokeExternalWorkOrderApproval).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const revoke = await screen.findByRole('button', { name: 'Отозвать ссылку' });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    await act(async () => { fireEvent.click(revoke); });
    const command = vi.mocked(apiService.revokeExternalWorkOrderApproval).mock.calls[0][2];
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(command?.aborted).toBe(true);
    expect(apiService.getExternalWorkOrderApprovalHistory).toHaveBeenCalledExactlyOnceWith(15, 3, expect.any(AbortSignal));
    expect(screen.getByText('Не удалось проверить отзыв ссылки. Повторите проверку состояния.')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Проверить отзыв ссылки' })); });
    expect(apiService.getExternalWorkOrderApprovalHistory).toHaveBeenCalledTimes(2);
    expect(apiService.revokeExternalWorkOrderApproval).toHaveBeenCalledOnce();
    expect(screen.getByText('Внешняя ссылка отозвана.')).toBeTruthy();
    expect(screen.getByText(/Новый получатель · current@example.test/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Отозвать ссылку' })).toBeTruthy();
    await act(async () => { finish(); });
    expect(screen.getByText(/Новый получатель · current@example.test/)).toBeTruthy();
  });

  it('retries the current external approval status without reloading the work order or losing the recipient', async () => {
    const flags = await apiService.getFeatureFlags();
    vi.mocked(apiService.getFeatureFlags).mockResolvedValue({ ...flags, legal: { ...flags.legal, externalWorkOrderApproval: true } });
    vi.mocked(apiService.getCaseWorkOrder).mockResolvedValue({
      ...publicationWorkOrder(),
      items: [{ id: 41, clientCaseWorkOrderId: 31, serviceName: 'Тестовая услуга', description: null,
        executorUserId: null, executorName: null, dueDate: null, quantity: 1, unitPrice: 35, totalAmount: 35, sortOrder: 1 }],
    });
    const stale = {
      publicId: 'e1bad13a-009c-4513-8a78-aae2808f92af', version: 2, status: 'pending',
      recipientName: 'Прежний получатель', recipientEmail: 'previous@example.test', recipientType: 'client',
      createdAt: '2026-12-05T10:00:00Z', expiresAt: '2026-12-08T10:00:00Z',
    };
    const current = { ...stale, publicId: 'e1bad13a-009c-4513-8a78-aae2808f92b0', version: 3, recipientName: 'Новый получатель' };
    let finish!: (value: typeof stale) => void;
    const read = vi.mocked(apiService.getExternalWorkOrderApproval);
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(current);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const tab = await screen.findByRole('button', { name: 'Заказ-наряд' });
    vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.click(tab); });
      const recipient = screen.getByPlaceholderText('Email получателя');
      fireEvent.change(screen.getByPlaceholderText('ФИО получателя'), { target: { value: 'Тестовое имя' } });
      fireEvent.change(recipient, { target: { value: 'draft@example.test' } });
      const signal = read.mock.calls[0][1]?.signal;
      const workOrderReads = vi.mocked(apiService.getCaseWorkOrder).mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(signal?.aborted).toBe(true);
      expect(screen.getByText('Сведения о внешнем согласовании не успели загрузиться.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Предпросмотр' })).toHaveProperty('disabled', true);
      expect(screen.queryByRole('button', { name: 'Отозвать ссылку' })).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Обновить сведения о согласовании' }));
      });
      expect(screen.getByText('Версия 3')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Предпросмотр' })).toHaveProperty('disabled', false);
      expect(recipient).toHaveProperty('value', 'draft@example.test');
      expect(read).toHaveBeenCalledTimes(2);
      expect(apiService.getCaseWorkOrder).toHaveBeenCalledTimes(workOrderReads);
      await act(async () => { finish(stale); });
      expect(screen.queryByText('Версия 2')).toBeNull();
      expect(apiService.createExternalWorkOrderApproval).not.toHaveBeenCalled();
      expect(apiService.revokeExternalWorkOrderApproval).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('page read owner: does not continue external-approval reads after a new login before React renders', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let resolve!: (value: Awaited<ReturnType<typeof apiService.getFeatureFlags>>) => void;
    vi.mocked(apiService.getFeatureFlags).mockReturnValue(new Promise(done => { resolve = done; }));
    window.sessionStorage.setItem(detailViewStateKey(15), JSON.stringify({ activeTab: 'workOrder' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(apiService.getFeatureFlags).toHaveBeenCalledTimes(2));
    session.replace();
    await act(async () => { resolve({ legal: { externalWorkOrderApproval: true } } as Awaited<ReturnType<typeof apiService.getFeatureFlags>>); });
    expect(apiService.getExternalWorkOrderApproval).not.toHaveBeenCalled();
  });

  it('page read owner: isolates saved tab preferences per actor and ignores unowned legacy preferences', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    window.sessionStorage.setItem('pp.case-detail.15.view.v1', JSON.stringify({ activeTab: 'conversation', participantRole: 'Прежняя роль' }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(apiService.getCaseConversation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Переписка/ }));
    await waitFor(() => expect(apiService.getCaseConversation).toHaveBeenCalledTimes(1));
    const oldKey = detailViewStateKey(15);
    expect(JSON.parse(window.sessionStorage.getItem(oldKey)!).activeTab).toBe('conversation');
    session.replace('actor');
    detailAuth.user = { id: 8, role: { id: 10 } };
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(JSON.parse(window.sessionStorage.getItem(detailViewStateKey(15))!).activeTab).toBe('overview');
    expect(JSON.parse(window.sessionStorage.getItem(oldKey)!).activeTab).toBe('conversation');
    expect(apiService.getCaseConversation).toHaveBeenCalledTimes(1);
  });

  it('page read owner: does not repeat a view write on an access reload but records a new login', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} caseAccessKey="first" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(apiService.markCaseActivity).toHaveBeenCalledTimes(1));
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} caseAccessKey="second" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(apiService.markCaseActivity).toHaveBeenCalledTimes(1);
    session.replace();
    view.rerender(<CaseDetailPage caseId={15} onBack={vi.fn()} caseAccessKey="second" />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => expect(apiService.markCaseActivity).toHaveBeenCalledTimes(2));
  });

  it('header owner baseline: readonly view hides editing and cannot archive the case', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.queryByRole('button', { name: 'Редактировать дело' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Сохранить$/u })).toBeNull();
    expect(screen.getByRole('button', { name: /^Архив$/u })).toHaveProperty('disabled', true);
    expect(screen.queryByLabelText('Стадия дела')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Архив$/u }));
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
  });

  it('header owner baseline: reserves a write synchronously before a second click', async () => {
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    const save = screen.getByRole('button', { name: /^Сохранить$/u });
    act(() => { fireEvent.click(save); fireEvent.click(save); });
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
  });

  it('header owner baseline: a header write excludes review and editor actions', async () => {
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить проверку позиции' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(apiService.reviewCasePosition).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
  });

  it('header owner baseline: old access prompt cannot send for a previous page', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('Дело скрыто'));
    let finish!: (value: string | null) => void;
    dialogMock.prompt.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /Запросить доступ/u }));
    view.rerender(<CaseDetailPage {...props} caseId={16} />);
    await act(async () => finish('Причина старого дела'));
    expect(apiService.requestCaseAccess).not.toHaveBeenCalled();
  });

  it('header owner baseline: blank access reason is not sent', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('Дело скрыто'));
    dialogMock.prompt.mockResolvedValue('   ');
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Запросить доступ/u }));
    await act(async () => {});
    expect(apiService.requestCaseAccess).not.toHaveBeenCalled();
  });

  it('header owner baseline: unavailable clipboard does not report a copied link', async () => {
    const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    onTestFinished(() => { if (old) Object.defineProperty(navigator, 'clipboard', old); else Reflect.deleteProperty(navigator, 'clipboard'); });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Ссылка скопирована' })).toBeNull();
  });

  it('header owner: keeps one reservation through the authoritative post-write GET', async () => {
    let finish!: (value: ClientCase) => void;
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase()).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /^Архив$/u })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Обновить' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: /^Архив$/u }));
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
    await act(async () => finish(createCase({ stage: 'Актуальная стадия' })));
    expect(screen.getByLabelText('Стадия дела')).toHaveProperty('value', 'Актуальная стадия');
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', false);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
  });

  it.each(['write', 'read', 'zero'] as const)('header owner: %s uncertainty requires a read without repeating the write', async kind => {
    if (kind === 'write') vi.mocked(apiService.bulkUpdateCases).mockRejectedValueOnce(new Error('Ответ сохранения потерян'));
    if (kind === 'zero') vi.mocked(apiService.bulkUpdateCases).mockResolvedValueOnce({ updated: 0, requested: 1 });
    if (kind === 'read') vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase()).mockRejectedValueOnce(new Error('Не удалось перечитать дело'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: 'Несохранённый ввод' } });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Обновить' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Стадия дела')).toHaveProperty('value', 'Несохранённый ввод');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
    const reads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(reads + 1));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', false));
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
  });

  it.each(['case', 'role', 'edit', 'login'] as const)('header owner: an old write cannot refresh after %s changes', async change => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let finish!: (value: { updated: number; requested: number }) => void;
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} />);
    await screen.findByText('Дело 15');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    if (change === 'role') detailAuth.user = { id: 7, role: { id: 44 } };
    if (change === 'login') session.replace();
    if (change !== 'login') { view.rerender(<CaseDetailPage {...props} caseId={change === 'case' ? 16 : 15} canEdit={change !== 'edit'} />); await screen.findByText(change === 'case' ? 'Дело 16' : 'Дело 15'); }
    const reads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    await act(async () => finish({ updated: 1, requested: 1 }));
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(reads);
    expect(screen.queryByText('Этап дела изменён')).toBeNull();
  });

  it('header owner: rejects a post-write GET for another case', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase()).mockResolvedValue(createCase({ id: 16, title: 'Чужой ответ' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await screen.findByText('Не удалось подтвердить данные текущего дела. Обновите карточку.');
    expect(screen.queryByText('Чужой ответ')).toBeNull();
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
  });

  it('header owner: primary reads cannot admit another case or mark its activity', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ id: 16, title: 'Чужой ответ' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('Не удалось подтвердить данные текущего дела.');
    expect(screen.queryByText('Чужой ответ')).toBeNull();
    expect(apiService.markCaseActivity).not.toHaveBeenCalled();
  });

  it.each(['case', 'role', 'edit', 'login'] as const)('header owner: cancels the inactivity prompt after %s changes', async change => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let finish!: (reason: string | null) => void;
    dialogMock.prompt.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id }));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByLabelText('Учитывать дело в автоконтроле'));
    const signal = dialogMock.prompt.mock.calls[0][0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
    if (change === 'role') detailAuth.user = { id: 7, role: { id: 44 } };
    if (change === 'login') session.replace();
    else { view.rerender(<CaseDetailPage {...props} caseId={change === 'case' ? 16 : 15} canEdit={change !== 'edit'} />); await screen.findByText('ЗЕМЦОВ - банкротство'); expect(signal.aborted).toBe(true); }
    await act(async () => finish('Причина прежнего окна'));
    expect(screen.queryByText('Причина прежнего окна')).toBeNull();
    if (change === 'edit') {
      expect(screen.queryByLabelText('Учитывать дело в автоконтроле')).toBeNull();
    } else {
      expect(screen.getByLabelText('Учитывать дело в автоконтроле')).toHaveProperty('checked', true);
    }
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
  });

  it('header owner: duplicate access clicks share one prompt and trimmed request', async () => {
    vi.mocked(apiService.getCaseV2).mockRejectedValue(new Error('Дело скрыто'));
    let finish!: (reason: string | null) => void;
    dialogMock.prompt.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    const button = await screen.findByRole('button', { name: /Запросить доступ/u });
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(dialogMock.prompt).toHaveBeenCalledTimes(1);
    await act(async () => finish('  Нужна проверка сроков  '));
    expect(apiService.requestCaseAccess).toHaveBeenCalledTimes(1);
    expect(apiService.requestCaseAccess).toHaveBeenCalledWith(15, { reason: 'Нужна проверка сроков' });
  });

  it('header owner: full-editor failure requires refresh while preserving its draft', async () => {
    vi.mocked(apiService.updateCaseV2).mockRejectedValueOnce(new Error('Ответ сохранения потерян'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Мой сохранённый черновик' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u })[0]);
    await screen.findByRole('button', { name: 'Обновить данные дела' });
    for (const button of screen.getAllByRole('button', { name: /Сохранить дело/u })) expect(button).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Обновить данные дела' }));
    await waitFor(() => expect(screen.getByLabelText('Стратегия и план действий')).toHaveProperty('value', 'Мой сохранённый черновик'));
    expect(apiService.updateCaseV2).toHaveBeenCalledTimes(1);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
    for (const button of screen.getAllByRole('button', { name: /Сохранить дело/u })) expect(button).toHaveProperty('disabled', false);
  });

  it.each(['reject', 'missing'] as const)('header owner: %s clipboard outcome never claims a copy', async mode => {
    const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const clipboard = mode === 'reject' ? { writeText: vi.fn().mockRejectedValue(new Error('Копирование запрещено')) } : undefined;
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    onTestFinished(() => { if (old) Object.defineProperty(navigator, 'clipboard', old); else Reflect.deleteProperty(navigator, 'clipboard'); });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    await screen.findByText(mode === 'reject' ? 'Копирование запрещено' : 'Буфер обмена недоступен. Скопируйте адрес из строки браузера.');
    expect(screen.queryByRole('button', { name: 'Ссылка скопирована' })).toBeNull();
  });

  it.each(['bad-time', 'null-time', 'missing-name'] as const)('header owner: rejects %s review proof without a refresh or notice', async mode => {
    vi.mocked(apiService.reviewCasePosition).mockResolvedValue({ positionReviewedAt: mode === 'bad-time' ? 'bad' : mode === 'null-time' ? null : '2026-11-03T00:00:00Z', positionReviewedByName: mode === 'missing-name' ? undefined : 'Юрист' } as unknown as Awaited<ReturnType<typeof apiService.reviewCasePosition>>);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить проверку позиции' }));
    await screen.findByText('Не удалось подтвердить сведения о проверке позиции. Обновите карточку.');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Позиция по делу отмечена как проверенная.')).toBeNull();
  });

  it.each(['wrong-hearing', 'null-time', 'missing-name'] as const)('header owner: rejects %s hearing proof', async mode => {
    const hearing = '2099-11-03T12:00:00Z';
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt: hearing }));
    vi.mocked(apiService.confirmNextHearing).mockResolvedValue({ nextHearingConfirmedAt: mode === 'null-time' ? null : '2026-11-03T00:00:00Z', nextHearingConfirmedByName: mode === 'missing-name' ? undefined : 'Юрист', nextHearingConfirmedForAt: mode === 'wrong-hearing' ? '2099-11-04T12:00:00Z' : hearing } as unknown as Awaited<ReturnType<typeof apiService.confirmNextHearing>>);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить дату' }));
    await screen.findByText('Дата заседания изменилась или не подтверждена. Обновите карточку дела.');
    expect(screen.queryByText('Дата следующего заседания подтверждена.')).toBeNull();
  });

  it('header owner: uses UTC equivalence for a naive saved hearing and explicit proof', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt: '2099-11-03T12:00:00' }));
    vi.mocked(apiService.confirmNextHearing).mockResolvedValue({ nextHearingConfirmedAt: '2026-11-03T00:00:00', nextHearingConfirmedByName: 'Юрист', nextHearingConfirmedForAt: '2099-11-03T12:00:00Z', nextHearingConfirmedByUserId: 7 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить дату' }));
    await screen.findByText('Дата следующего заседания подтверждена.');
    expect(apiService.confirmNextHearing).toHaveBeenCalledTimes(1);
  });

  it('header owner: an admitted recovery write also blocks the header until its read finishes', async () => {
    vi.mocked(apiService.setCourtRecoveryPayment).mockReset();
    let finish!: () => void;
    vi.mocked(apiService.setCourtRecoveryPayment).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(apiService.getCourtRecoveries).mockResolvedValue({ awardedAmount: 100000, receivedAmount: 0, remainingAmount: 100000, linkedPayments: [], availablePayments: [{ paymentId: 7, date: '2026-09-24', description: 'Поступление', paidAmount: 25000, allocatedAmount: null, effectiveAmount: 0, warning: null }], hasMoreAvailablePayments: false, hasCompletePaymentVisibility: true });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtAwardedAmount: 100000 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Платёж для взыскания' }), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить связь' }));
    await waitFor(() => expect(apiService.setCourtRecoveryPayment).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', false));
  });

  it('header owner: a reviewed response without a fresh review mark cannot claim success', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить проверку позиции' }));
    await screen.findByText('Не удалось подтвердить актуальную отметку проверки позиции. Обновите карточку.');
    expect(screen.queryByText('Позиция по делу отмечена как проверенная.')).toBeNull();
    expect(apiService.reviewCasePosition).toHaveBeenCalledTimes(1);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(2);
  });

  it('header owner: an old successful clipboard write cannot mark a new case', async () => {
    const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let finish!: () => void;
    const writeText = vi.fn().mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    onTestFinished(() => { if (old) Object.defineProperty(navigator, 'clipboard', old); else Reflect.deleteProperty(navigator, 'clipboard'); });
    vi.mocked(apiService.getCaseV2).mockImplementation(async id => createCase({ id, title: `Дело ${id}` }));
    const view = render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    await screen.findByText('Дело 15');
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    expect(writeText).toHaveBeenCalledWith('http://localhost:3000/cases/15');
    view.rerender(<CaseDetailPage caseId={16} onBack={vi.fn()} canEdit={false} />);
    await screen.findByText('Дело 16');
    await act(async () => finish());
    expect(screen.queryByRole('button', { name: 'Ссылка скопирована' })).toBeNull();
  });

  it('header owner: a new login before React renders prevents clipboard dispatch', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    onTestFinished(() => { if (old) Object.defineProperty(navigator, 'clipboard', old); else Reflect.deleteProperty(navigator, 'clipboard'); });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    session.replace();
    fireEvent.click(screen.getByRole('button', { name: 'Ссылка' }));
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each([401, 403, 409, 503])('header owner: handles HTTP%s without replay and hides denied data', async status => {
    vi.mocked(apiService.bulkUpdateCases).mockRejectedValueOnce(new Error(`HTTP ${status} Error - Изменение не принято`));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    const message = status === 401 ? 'Сессия истекла. Войдите снова.' : status === 403 ? 'Недостаточно прав для выполнения действия.' : 'Изменение не принято';
    await screen.findByText(message);
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(1);
    if (status === 401 || status === 403) expect(screen.queryByText('ЗЕМЦОВ - банкротство')).toBeNull();
    else expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
  });

  it('header owner: archive uses case edit permission even without document deletion permission', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase()).mockResolvedValue(createCase({ status: 'Closed' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canDelete={false} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Архив' }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    expect(apiService.bulkUpdateCases).toHaveBeenCalledWith({ ids: [15], status: 'Closed' });
    expect(screen.getByRole('button', { name: 'Архив' })).toHaveProperty('disabled', true);
  });

  it('header owner: a header write blocks recovery without losing its selected amount', async () => {
    vi.mocked(apiService.setCourtRecoveryPayment).mockReset();
    let finish!: (result: { updated: number; requested: number }) => void;
    vi.mocked(apiService.bulkUpdateCases).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(apiService.getCourtRecoveries).mockResolvedValue({ awardedAmount: 100000, receivedAmount: 0, remainingAmount: 100000, linkedPayments: [], availablePayments: [{ paymentId: 7, date: '2026-09-24', description: 'Поступление', paidAmount: 25000, allocatedAmount: null, effectiveAmount: 0, warning: null }], hasMoreAvailablePayments: false, hasCompletePaymentVisibility: true });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ courtAwardedAmount: 100000 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.change(await screen.findByRole('combobox', { name: 'Платёж для взыскания' }), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Сумма платежа в счёт взыскания'), { target: { value: '123,45' } });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    expect(screen.getByRole('button', { name: 'Сохранить связь' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить связь' }));
    expect(apiService.setCourtRecoveryPayment).not.toHaveBeenCalled();
    await act(async () => finish({ updated: 1, requested: 1 }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Сохранить связь' })).toHaveProperty('disabled', false));
    expect(screen.getByLabelText('Сумма платежа в счёт взыскания')).toHaveProperty('value', '123,45');
    expect(apiService.getCourtRecoveries).toHaveBeenCalledTimes(1);
  });

  it('header owner metadata: preserves profile time-zone refresh and a shared read signal', async () => {
    vi.mocked(apiService.getUserSetting).mockImplementation(async () => ({ key: 'profile.timeZoneId', value: vi.mocked(apiService.getCaseV2).mock.calls.length >= 2 ? 'Asia/Yakutsk' : 'UTC' }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', false));
    const signal = vi.mocked(apiService.getCaseV2).mock.calls[1][1]?.signal;
    expect(vi.mocked(apiService.getUserSetting).mock.calls.filter(([, options]) => options?.signal === signal)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(await screen.findByDisplayValue('2026-05-20T18:30')).toBeTruthy();
  });

  it('header owner metadata: holds admission until the profile member of the read settles', async () => {
    let finish!: (value: { key: string; value: string } | null) => void;
    const pending = new Promise<{ key: string; value: string } | null>(resolve => { finish = resolve; });
    vi.mocked(apiService.getUserSetting).mockImplementation(() => vi.mocked(apiService.getCaseV2).mock.calls.length >= 2 ? pending : Promise.resolve(null));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await waitFor(() => expect(apiService.getCaseV2).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
    await act(async () => finish(null));
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', false);
    expect(apiService.bulkUpdateCases).toHaveBeenCalledTimes(1);
  });

  it('header owner metadata: failed case read aborts its pending profile sibling', async () => {
    vi.mocked(apiService.getUserSetting).mockImplementation(() => vi.mocked(apiService.getCaseV2).mock.calls.length >= 2 ? new Promise(() => {}) : Promise.resolve(null));
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase()).mockRejectedValue(new Error('Повторное чтение дела не удалось'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    await screen.findByText('Повторное чтение дела не удалось');
    const signal = vi.mocked(apiService.getCaseV2).mock.calls[1][1]?.signal;
    expect(signal?.aborted).toBe(true);
    expect(vi.mocked(apiService.getUserSetting).mock.calls.filter(([, options]) => options?.signal === signal)).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Сохранить$/u })).toHaveProperty('disabled', true);
  });

  it('header time-zone baseline: a restored draft keeps its original hearing instant after profile changes', async () => {
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ nextHearingAt: '2099-11-03T12:00:00Z' }));
    vi.mocked(apiService.getUserSetting).mockImplementation(async () => ({ key: 'profile.timeZoneId', value: vi.mocked(apiService.getCaseV2).mock.calls.length >= 2 ? 'Asia/Yakutsk' : 'UTC' }));
    vi.mocked(apiService.updateCaseV2).mockRejectedValueOnce(new Error('Ответ сохранения потерян'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(screen.getByLabelText('Заседание')).toHaveProperty('value', '2099-11-03T12:00');
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Обновить данные дела' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Сохранить дело/u })[0]).toHaveProperty('disabled', false));
    expect(screen.getByLabelText('Заседание')).toHaveProperty('value', '2099-11-03T12:00');
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/u })[0]);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[1][1].nextHearingAt).toBe('2099-11-03T12:00:00Z');
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[1][1]).not.toHaveProperty('timeZoneId');
  });

  it.each(['position', 'hearing'] as const)('checked confirmation source: full page %s conflict retains source without retry', async kind => {
    const source = createCase({ strategy: '  Сохранённая позиция  ', nextHearingAt: '2099-11-03T12:00:00.1234567' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(source);
    const failure = new Error('HTTP 409 - {"message":"Данные изменены. Обновите карточку дела."}');
    if (kind === 'position') vi.mocked(apiService.reviewCasePosition).mockRejectedValueOnce(failure);
    else vi.mocked(apiService.confirmNextHearing).mockRejectedValueOnce(failure);
    render(<CaseDetailPage caseId={source.id} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    if (kind === 'hearing') fireEvent.click(screen.getByRole('button', { name: 'Суд' }));
    fireEvent.click(await screen.findByRole('button', { name: kind === 'position' ? 'Подтвердить проверку позиции' : 'Подтвердить дату' }));
    await screen.findByText('Данные изменены. Обновите карточку дела.');
    if (kind === 'position') expect(apiService.reviewCasePosition).toHaveBeenCalledExactlyOnceWith(source.id, source.strategy);
    else expect(apiService.confirmNextHearing).toHaveBeenCalledExactlyOnceWith(source.id, source.nextHearingAt);
    expect(screen.queryByText(/отмечена как проверенная|Дата следующего заседания подтверждена/)).toBeNull();
  });

  it('case edit source: explicit read preserves the original history baseline of the draft', async () => {
    const original = createCase({ eventHistory: 'Исходная история' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(original);
    vi.mocked(apiService.updateCaseV2).mockRejectedValueOnce(new Error('HTTP 503 - Ответ потерян'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.click((await screen.findAllByRole('button', { name: /Сохранить дело/ }))[0]);
    await screen.findByRole('button', { name: 'Обновить данные дела' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ eventHistory: 'Новая запись коллеги' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить данные дела' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]).not.toHaveProperty('disabled', true));
    vi.mocked(apiService.updateCaseV2).mockResolvedValue(createCase({ eventHistory: 'Новая запись коллеги' }));
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[1][2]).toMatchObject({ id: 15, eventHistory: 'Исходная история' });
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[1][1].eventHistory).toBe('Исходная история');
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[1][1]).not.toHaveProperty('originalSource');
  });

  it.each([false, true])('untouched case values baseline: full editor preserves raw text and date precision, change back %s', async changeBack => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'UTC' });
    const source = createCase({ strategy: '  Исходная позиция  ', eventHistory: '  История\nсотрудника  ', documentsSummary: '  Материалы  ', nextHearingAt: '2099-11-03T12:34:56.1234567', startDate: '2026-10-01T12:34:56.1234567Z' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(source);vi.mocked(apiService.updateCaseV2).mockResolvedValue(source);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />); await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    await waitFor(() => expect(screen.getByLabelText('Заседание')).toHaveProperty('value', '2099-11-03T12:34'));
    if (changeBack) {
      fireEvent.change(screen.getByLabelText('Заседание'), { target: { value: '2099-11-04T12:34' } });
      fireEvent.change(screen.getByLabelText('Заседание'), { target: { value: '2099-11-03T12:34' } });
      fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Другая позиция' } });
      fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: source.strategy } });
    }
    fireEvent.change(screen.getByLabelText('Название дела'), { target: { value: 'Новое название' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]); await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce());
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[0][1]).toMatchObject({ strategy: source.strategy, eventHistory: source.eventHistory, documentsSummary: source.documentsSummary, nextHearingAt: source.nextHearingAt, startDate: source.startDate });
  });

  it.each(['2099-11-04T13:45', ''])('case exact explicit edit: full editor saves hearing %s and normalized new text', async hearing => {
    vi.mocked(apiService.getUserSetting).mockResolvedValue({ key: 'profile.timeZoneId', value: 'UTC' });
    const source = createCase({ strategy: '  Исходная позиция  ', eventHistory: '  История  ', nextHearingAt: '2099-11-03T12:34:56.1234567Z' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(source); vi.mocked(apiService.updateCaseV2).mockResolvedValue(source); render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />); await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    await waitFor(() => expect(screen.getByLabelText('Заседание')).toHaveProperty('value', '2099-11-03T12:34'));
    fireEvent.change(screen.getByLabelText('Заседание'), { target: { value: hearing } });
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: '  Новая позиция  ' } });
    fireEvent.change(screen.getByLabelText('История событий'), { target: { value: '  Новая история  ' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]); await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce()); const patch = vi.mocked(apiService.updateCaseV2).mock.calls[0][1];
    expect(patch.nextHearingAt).toBe(hearing ? '2099-11-04T13:45:00.000Z' : null); expect(patch.strategy).toBe('Новая позиция'); expect(patch.eventHistory).toBe('Новая история');
  });

  it('case exact nullable: full editor retains absent identifiers and court role as null', async () => {
    const source = createCase({ claimantInn: null, claimantOgrn: null, defendantInn: null, defendantOgrn: null, ourCourtRole: null });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(source); vi.mocked(apiService.updateCaseV2).mockResolvedValue(source); render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />); await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]); await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce()); const body = vi.mocked(apiService.updateCaseV2).mock.calls[0][1];
    expect(body).toMatchObject({ claimantInn: null, claimantOgrn: null, defendantInn: null, defendantOgrn: null, ourCourtRole: null });
  });

  it('case exact newline: full editor keeps original CRLF after a visible edit and return', async () => {
    const source = createCase({ strategy: '  Первая строка\r\nВторая строка  ', eventHistory: '  Запись\r\nИстория  ' });
    vi.mocked(apiService.getCaseV2).mockResolvedValue(source); vi.mocked(apiService.updateCaseV2).mockResolvedValue(source); render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />); await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    for (const [label, original] of [['Стратегия и план действий', source.strategy!], ['История событий', source.eventHistory!]]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'Временный текст' } });
      fireEvent.change(screen.getByLabelText(label), { target: { value: original.replace(/\r\n/g, '\n') } });
    }
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]); await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce()); const body = vi.mocked(apiService.updateCaseV2).mock.calls[0][1];
    expect(body.strategy).toBe(source.strategy); expect(body.eventHistory).toBe(source.eventHistory);
  });


  it('page document owner baseline: an old delete confirmation cannot dispatch for another page', async () => {
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить документ Заявление.docx' }));
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledOnce());
    view.rerender(<CaseDetailPage {...props} caseId={16} />);
    await act(async () => approve(true));
    expect(apiService.deleteCaseDocument).not.toHaveBeenCalled();
  });

  it('page document owner baseline: a replaced login prevents a confirmed deletion before context rerenders', async () => {
    const session = documentCopyTestSession();
    onTestFinished(() => session.restore());
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить документ Заявление.docx' }));
    session.replace('actor');
    await act(async () => approve(true));
    expect(apiService.deleteCaseDocument).not.toHaveBeenCalled();
  });

  it('page document owner baseline: one pending deletion prompt excludes another prompt and header save', async () => {
    dialogMock.confirm.mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    const remove = screen.getByRole('button', { name: 'Удалить документ Заявление.docx' });
    act(() => { fireEvent.click(remove); fireEvent.click(remove); });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
  });

  it('page document owner baseline: a late download cannot allocate a URL after leaving the case', async () => {
    let answer!: (value: { blob: Blob; fileName: string }) => void;
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const createUrl = vi.fn(() => 'blob:stale-document');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    onTestFinished(() => { if (old) Object.defineProperty(URL, 'createObjectURL', old); else Reflect.deleteProperty(URL, 'createObjectURL'); });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => click.mockRestore());
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Скачать документ Заявление.docx' }));
    view.rerender(<CaseDetailPage {...props} caseId={16} />);
    await act(async () => answer({ blob: new Blob(['private']), fileName: 'private.pdf' }));
    expect(createUrl).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('page document owner baseline: download cancellation uses the existing API signal', async () => {
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise(() => {}));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Скачать документ Заявление.docx' }));
    const signal = vi.mocked(apiService.downloadCaseDocument).mock.calls[0][2]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    view.rerender(<CaseDetailPage {...props} canEdit={false} />);
    expect(signal?.aborted).toBe(true);
  });

  it('page document owner baseline: text preview allocates its URL only after the current content settles', async () => {
    let finishText!: (value: string) => void;
    const text = vi.fn(() => new Promise<string>(resolve => { finishText = resolve; }));
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({ blob: { type: 'text/plain', size: 12, text } as unknown as Blob, fileName: 'private.txt' });
    const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const createUrl = vi.fn(() => 'blob:stale-preview');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    onTestFinished(() => { if (old) Object.defineProperty(URL, 'createObjectURL', old); else Reflect.deleteProperty(URL, 'createObjectURL'); });
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    await waitFor(() => expect(text).toHaveBeenCalledOnce());
    expect(createUrl).not.toHaveBeenCalled();
    view.rerender(<CaseDetailPage {...props} caseId={16} />);
    await act(async () => finishText('private text'));
    expect(createUrl).not.toHaveBeenCalled();
    expect(screen.queryByTitle('Предпросмотр private.txt')).toBeNull();
  });

  it('page document owner baseline: disk delivery needs its own explicit admission', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    expect(screen.queryByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' })).toBeNull();
    expect(apiService.uploadCaseDocumentToYandexDisk).not.toHaveBeenCalled();
  });

  it('page document owner baseline: old disk click cannot dispatch after login replacement', async () => {
    const session = documentCopyTestSession();
    onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canSendToYandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    const send = screen.getByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' });
    session.replace('actor');
    fireEvent.click(send);
    expect(apiService.uploadCaseDocumentToYandexDisk).not.toHaveBeenCalled();
  });

  it('page document owner baseline: double generation reserves one operation synchronously', async () => {
    vi.mocked(apiService.generateCaseDocumentTemplate).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const generate = await screen.findByRole('button', { name: /^Сформировать$/u });
    await waitFor(() => expect(generate).toHaveProperty('disabled', false));
    act(() => { fireEvent.click(generate); fireEvent.click(generate); });
    expect(apiService.generateCaseDocumentTemplate).toHaveBeenCalledOnce();
  });

  it('page document owner baseline: pending header mutation prevents a document upload', async () => {
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    fireEvent.change(screen.getByLabelText('Файл документа'), { target: { files: [new File(['body'], 'new.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    fireEvent.click(screen.getByRole('button', { name: /^Загрузить$/u }));
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
  });

  it('page document owner baseline: a cached version input cannot send for a replaced login', async () => {
    const session = documentCopyTestSession();
    onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    const input = screen.getByLabelText('Загрузить новую версию документа Заявление.docx');
    session.replace('actor');
    fireEvent.change(input, { target: { files: [new File(['body'], 'new-version.pdf')] } });
    expect(apiService.uploadCaseDocumentVersion).not.toHaveBeenCalled();
  });


  it('page document owner: an allowed readonly user can send to disk independently of edit access', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} canSendToYandexDisk />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' }));
    await waitFor(() => expect(apiService.uploadCaseDocumentToYandexDisk).toHaveBeenCalledExactlyOnceWith(7));
  });

  it('page document owner: revoking disk admission cancels its pending UI adoption', async () => {
    let finish!: (value: { success: boolean; path: string }) => void;
    vi.mocked(apiService.uploadCaseDocumentToYandexDisk).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const props = { caseId: 15, onBack: vi.fn(), canSendToYandexDisk: true };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' }));
    view.rerender(<CaseDetailPage {...props} canSendToYandexDisk={false} />);
    await act(async () => finish({ success: true, path: '/old-owner/secret' }));
    expect(screen.queryByText(/old-owner\/secret/u)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отправить документ Заявление.docx на Яндекс.Диск' })).toBeNull();
  });

  it('page document owner: cancelled deletion releases the reservation and permission replacement aborts the next prompt', async () => {
    dialogMock.confirm.mockResolvedValueOnce(false).mockReturnValueOnce(new Promise(() => {}));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    const remove = screen.getByRole('button', { name: 'Удалить документ Заявление.docx' });
    fireEvent.click(remove);
    await waitFor(() => expect(remove).toHaveProperty('disabled', false));
    fireEvent.click(remove);
    await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledTimes(2));
    const signal = dialogMock.confirm.mock.calls[1][0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.rerender(<CaseDetailPage {...props} canDelete={false} />);
    expect(signal.aborted).toBe(true);
    expect(apiService.deleteCaseDocument).not.toHaveBeenCalled();
  });

  it('page document owner: failed upload retains the selected file and an explicit retry clears it only after success', async () => {
    let fail!: (error: Error) => void;
    vi.mocked(apiService.uploadCaseDocument).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    const input = screen.getByLabelText('Файл документа');
    const file = new File(['private body'], 'my-document.pdf');
    fireEvent.change(input, { target: { files: [file] } });
    const submit = screen.getByRole('button', { name: /^Загрузить$/u });
    fireEvent.click(submit);
    expect(input.matches(':disabled')).toBe(true);
    await act(async () => fail(new Error('Ошибка загрузки')));
    expect(await screen.findByText('Ошибка загрузки')).toBeTruthy();
    expect(input.matches(':disabled')).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(apiService.uploadCaseDocument).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiService.uploadCaseDocument).mock.calls[0]).toEqual(vi.mocked(apiService.uploadCaseDocument).mock.calls[1]);
    await screen.findByText('Документ «my-document.pdf» загружен.');
  });

  it.each(['download', 'preview', 'update', 'delete', 'generate', 'upload'] as const)('page document owner: stale %s control cannot dispatch after a replaced login', async action => {
    const session = documentCopyTestSession();
    onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    if (action === 'upload') fireEvent.change(screen.getByLabelText('Файл документа'), { target: { files: [new File(['body'], 'private.pdf')] } });
    const labels = {
      download: 'Скачать документ Заявление.docx', preview: 'Предпросмотр документа Заявление.docx',
      update: 'Сохранить документ Заявление.docx', delete: 'Удалить документ Заявление.docx',
      generate: 'Сформировать', upload: 'Загрузить',
    };
    const button = screen.getByRole('button', { name: labels[action] });
    session.replace('actor');
    fireEvent.click(button);
    expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
    expect(apiService.updateCaseDocument).not.toHaveBeenCalled();
    expect(apiService.deleteCaseDocument).not.toHaveBeenCalled();
    expect(apiService.generateCaseDocumentTemplate).not.toHaveBeenCalled();
    expect(apiService.uploadCaseDocument).not.toHaveBeenCalled();
    expect(dialogMock.confirm).not.toHaveBeenCalled();
  });


  async function choosePageParticipantSource() {
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '25')).toBe(true));
    fireEvent.change(screen.getByLabelText('Участник дела'), { target: { value: '25' } });
    return screen.getByRole('button', { name: /^Добавить$/u });
  }

  async function showPageArchivedParticipant(overrides: Partial<ClientCaseRelatedParty> = {}) {
    vi.mocked(apiService.getCaseRelatedParties).mockImplementation(async (_caseId, includeArchived) => includeArchived ? [{
      id: 42, clientCaseId: 15, sourceType: 'client', sourceId: 31, clientId: 31,
      displayName: 'Архивный участник', role: 'Третье лицо', notes: 'Сохранённое основание',
      createdAt: '2026-05-01T00:00:00Z', isArchived: true, ...overrides,
    }] : []);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Показать архив' }));
    return await screen.findByRole('button', { name: 'Восстановить связь с участником Архивный участник' });
  }

  it('page participant owner baseline: readonly access hides add and relation mutations', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await screen.findByRole('heading', { name: 'Связанные лица' });
    expect(screen.queryByRole('button', { name: /^Добавить$/u })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' })).toBeNull();
    expect(apiService.getClients).not.toHaveBeenCalled();
    expect(apiService.getClientsV2).not.toHaveBeenCalled();
    expect(apiService.getLegalEntitiesPaged).not.toHaveBeenCalled();
    expect(apiService.getLegalEntityDirectoryPage).not.toHaveBeenCalled();
    expect(apiService.getContacts).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: a replaced login cannot use the old add control', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    session.replace('actor');
    fireEvent.click(add);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: pending add reserves one write before duplicate clicks', async () => {
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    act(() => { fireEvent.click(add); fireEvent.click(add); });
    expect(apiService.addCaseRelatedParty).toHaveBeenCalledOnce();
  });

  it('page participant owner baseline: a pending header write blocks add', async () => {
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    fireEvent.click(screen.getByRole('button', { name: /^Сохранить$/u }));
    fireEvent.click(add);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: source changes clear an equal ID from another directory', async () => {
    vi.mocked(apiService.getClients).mockResolvedValue([{ id: 25, name: 'Клиент 25', phone: '', email: '', company: '', address: '', notes: '', isActive: true, createdAt: '2026-05-01T00:00:00Z' }]);
    vi.mocked(apiService.getClientsV2).mockResolvedValue({ items: [{ ...createCase().client!, id: 25, name: 'Клиент 25' }], total: 1, page: 1, pageSize: 50 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '25')).toBe(true));
    fireEvent.change(screen.getByLabelText('Участник дела'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '');
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: an old delete prompt cannot dispatch after case replacement', async () => {
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' }));
    view.rerender(<CaseDetailPage {...props} caseId={16} />);
    await act(async () => approve(true));
    expect(apiService.deleteCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: a replaced actor invalidates a pending delete prompt before render', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' }));
    session.replace('actor');
    await act(async () => approve(true));
    expect(apiService.deleteCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: delete confirmation prevents a second prompt and add', async () => {
    dialogMock.confirm.mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    const remove = await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' });
    act(() => { fireEvent.click(remove); fireEvent.click(remove); fireEvent.click(add); });
    expect(dialogMock.confirm).toHaveBeenCalledOnce();
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: cached restore cannot dispatch for a replaced actor', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const restore = await showPageArchivedParticipant();
    session.replace('actor');
    fireEvent.click(restore);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner baseline: pending restore excludes a second restoration', async () => {
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const restore = await showPageArchivedParticipant();
    act(() => { fireEvent.click(restore); fireEvent.click(restore); });
    expect(apiService.addCaseRelatedParty).toHaveBeenCalledOnce();
  });

  it('page participant owner baseline: list failures are explicit and do not pretend to be empty', async () => {
    vi.mocked(apiService.getCaseRelatedParties).mockRejectedValue(new Error('Private server diagnostics'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(screen.queryByText('Загрузка участников дела...')).toBeNull());
    expect(screen.queryByRole('alert')).not.toBeNull();
    expect(screen.queryByText(/Private server diagnostics/u)).toBeNull();
    expect(screen.queryByText('Связанные лица пока не добавлены.')).toBeNull();
  });

  it('page participant owner baseline: stale contact disclosure cannot reveal the old party phone', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    const reveal = await screen.findByRole('button', { name: 'Показать контакты' });
    session.replace('actor');
    fireEvent.click(reveal);
    expect(screen.queryByText(/\+79991234567/u)).toBeNull();
  });

  it('page participant owner baseline: stale audit disclosure cannot start a private read', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    const audit = await screen.findByRole('button', { name: 'История участника Земцов Виктор Александрович' });
    session.replace('actor');
    fireEvent.click(audit);
    expect(apiService.getObjectAuditHistory).not.toHaveBeenCalled();
  });


  it('page participant owner: current failure preserves source, role and notes for explicit retry', async () => {
    vi.mocked(apiService.addCaseRelatedParty).mockRejectedValueOnce(new Error('Ошибка связи'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: '  Третье лицо  ' } });
    fireEvent.change(screen.getByLabelText('Основание связи участника'), { target: { value: '  Основание  ' } });
    const reads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    fireEvent.click(add);
    await screen.findByText('Ошибка связи');
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '25');
    expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', '  Третье лицо  ');
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(reads);
    fireEvent.click(add);
    await waitFor(() => expect(apiService.addCaseRelatedParty).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(apiService.addCaseRelatedParty).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[1]).toEqual([15, { sourceType: 'legalEntity', sourceId: 25, role: 'Третье лицо', notes: 'Основание' }]);
  });

  it('page participant owner: loaded source membership is required before an injected selection can be sent', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    const select = screen.getByLabelText('Участник дела') as HTMLSelectElement;
    select.add(new Option('Прежняя запись', '9999'));
    fireEvent.change(select, { target: { value: '9999' } });
    fireEvent.click(add);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    expect(await screen.findByText('Выберите участника дела из текущего справочника.')).toBeTruthy();
  });

  it('page participant owner: case-source scope replacement invalidates its old confirmation', async () => {
    let approve!: (value: boolean) => void;
    dialogMock.confirm.mockReturnValue(new Promise(resolve => { approve = resolve; }));
    const props = { caseId: 15, onBack: vi.fn(), caseAccessKey: 'sources-before' };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' }));
    const signal = dialogMock.confirm.mock.calls[0][0].signal as AbortSignal;
    view.rerender(<CaseDetailPage {...props} caseAccessKey="sources-after" />);
    expect(signal.aborted).toBe(true);
    await act(async () => approve(true));
    expect(apiService.deleteCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('page participant owner: deleting a relation uses case edit independently of document deletion', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canDelete={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' }));
    await waitFor(() => expect(apiService.deleteCaseRelatedParty).toHaveBeenCalledExactlyOnceWith(15, 1));
  });

  it.each([null, 0])('page participant owner: legacy sourceId=%s restores through its unambiguous stored FK', async sourceId => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const restore = await showPageArchivedParticipant({ sourceId });
    fireEvent.click(restore);
    await waitFor(() => expect(apiService.addCaseRelatedParty).toHaveBeenCalledExactlyOnceWith(15, {
      sourceType: 'client', sourceId: 31, role: 'Третье лицо', notes: 'Сохранённое основание',
    }));
  });

  it.each([
    { sourceId: null, clientId: null }, { sourceId: -1 }, { sourceId: 31.5 }, { sourceId: 32 },
  ])('page participant owner: inconsistent archived source %j is rejected without guessing', async overrides => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const restore = await showPageArchivedParticipant(overrides);
    fireEvent.click(restore);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    expect(await screen.findByText('Не удалось однозначно определить участника. Обновите карточку дела.')).toBeTruthy();
  });

  it('page participant owner: list retry reads only current participants and hides raw diagnostics', async () => {
    vi.mocked(apiService.getCaseRelatedParties).mockRejectedValueOnce(new Error('Private diagnostics'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку участников' });
    const directoryReads = vi.mocked(apiService.getClientsV2).mock.calls.length;
    const caseReads = vi.mocked(apiService.getCaseV2).mock.calls.length;
    fireEvent.click(retry);
    await screen.findByRole('heading', { name: 'Связанные лица' });
    expect(apiService.getCaseRelatedParties).toHaveBeenCalledTimes(2);
    expect(apiService.getCaseRelatedParties).toHaveBeenLastCalledWith(15, false, { signal: expect.any(AbortSignal) });
    expect(apiService.getClientsV2).toHaveBeenCalledTimes(directoryReads);
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(caseReads);
    expect(screen.queryByText('Private diagnostics')).toBeNull();
  });

  it('page participant owner: a stale retry cannot issue a read after an actor replacement', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    vi.mocked(apiService.getCaseRelatedParties).mockRejectedValue(new Error('Unavailable'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку участников' });
    session.replace('actor');
    fireEvent.click(retry);
    expect(apiService.getCaseRelatedParties).toHaveBeenCalledTimes(1);
  });

  it.each([{ id: 1, clientCaseId: 16 }, { id: 0, clientCaseId: 15 }])('page participant owner: unexpected row %j is an explicit load refusal', async row => {
    vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([{ ...row, sourceType: 'client', sourceId: 12, displayName: 'Чужая строка', createdAt: '2026-05-01T00:00:00Z' }]);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('Чужая строка')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Добавить$/u })).toHaveProperty('disabled', true);
  });

  it('page participant owner: cancelled delete releases the reservation for the next explicit attempt', async () => {
    dialogMock.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    const remove = await screen.findByRole('button', { name: 'Удалить связь с участником Земцов Виктор Александрович' });
    fireEvent.click(remove);
    await waitFor(() => expect(remove).toHaveProperty('disabled', false));
    expect(apiService.deleteCaseRelatedParty).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await waitFor(() => expect(apiService.deleteCaseRelatedParty).toHaveBeenCalledExactlyOnceWith(15, 1));
  });

  it('page participant owner: late add failure cannot show its message after the actor changed', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    let reject!: (error: Error) => void;
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} />);
    const add = await choosePageParticipantSource();
    fireEvent.click(add);
    session.replace('actor');
    await act(async () => reject(new Error('Private old response')));
    expect(screen.queryByText('Private old response')).toBeNull();
  });

  it('page participant owner: a harmless parent render and token refresh preserve the selected draft without extra reads', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    const props = { caseId: 15, onBack: vi.fn() };
    const view = render(<CaseDetailPage {...props} />);
    await choosePageParticipantSource();
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: 'Мой черновик' } });
    const reads = vi.mocked(apiService.getCaseRelatedParties).mock.calls.length;
    session.refresh();
    view.rerender(<CaseDetailPage {...props} />);
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '25');
    expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', 'Мой черновик');
    expect(apiService.getCaseRelatedParties).toHaveBeenCalledTimes(reads);
  });

  it.each(['add', 'restore', 'generate', 'disk', 'delete'] as const)('page editor composition baseline: pending %s reserves the editor transition before React renders', async kind => {
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiService.generateCaseDocumentTemplate).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiService.uploadCaseDocumentToYandexDisk).mockReturnValue(new Promise(() => {}));
    dialogMock.confirm.mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit canSendToYandexDisk />);
    let start: HTMLElement;
    if (kind === 'add') start = await choosePageParticipantSource();
    else if (kind === 'restore') start = await showPageArchivedParticipant();
    else {
      fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
      await openDocumentDetails();
      const names = {
        generate: 'Сформировать',
        disk: 'Отправить документ Заявление.docx на Яндекс.Диск',
        delete: 'Удалить документ Заявление.docx',
      };
      start = screen.getByRole('button', { name: names[kind] });
    }
    const edit = screen.getByRole('button', { name: 'Редактировать дело' });
    act(() => { fireEvent.click(start); fireEvent.click(edit); });
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Редактировать дело' })).toHaveProperty('disabled', true);
  });

  it.each(['add', 'generate'] as const)('page editor composition baseline: opening the editor rejects a cached %s callback in the same turn', async kind => {
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiService.generateCaseDocumentTemplate).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    let start: HTMLElement;
    if (kind === 'add') start = await choosePageParticipantSource();
    else {
      fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
      await openDocumentDetails();
      start = screen.getByRole('button', { name: /^Сформировать$/u });
    }
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' })); fireEvent.click(start); });
    expect(screen.getByRole('heading', { name: 'Редактирование дела' })).toBeTruthy();
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    expect(apiService.generateCaseDocumentTemplate).not.toHaveBeenCalled();
  });

  it.each(['download', 'preview'] as const)('page editor composition baseline: opening the editor cancels a pending %s and rejects its eventual file', async kind => {
    let finish!: (result: { blob: Blob; fileName: string }) => void;
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const createUrl = vi.fn(() => 'blob:old-editor-file');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    onTestFinished(() => { if (old) Object.defineProperty(URL, 'createObjectURL', old); else Reflect.deleteProperty(URL, 'createObjectURL'); });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => anchorClick.mockRestore());
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: kind === 'download' ? 'Скачать документ Заявление.docx' : 'Предпросмотр документа Заявление.docx' }));
    const signal = vi.mocked(apiService.downloadCaseDocument).mock.calls[0][2]?.signal;
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    const abortedOnOpen = signal?.aborted;
    await act(async () => finish({ blob: new Blob(['old editor response'], { type: 'application/pdf' }), fileName: 'old-editor.pdf' }));
    expect(abortedOnOpen).toBe(true);
    expect(createUrl).not.toHaveBeenCalled();
    expect(anchorClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    await openDocumentDetails();
    expect(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Скачать документ Заявление.docx' })).toHaveProperty('disabled', false);
  });

  it('page editor composition baseline: pending text cannot allocate a preview after the editor opens', async () => {
    let finishText!: (value: string) => void;
    const text = vi.fn(() => new Promise<string>(resolve => { finishText = resolve; }));
    vi.mocked(apiService.downloadCaseDocument).mockResolvedValue({ blob: { type: 'text/plain', size: 8, text } as unknown as Blob, fileName: 'old-editor.txt' });
    const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const createUrl = vi.fn(() => 'blob:old-editor-text');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    onTestFinished(() => { if (old) Object.defineProperty(URL, 'createObjectURL', old); else Reflect.deleteProperty(URL, 'createObjectURL'); });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    await waitFor(() => expect(text).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    await act(async () => finishText('old editor private text'));
    expect(createUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    expect(screen.queryByText('old editor private text')).toBeNull();
  });

  it('page editor composition baseline: an open preview is released and cannot reappear after returning from the editor', async () => {
    const oldCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const oldRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    const createUrl = vi.fn(() => 'blob:preview-before-editor');
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl });
    onTestFinished(() => {
      if (oldCreate) Object.defineProperty(URL, 'createObjectURL', oldCreate); else Reflect.deleteProperty(URL, 'createObjectURL');
      if (oldRevoke) Object.defineProperty(URL, 'revokeObjectURL', oldRevoke); else Reflect.deleteProperty(URL, 'revokeObjectURL');
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    await waitFor(() => expect(createUrl).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(revokeUrl).toHaveBeenCalledWith('blob:preview-before-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    expect(screen.queryByTitle('Предпросмотр Исковое заявление.pdf')).toBeNull();
  });


  it('page editor composition: a completed participant write releases the editor transition', async () => {
    let finish!: (party: ClientCaseRelatedParty) => void;
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const add = await choosePageParticipantSource();
    fireEvent.click(add);
    expect(screen.getByRole('button', { name: 'Редактировать дело' })).toHaveProperty('disabled', true);
    await act(async () => finish({ id: 72, clientCaseId: 15, sourceType: 'legalEntity', sourceId: 25, legalEntityId: 25, displayName: 'Организация', role: 'Участник', createdAt: '2026-11-04T00:00:00Z' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Редактировать дело' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(screen.getByRole('heading', { name: 'Редактирование дела' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Сохранить дело/u })[0]).toHaveProperty('disabled', false);
  });

  it('page editor composition: cancelling a pending deletion leaves the editor available', async () => {
    dialogMock.confirm.mockResolvedValue(false);
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить документ Заявление.docx' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Редактировать дело' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(screen.getByRole('heading', { name: 'Редактирование дела' })).toBeTruthy();
    expect(apiService.deleteCaseDocument).not.toHaveBeenCalled();
  });

  it.each(['download', 'preview'] as const)('page editor composition: a cached %s cannot start after the editor opens in the same turn', async kind => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    const start = screen.getByRole('button', { name: kind === 'download' ? 'Скачать документ Заявление.docx' : 'Предпросмотр документа Заявление.docx' });
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' })); fireEvent.click(start); });
    expect(apiService.downloadCaseDocument).not.toHaveBeenCalled();
  });

  it('page editor composition: a cancelled read failure cannot replace the editor or appear on return', async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Название дела'), { target: { value: 'Текущий черновик редактора' } });
    await act(async () => fail(new Error('Ошибка прежнего чтения')));
    expect(screen.getByLabelText('Название дела')).toHaveProperty('value', 'Текущий черновик редактора');
    expect(screen.queryByText('Ошибка прежнего чтения')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    expect(screen.queryByText('Ошибка прежнего чтения')).toBeNull();
  });

  it('page editor composition: returning from the editor admits a new current file read', async () => {
    let finish!: (result: { blob: Blob; fileName: string }) => void;
    vi.mocked(apiService.downloadCaseDocument).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const old = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const createUrl = vi.fn(() => 'blob:current-after-editor');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl });
    onTestFinished(() => { if (old) Object.defineProperty(URL, 'createObjectURL', old); else Reflect.deleteProperty(URL, 'createObjectURL'); });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    await screen.findByTitle('Предпросмотр Исковое заявление.pdf');
    expect(apiService.downloadCaseDocument).toHaveBeenCalledTimes(2);
    expect(createUrl).toHaveBeenCalledOnce();
    await act(async () => finish({ blob: new Blob(['obsolete'], { type: 'application/pdf' }), fileName: 'obsolete.pdf' }));
    expect(createUrl).toHaveBeenCalledOnce();
    expect(screen.getByTitle('Предпросмотр Исковое заявление.pdf')).toBeTruthy();
  });

  it('page editor composition: a token refresh and harmless render retain a current file read', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise(() => {}));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Документы' }));
    await openDocumentDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр документа Заявление.docx' }));
    const signal = vi.mocked(apiService.downloadCaseDocument).mock.calls[0][2]?.signal;
    session.refresh();
    view.rerender(<CaseDetailPage {...props} />);
    expect(signal?.aborted).toBe(false);
    expect(apiService.downloadCaseDocument).toHaveBeenCalledOnce();
  });

  it('page editor composition: an attachment read is cancelled when entering the editor', async () => {
    vi.mocked(apiService.getCaseConversation).mockResolvedValue([{
      id: 71, clientCaseId: 15, kind: 'message', text: 'Сообщение с вложением', occurredAt: '2026-11-04T00:00:00Z',
      attachments: [{ documentId: 7, fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 12 }],
    }]);
    vi.mocked(apiService.downloadCaseDocument).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Переписка' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Скачать вложение scan.pdf' }));
    const signal = vi.mocked(apiService.downloadCaseDocument).mock.calls[0][2]?.signal;
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать дело' }));
    expect(signal?.aborted).toBe(true);
  });


  it('participant directory baseline: loads only the selected bounded client source', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledWith({ search: undefined, isActive: true, page: 1, pageSize: 50 }, { signal: expect.any(AbortSignal) }));
    expect(apiService.getClients).not.toHaveBeenCalled();
    expect(apiService.getLegalEntityDirectoryPage).not.toHaveBeenCalled();
    expect(apiService.getContacts).not.toHaveBeenCalled();
  });

  it('participant directory baseline: server search reaches an organization outside the first 200 rows', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => ({ items: query?.search === 'Организация 250' ? [{ id: 250, shortName: 'Организация 250' }] : [], total: query?.search ? 1 : 250, page: query?.page ?? 1, pageSize: query?.pageSize ?? 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    fireEvent.change(screen.getByLabelText('Поиск участника дела'), { target: { value: 'Организация 250' } });
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '250')).toBe(true));
    expect(apiService.getLegalEntitiesPaged).not.toHaveBeenCalled();
    expect(apiService.getLegalEntityDirectoryPage).toHaveBeenLastCalledWith({ search: 'Организация 250', page: 1, pageSize: 50 }, { signal: expect.any(AbortSignal) });
  });

  it('participant directory baseline: next page keeps earlier organizations available', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => ({ items: [{ id: query?.page === 2 ? 251 : 25, shortName: query?.page === 2 ? 'Следующая организация' : 'Первая организация' }], total: 51, page: query?.page ?? 1, pageSize: 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ещё записи справочника участников' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).map(option => option.value)).toEqual(expect.arrayContaining(['25', '251'])));
  });

  it('participant directory baseline: a failed selected source offers an explicit retry and preserves role', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockRejectedValueOnce(new Error('Скрытая диагностика справочника'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: 'Представитель' } });
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' });
    expect(screen.queryByText('Скрытая диагностика справочника')).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '25')).toBe(true));
    expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', 'Представитель');
  });


  function directoryContact(id: number): ContactDirectoryItemDto {
    return { sourceType: 'external', category: 'external', sourceId: id, contactType: 'Person', roles: ['Contact'],
      fullName: `Контакт ${id}`, hasFullProfile: false, phones: [], emails: [], isActive: true, syncToPhonebook: false };
  }

  describe('case contact lookup', () => {
    const search = 'Тестовый участник';
    const contact = { ...directoryContact(76), fullName: search };
    const query = () => screen.getByLabelText('Поиск участника дела');
    const picker = () => screen.getByLabelText('Участник дела');
    const change = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true, canLookupContacts: true, canCreateContact: true };
    async function open(overrides = {}) {
      vi.mocked(apiService.getClientsV2).mockResolvedValue({ items: [], page: 1, pageSize: 50, total: 0 });
      vi.mocked(apiService.getContacts).mockResolvedValue([]);
      vi.mocked(apiService.createExternalContact).mockReset().mockResolvedValue(contact);
      const view = render(<ToastProvider><CaseDetailPage {...props} {...overrides} /></ToastProvider>);
      fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
      change(screen.getByLabelText('Роль участника'), 'Заявитель');
      change(screen.getByLabelText('Основание связи участника'), 'Заявление');
      expect(apiService.getContacts).not.toHaveBeenCalled();
      return view;
    }
    async function start() {
      await open();
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Создать контакт' }));
      expect(editor().getByLabelText(/^ФИО/)).toHaveProperty('value', search);
    }
    const editor = () => within(screen.getByRole('dialog', { name: 'Новый контакт' }));
    const save = () => fireEvent.click(editor().getByRole('button', { name: 'Сохранить' }));
    const expectDraft = () => {
      expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', 'Заявитель');
      expect(screen.getByLabelText('Основание связи участника')).toHaveProperty('value', 'Заявление');
    };

    it('checks contacts from an empty client result and opens matches without selecting a namesake', async () => {
      await open({ canCreateContact: false });
      vi.mocked(apiService.getContacts).mockResolvedValue([contact]);
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Перейти к найденным контактам' }));
      expect(screen.getByLabelText('Тип участника')).toHaveProperty('value', 'externalContact');
      expect(query()).toHaveProperty('value', search);
      await waitFor(() => expect((picker() as HTMLSelectElement).options[1]?.value).toBe('76'));
      expect(picker()).toHaveProperty('value', '');
      expect(screen.queryByRole('button', { name: 'Создать контакт' })).toBeNull();
      expectDraft();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    });

    it('explains existing links while keeping a matching namesake available by ID', async () => {
      vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([{
        id: 42, clientCaseId: 15, sourceType: 'externalContact', sourceId: 76, externalContactId: 76,
        displayName: search, createdAt: '2026-05-01T10:00:00Z', isArchived: false,
      }]);
      await open();
      vi.mocked(apiService.getContacts).mockResolvedValue([contact, { ...contact, sourceId: 77 }]);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      await screen.findByText(/Среди совпадений есть контакты/);
      expect(Array.from((picker() as HTMLSelectElement).options, option => option.value)).toEqual(['', '77']);
      expect(picker()).toHaveProperty('value', '');
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expectDraft();
    });

    it.each(['{Enter}', ' '])('reaches the second namesake entirely by keyboard with %s', async key => {
      await open();
      const page = [{ ...contact, organizationName: 'Команда А' },
        ...Array.from({ length: 49 }, (_, i) => ({ ...directoryContact(200 + i), fullName: 'Я ' + i }))];
      vi.mocked(apiService.getContacts).mockImplementation(async options => options?.page === 2
        ? [{ ...contact, sourceId: 77, organizationName: 'Команда Б' }]
        : page);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      const user = setupDocumentUser();
      const more = await screen.findByRole('button', { name: 'Ещё записи справочника участников' });
      query().focus();
      async function tabUntil(target: HTMLElement, max: number) {
        for (let i = 0; i < max && document.activeElement !== target; ++i) await user.tab();
        expect(document.activeElement === target).toBe(true);
      }
      await tabUntil(more, 8);
      await user.keyboard('{Enter}');
      const matches = within(await screen.findByRole('list', { name: 'Результаты поиска участников' }));
      const second = await matches.findByRole('button', { name: /#77.*Команда Б/ });
      expect(matches.getByRole('button', { name: /#76.*Команда А/ })).toBeTruthy();
      expect(picker()).toHaveProperty('value', '');
      expect(document.activeElement).toBe(query());
      await tabUntil(second, 4);
      await user.keyboard(key);
      expect(document.activeElement).toBe(screen.getByLabelText('Роль участника'));
      expect(picker()).toHaveProperty('value', '77');
      expectDraft();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    });

    it('distinguishes contacts with the same name after loading another page without picking one automatically', async () => {
      await open();
      const page = [contact, ...Array.from({ length: 49 }, (_, i) => ({ ...directoryContact(200 + i), fullName: 'Я ' + i }))];
      vi.mocked(apiService.getContacts).mockImplementation(async options => options?.page === 2
        ? [{ ...contact, sourceId: 77 }]
        : page);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Ещё записи справочника участников' }));
      const results = within(await screen.findByRole('list', { name: 'Результаты поиска участников' }));
      const second = await results.findByRole('button', { name: search + ' · #77' });
      expect(results.getByRole('button', { name: search + ' · #76' })).toBeTruthy();
      const options = Array.from((picker() as HTMLSelectElement).options, item => [item.value, item.text]);
      expect(options).toContainEqual(['76', search + ' · #76']);
      expect(options).toContainEqual(['77', search + ' · #77']);
      expect(picker()).toHaveProperty('value', '');
      second.focus();
      await setupDocumentUser().keyboard('{Enter}');
      expect(picker()).toHaveProperty('value', '77');
      expectDraft();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    });

    it('keeps hidden contact details out of both the choices and the matching cards', async () => {
      vi.mocked(apiService.getCaseV2).mockResolvedValue(createCase({ canRevealSensitiveData: false }));
      await open();
      vi.mocked(apiService.getContacts).mockResolvedValue([
        { ...contact, email: 'private-a@example.invalid' },
        { ...contact, sourceId: 77, email: 'private-b@example.invalid' },
      ]);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      const results = within(await screen.findByRole('list', { name: 'Результаты поиска участников' }));
      expect(picker().textContent).not.toContain('@example.invalid');
      expect(results.queryByText(/@example.invalid/)).toBeNull();
      expect(results.getByRole('button', { name: search + ' · #77' })).toBeTruthy();
      expect(picker()).toHaveProperty('value', '');
    });

    it('offers visible search matches and requires an explicit choice for a single hit', async () => {
      await open();
      vi.mocked(apiService.getContacts).mockResolvedValue([contact]);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      const results = await screen.findByRole('list', { name: 'Результаты поиска участников' });
      const add = screen.getByRole('button', { name: 'Добавить' });
      expect(picker()).toHaveProperty('value', '');
      expect(add).toHaveProperty('disabled', true);
      const user = setupDocumentUser();
      const match = within(results).getByRole('button', { name: search });
      match.focus();
      await user.keyboard('{Enter}');
      expect(document.activeElement).toBe(screen.getByLabelText('Роль участника'));
      expect(picker()).toHaveProperty('value', '76');
      expect(add).toHaveProperty('disabled', false);
      expectDraft();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    });

    it.each([true, false])('keeps the draft and checks the selected contact after the list refreshes (linked %s)', async (linked) => {
      vi.mocked(apiService.getCaseRelatedParties).mockImplementation(async (_id, archived) => archived && linked ? [{
        id: 42, clientCaseId: 15, sourceType: 'externalContact', sourceId: 76, externalContactId: 76,
        displayName: 'Уже связанный контакт', createdAt: '2026-05-01T10:00:00Z', isArchived: false,
      }] : []);
      await open();
      vi.mocked(apiService.getContacts).mockResolvedValue([contact]);
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      const matches = await screen.findByRole('list', { name: 'Результаты поиска участников' });
      fireEvent.click(within(matches).getByRole('button', { name: search }));
      expect(picker()).toHaveProperty('value', '76');
      fireEvent.click(screen.getByRole('button', { name: 'Показать архив' }));
      await screen.findByRole('button', { name: 'Скрыть архив' });
      const add = screen.getByRole('button', { name: 'Добавить' });
      if (linked) {
        await screen.findByText('Этот участник уже связан с делом. Выберите другую запись или измените поиск.');
        expect(add).toHaveProperty('disabled', true);
        fireEvent.click(add);
      } else {
        expect(picker()).toHaveProperty('value', '76');
        expect(add).toHaveProperty('disabled', false);
      }
      expectDraft();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
    });

    it('rechecks the same external search, ignoring stale and inactive contacts', async () => {
      await open();
      change(screen.getByLabelText('Тип участника'), 'externalContact');
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Создать контакт' }));
      vi.mocked(apiService.getContacts).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...contact, isActive: false }]);
      save();
      const check = await screen.findByRole('button', { name: 'Проверить ещё раз' });
      expect(picker()).toHaveProperty('value', '');
      vi.mocked(apiService.getContacts).mockResolvedValue([contact]);
      fireEvent.click(check);
      await waitFor(() => expect(picker()).toHaveProperty('value', '76'));
      expect(apiService.createExternalContact).toHaveBeenCalledOnce();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    });

    it('discards a late result when the operator switches the search', async () => {
      await open();
      let resolve!: (v: ContactDirectoryItemDto[]) => void;
      vi.mocked(apiService.getContacts).mockReturnValueOnce(new Promise(done => { resolve = done; }));
      change(query(), search);
      await waitFor(() => expect(apiService.getContacts).toHaveBeenCalledOnce());
      change(query(), 'Иной запрос');
      expect(vi.mocked(apiService.getContacts).mock.calls[0][1]?.signal?.aborted).toBe(true);
      await act(async () => resolve([contact]));
      expect(await screen.findByRole('button', { name: 'Создать контакт' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Перейти к найденным контактам' })).toBeNull();
    });

    it('confirms the returned contact ID in the directory and waits for an explicit link', async () => {
      await start();
      vi.mocked(apiService.getContacts).mockResolvedValueOnce([]).mockResolvedValue([{ ...contact, sourceId: 72 }, contact]);
      save();
      await waitFor(() => expect(picker()).toHaveProperty('value', '76'));
      expect(apiService.getContacts).toHaveBeenLastCalledWith({ scope: 'external', search, page: 1, pageSize: 50 }, { signal: expect.any(AbortSignal) });
      expect(apiService.createExternalContact).toHaveBeenCalledOnce();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expectDraft();
      fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));
      await waitFor(() => expect(apiService.addCaseRelatedParty).toHaveBeenCalledWith(15, {
        sourceType: 'externalContact', sourceId: 76, role: 'Заявитель', notes: 'Заявление',
      }));
    });

    it('rechecks the edited name before writing and allows declining a possible duplicate', async () => {
      await start();
      change(editor().getByLabelText(/^ФИО/), 'Другой контакт');
      vi.mocked(apiService.getContacts).mockResolvedValue([{ ...contact, fullName: 'Другой контакт' }]);
      dialogMock.confirm.mockResolvedValueOnce(false);
      save();
      await waitFor(() => expect(dialogMock.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Возможный повтор контакта' })));
      expect(apiService.getContacts).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'Другой контакт' }), expect.anything());
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      expect(screen.getByDisplayValue('Другой контакт')).toBeTruthy();
      fireEvent.click(editor().getByRole('button', { name: 'Отмена' }));
      expect(query()).toHaveProperty('value', search);
      expectDraft();
    });

    it('checks distinct name, telephone and email results before one private duplicate warning', async () => {
      await start();
      const phone = '+70000000001';
      const email = 'search@local.invalid';
      change(editor().getByLabelText('Телефоны'), phone);
      change(editor().getByLabelText('Email'), email);
      const byName = { ...directoryContact(81), fullName: search };
      const byPhone = { ...directoryContact(82), phones: [phone] };
      const byEmail = { ...directoryContact(83), emails: [email] };
      let finish!: (rows: ContactDirectoryItemDto[]) => void;
      const lookups = vi.mocked(apiService.getContacts).mockClear()
        .mockResolvedValueOnce([byName])
        .mockResolvedValueOnce([byPhone])
        .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      dialogMock.confirm.mockResolvedValueOnce(false);
      save();
      await waitFor(() => expect(lookups).toHaveBeenCalledTimes(3));
      expect(lookups.mock.calls.map(([params]) => params?.search)).toEqual([search, phone, email]);
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      await act(async () => finish([byEmail]));
      expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        title: 'Возможный повтор контакта',
        description: expect.stringContaining('«ФИО», «Телефоны», «Email» нашёл разные контакты'),
        signal: expect.any(AbortSignal),
      }));
      const description = dialogMock.confirm.mock.calls[0][0].description;
      for (const value of [search, phone, email, byPhone.fullName, byEmail.fullName]) expect(description).not.toContain(value);
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expect(editor().getByLabelText('Телефоны')).toHaveProperty('value', phone);
      expect(editor().getByLabelText('Email')).toHaveProperty('value', email);
      expectDraft();
    });

    it('counts the same contact once across matching inputs and creates once after confirmation', async () => {
      await start();
      const phone = '+70000000002';
      change(editor().getByLabelText('Телефоны'), phone);
      const existing = { ...directoryContact(82), fullName: search, phones: [phone] };
      vi.mocked(apiService.getContacts).mockClear()
        .mockResolvedValueOnce([existing]).mockResolvedValueOnce([existing]).mockResolvedValue([contact]);
      dialogMock.confirm.mockResolvedValueOnce(true);
      save();
      await waitFor(() => expect(picker()).toHaveProperty('value', '76'));
      expect(dialogMock.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        description: expect.stringContaining('«ФИО», «Телефоны» нашёл один контакт'),
      }));
      expect(apiService.createExternalContact).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fullName: search, phones: [phone] }));
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expectDraft();
    });

    it('does not let an earlier name match mask a failed email check', async () => {
      await start();
      change(editor().getByLabelText('Email'), 'check@local.invalid');
      const lookups = vi.mocked(apiService.getContacts).mockClear()
        .mockResolvedValueOnce([contact]).mockRejectedValueOnce(new Error('Нет связи со справочником'));
      save();
      await waitFor(() => expect(editor().getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false));
      expect(lookups.mock.calls.map(([params]) => params?.search)).toEqual([search, 'check@local.invalid']);
      expect(dialogMock.confirm).not.toHaveBeenCalled();
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      expect(editor().getByLabelText('Email')).toHaveProperty('value', 'check@local.invalid');
      expectDraft();
    });

    it('does not interpret a lookup failure as permission to create', async () => {
      await open();
      vi.mocked(apiService.getContacts).mockRejectedValueOnce(new Error('Unavailable'));
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Повторить поиск в контактах' }));
      expect(apiService.getContacts).toHaveBeenCalledTimes(2);
      expect(await screen.findByRole('button', { name: 'Создать контакт' })).toBeTruthy();
    });

    it('does not request contacts without confirmed view access', async () => {
      await open({ canLookupContacts: false });
      change(query(), search);
      await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledWith(expect.objectContaining({ search }), expect.anything()));
      expect(apiService.getContacts).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Создать контакт' })).toBeNull();
    });

    it('waits for the next page when a new contact is not among the first fifty', async () => {
      await start();
      vi.mocked(apiService.getContacts).mockResolvedValueOnce([]).mockResolvedValueOnce(
        Array.from({ length: 50 }, (_, i) => ({ ...contact, sourceId: 100 + i }))).mockResolvedValue([contact]);
      save();
      const more = await screen.findByRole('button', { name: 'Ещё записи справочника участников' });
      expect(picker()).toHaveProperty('value', '');
      fireEvent.click(more);
      await waitFor(() => expect(picker()).toHaveProperty('value', '76'));
      expect(apiService.createExternalContact).toHaveBeenCalledOnce();
    });

    it('loads organizations on demand within the contact owner and only with permission', async () => {
      await open({ canViewContactLegalEntities: true });
      vi.mocked(apiService.getLegalEntities).mockReset().mockResolvedValue([]);
      change(query(), search);
      const create = await screen.findByRole('button', { name: 'Создать контакт' });
      expect(apiService.getLegalEntities).not.toHaveBeenCalled();
      fireEvent.click(create);
      await waitFor(() => expect(apiService.getLegalEntities).toHaveBeenCalledOnce());
      expect(apiService.getLegalEntities).toHaveBeenCalledWith(undefined, { signal: expect.any(AbortSignal) });
      fireEvent.click(editor().getByRole('button', { name: 'Отмена' }));
      expectDraft();
    });

    it('handles an unconfirmed write without selecting or adding an unverified contact', async () => {
      await start();
      vi.mocked(apiService.createExternalContact).mockResolvedValueOnce({ ...contact, sourceId: 0 });
      save();
      expect(await editor().findByText(/Проверьте справочник перед повторным созданием/)).toBeTruthy();
      expect(screen.queryByText('Контакт сохранён')).toBeNull();
      expect(picker()).toHaveProperty('value', '');
      expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
      expectDraft();
    });

    it('leaves the edited name and notes available when the last duplicate check fails', async () => {
      await start();
      vi.mocked(apiService.getContacts).mockRejectedValueOnce(new Error('Нет связи со справочником'));
      save();
      await waitFor(() => expect(editor().getByRole('button', { name: 'Сохранить' })).toHaveProperty('disabled', false));
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      expect(editor().getByLabelText(/^ФИО/)).toHaveProperty('value', search);
      expectDraft();
    });

    it('discards an obsolete editor on permission change during the final check', async () => {
      await open();
      change(query(), search);
      fireEvent.click(await screen.findByRole('button', { name: 'Создать контакт' }));
      let resolve!: (v: ContactDirectoryItemDto[]) => void;
      vi.mocked(apiService.getContacts).mockReturnValueOnce(new Promise(done => { resolve = done; }));
      save();
      await waitFor(() => expect(apiService.getContacts).toHaveBeenCalledTimes(2));
      act(() => { window.dispatchEvent(new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', reason: 'role-permissions-changed' } })); });
      await act(async () => resolve([]));
      expect(apiService.createExternalContact).not.toHaveBeenCalled();
      expect(screen.queryByText('Новый контакт')).toBeNull();
    });
  });

  it('participant directory: external contacts use bounded external scope and an explicit final page', async () => {
    vi.mocked(apiService.getContacts).mockImplementation(async query => query?.page === 2 ? [directoryContact(1050)] : Array.from({ length: 50 }, (_, index) => directoryContact(1000 + index)));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'externalContact' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ещё записи справочника участников' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options)).toHaveLength(52));
    expect(apiService.getContacts).toHaveBeenLastCalledWith({ scope: 'external', search: undefined, page: 2, pageSize: 50 }, { signal: expect.any(AbortSignal) });
    expect(screen.queryByRole('button', { name: 'Ещё записи справочника участников' })).toBeNull();
  });

  it('participant directory: a pending unrelated source cannot hold the selected client directory', async () => {
    vi.mocked(apiService.getContacts).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '30')).toBe(true));
    expect(apiService.getContacts).not.toHaveBeenCalled();
  });

  it('participant directory: changing source aborts and rejects the prior directory response', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getLegalEntityDirectoryPage>>) => void;
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    await waitFor(() => expect(apiService.getLegalEntityDirectoryPage).toHaveBeenCalledOnce());
    const signal = vi.mocked(apiService.getLegalEntityDirectoryPage).mock.calls[0][1]?.signal;
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'client' } });
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '30')).toBe(true));
    await act(async () => finish({ items: [{ id: 888, shortName: 'Прежняя организация' }], total: 1, page: 1, pageSize: 50 }));
    expect(signal?.aborted).toBe(true);
    expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '888')).toBe(false);
    expect(screen.getByLabelText('Тип участника')).toHaveProperty('value', 'client');
    expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '30')).toBe(true);
  });

  it('participant directory: an old search response cannot replace a newer query', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getLegalEntityDirectoryPage>>) => void;
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => query?.search === 'прежний' ? new Promise(resolve => { finish = resolve; }) : ({ items: [{ id: 250, shortName: 'Новая организация' }], total: 1, page: query?.page ?? 1, pageSize: 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    fireEvent.change(screen.getByLabelText('Поиск участника дела'), { target: { value: 'прежний' } });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    const signal = vi.mocked(apiService.getLegalEntityDirectoryPage).mock.calls.at(-1)?.[1]?.signal;
    fireEvent.change(screen.getByLabelText('Поиск участника дела'), { target: { value: 'новый' } });
    await waitFor(() => expect(apiService.getLegalEntityDirectoryPage).toHaveBeenLastCalledWith({ search: 'новый', page: 1, pageSize: 50 }, { signal: expect.any(AbortSignal) }));
    await act(async () => finish({ items: [{ id: 888, shortName: 'Прежняя организация' }], total: 1, page: 1, pageSize: 50 }));
    expect(signal?.aborted).toBe(true);
    expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '888')).toBe(false);
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '250')).toBe(true));
  });

  it('participant directory: current server matches are retained for fields absent from the option label', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await choosePageParticipantSource();
    fireEvent.change(screen.getByLabelText('Поиск участника дела'), { target: { value: 'адрес из серверного поиска' } });
    await waitFor(() => expect(apiService.getLegalEntityDirectoryPage).toHaveBeenLastCalledWith({ search: 'адрес из серверного поиска', page: 1, pageSize: 50 }, { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '25')).toBe(true));
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '');
  });

  it('participant directory: a source failure does not prevent switching to another permitted source', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockRejectedValue(new Error('Hidden source failure'));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' });
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'client' } });
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '30')).toBe(true));
    expect(screen.queryByRole('button', { name: 'Повторить загрузку справочника участников' })).toBeNull();
  });

  it('participant directory: failed next-page retry preserves the previous selection and draft', async () => {
    let failed = false;
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => {
      if (query?.page === 2 && !failed) { failed = true; throw new Error('Hidden page failure'); }
      return { items: [{ id: query?.page === 2 ? 251 : 25, shortName: 'Организация' }], total: 51, page: query?.page ?? 1, pageSize: 50 };
    });
    vi.mocked(apiService.addCaseRelatedParty).mockReturnValue(new Promise(() => {}));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await choosePageParticipantSource();
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: 'Ответчик' } });
    fireEvent.change(screen.getByLabelText('Основание связи участника'), { target: { value: 'Сохранённое основание' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ещё записи справочника участников' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '251')).toBe(true));
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '25');
    expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', 'Ответчик');
    expect(screen.getByLabelText('Основание связи участника')).toHaveProperty('value', 'Сохранённое основание');
    fireEvent.click(screen.getByRole('button', { name: /^Добавить$/u }));
    expect(apiService.addCaseRelatedParty).toHaveBeenCalledWith(15, { sourceType: 'legalEntity', sourceId: 25, role: 'Ответчик', notes: 'Сохранённое основание' });
  });

  it('participant directory: duplicate next-page records are merged without dropping new choices', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => ({ items: (query?.page === 2 ? [25, 251] : [25]).map(id => ({ id, shortName: `Организация ${id}` })), total: 51, page: query?.page ?? 1, pageSize: 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await choosePageParticipantSource();
    fireEvent.click(screen.getByRole('button', { name: 'Ещё записи справочника участников' }));
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).map(option => option.value)).toEqual(['', '25', '251']));
  });

  it.each(['total', 'page', 'size', 'id', 'duplicate'] as const)('participant directory: invalid %s result is an explicit refusal', async kind => {
    const item = { ...createCase().client!, id: kind === 'id' ? 0 : 31 };
    vi.mocked(apiService.getClientsV2).mockResolvedValue({ items: kind === 'duplicate' ? [item, item] : [item], total: kind === 'total' ? -1 : 2, page: kind === 'page' ? 2 : 1, pageSize: kind === 'size' ? 200 : 50 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' });
    expect(screen.getByRole('button', { name: /^Добавить$/u })).toHaveProperty('disabled', true);
    expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).map(option => option.value)).toEqual(['']);
  });

  it.each(['foreign', 'oversized'] as const)('participant directory: invalid external %s payload cannot provide a selection', async kind => {
    vi.mocked(apiService.getContacts).mockResolvedValue(kind === 'foreign' ? [{ ...directoryContact(44), sourceType: 'client' }] : Array.from({ length: 51 }, (_, index) => directoryContact(index + 1000)));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'externalContact' } });
    await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' });
    expect(screen.getByRole('button', { name: /^Добавить$/u })).toHaveProperty('disabled', true);
  });

  it('participant directory: double next-page click reserves only one page and excludes a cached add', async () => {
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => query?.page === 2 ? new Promise(() => {}) : ({ items: [{ id: 25, shortName: 'Организация' }], total: 101, page: 1, pageSize: 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const add = await choosePageParticipantSource();
    const more = screen.getByRole('button', { name: 'Ещё записи справочника участников' });
    act(() => { fireEvent.click(more); fireEvent.click(more); fireEvent.click(add); });
    await waitFor(() => expect(apiService.getLegalEntityDirectoryPage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiService.getLegalEntityDirectoryPage).mock.calls.map(([query]) => query?.page)).toEqual([1, 2]);
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
  });

  it('participant directory: an immediate query change rejects the cached add and clears selection', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    const add = await choosePageParticipantSource();
    act(() => { fireEvent.change(screen.getByLabelText('Поиск участника дела'), { target: { value: 'новый поиск' } }); fireEvent.click(add); });
    expect(apiService.addCaseRelatedParty).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '');
  });

  it.each(['retry', 'more'] as const)('participant directory: replaced login rejects old %s control before rerender', async control => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    if (control === 'retry') vi.mocked(apiService.getLegalEntityDirectoryPage).mockRejectedValue(new Error('Unavailable'));
    else vi.mocked(apiService.getLegalEntityDirectoryPage).mockResolvedValue({ items: [{ id: 25, shortName: 'Организация' }], total: 51, page: 1, pageSize: 50 });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    const button = await screen.findByRole('button', { name: control === 'retry' ? 'Повторить загрузку справочника участников' : 'Ещё записи справочника участников' });
    const reads = vi.mocked(apiService.getLegalEntityDirectoryPage).mock.calls.length;
    session.replace('actor');
    fireEvent.click(button);
    expect(apiService.getLegalEntityDirectoryPage).toHaveBeenCalledTimes(reads);
  });


  it('participant directory lifetime: revoking edit aborts a pending read and hides its late source', async () => {
    let finish!: (value: Awaited<ReturnType<typeof apiService.getClientsV2>>) => void;
    vi.mocked(apiService.getClientsV2).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledOnce());
    const signal = vi.mocked(apiService.getClientsV2).mock.calls[0][1]?.signal;
    view.rerender(<CaseDetailPage {...props} canEdit={false} />);
    await act(async () => finish({ items: [{ ...createCase().client!, id: 31, name: 'Поздний источник' }], total: 1, page: 1, pageSize: 50 }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByLabelText('Участник дела')).toBeNull();
    expect(screen.queryByText('Поздний источник')).toBeNull();
    expect(apiService.getClientsV2).toHaveBeenCalledOnce();
  });

  it('participant directory lifetime: token refresh retains the current query and avoids a duplicate read', async () => {
    const session = documentCopyTestSession(); onTestFinished(() => session.restore());
    vi.mocked(apiService.getClientsV2).mockReturnValue(new Promise(() => {}));
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledOnce());
    const signal = vi.mocked(apiService.getClientsV2).mock.calls[0][1]?.signal;
    session.refresh();
    view.rerender(<CaseDetailPage {...props} />);
    expect(signal?.aborted).toBe(false);
    expect(apiService.getClientsV2).toHaveBeenCalledOnce();
  });

  it('participant directory lifetime: rapid input sends only the final debounced search', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledOnce());
    const search = screen.getByLabelText('Поиск участника дела');
    act(() => {
      fireEvent.change(search, { target: { value: 'a' } });
      fireEvent.change(search, { target: { value: 'ab' } });
      fireEvent.change(search, { target: { value: ' abc ' } });
    });
    await waitFor(() => expect(apiService.getClientsV2).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiService.getClientsV2).mock.calls.map(([query]) => query?.search)).toEqual([undefined, 'abc']);
  });


  it.each([401, 403])('participant directory denial baseline: HTTP %s on the next page clears private choices', async status => {
    let allowed = true;
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => {
      if (query?.page === 2 && allowed) { allowed = false; throw new Error(`HTTP ${status} Private directory denial`); }
      return { items: [{ id: 25, shortName: 'Закрытая организация' }], total: 51, page: query?.page ?? 1, pageSize: 50 };
    });
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    await choosePageParticipantSource();
    fireEvent.change(screen.getByLabelText('Роль участника'), { target: { value: 'Представитель' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ещё записи справочника участников' }));
    const retry = await screen.findByRole('button', { name: 'Повторить загрузку справочника участников' });
    expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).map(option => option.value)).toEqual(['']);
    expect(screen.getByLabelText('Участник дела')).toHaveProperty('value', '');
    expect(screen.getByLabelText('Роль участника')).toHaveProperty('value', 'Представитель');
    fireEvent.click(retry);
    await waitFor(() => expect(apiService.getLegalEntityDirectoryPage).toHaveBeenCalledTimes(3));
    expect(vi.mocked(apiService.getLegalEntityDirectoryPage).mock.calls.map(([query]) => query?.page)).toEqual([1, 2, 1]);
  });

  it('connection refresh: restores an unsaved editor only after a fresh case read and never saves automatically', async () => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true, caseRefreshKey: 0 };
    const view = render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Retained private draft' } });
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledOnce());
    let finish!: (row: ClientCase) => void;
    vi.mocked(apiService.getCaseV2).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(screen.queryByDisplayValue('Retained private draft')).toBeNull();
    expect(screen.getByText('Загрузка карточки дела...')).toBeTruthy();
    await act(async () => finish(createCase({ strategy: 'Fresh server strategy' })));
    expect(await screen.findByDisplayValue('Retained private draft')).toBeTruthy();
    await waitFor(() => expect(apiService.getCaseDocuments).toHaveBeenCalledTimes(2));
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Карточка дела' }));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} />);
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(screen.queryByDisplayValue('Retained private draft')).toBeNull();
  });

  it.each(['user-role-changed', 'role-permissions-changed'])('connection refresh: an explicit %s invalidates the draft before delayed permission props arrive', async reason => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    render(<CaseDetailPage {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Known revoked scope draft' } });
    let finish!: (row: ClientCase) => void;
    vi.mocked(apiService.getCaseV2).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', reason } }));
    expect(screen.queryByDisplayValue('Known revoked scope draft')).toBeNull();
    await act(async () => finish(createCase()));
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('connection refresh: normal messages and reconnect signals do not declare an explicit access change', async () => {
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Same scope draft' } });
    for (const detail of [{ source: 'realtime', reason: 'created' }, { source: 'realtime', reason: 'reconnected' },
      { source: 'inbox', reason: 'user-role-changed' }]) fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail }));
    expect(screen.getByDisplayValue('Same scope draft')).toBeTruthy();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('connection refresh: a successful save clears the closed draft before reconnecting', async () => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Explicitly saved strategy' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]);
    expect(await screen.findByText('Карточка дела обновлена.')).toBeTruthy();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
    expect(apiService.updateCaseV2).toHaveBeenCalledOnce();
  });

  it.each([401, 403])('connection refresh: a server %s during save clears the draft before a later permitted read', async status => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Access denied draft' } });
    vi.mocked(apiService.updateCaseV2).mockRejectedValueOnce(new Error('HTTP ' + status));
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByDisplayValue('Access denied draft')).toBeNull();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
    expect(apiService.updateCaseV2).toHaveBeenCalledOnce();
  });

  it('connection refresh: a retained draft keeps its original concurrency source and preserves fields on conflict', async () => {
    const original = createCase({ strategy: 'Original server strategy', feeAmount: 100 });
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(original);
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'My unsaved strategy' } });
    vi.mocked(apiService.getCaseV2).mockResolvedValueOnce(createCase({ strategy: 'Other employee strategy', feeAmount: 200 }));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByDisplayValue('My unsaved strategy')).toBeTruthy();
    vi.mocked(apiService.updateCaseV2).mockRejectedValueOnce(new Error('HTTP 409 - {"message":"Дело изменено другим сотрудником"}'));
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce());
    expect(vi.mocked(apiService.updateCaseV2).mock.calls[0][2]).toMatchObject({ strategy: original.strategy, feeAmount: 100 });
    expect(await screen.findByText('Дело изменено другим сотрудником')).toBeTruthy();
    expect(screen.getByDisplayValue('My unsaved strategy')).toBeTruthy();
    expect(screen.queryByText('Карточка дела обновлена.')).toBeNull();
  });

  it.each(['success', 'denial'])('connection refresh: an old save %s response cannot overwrite the retained draft or show a success notice', async response => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<StrictMode><CaseDetailPage {...props} caseRefreshKey={0} /></StrictMode>);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Current unsaved draft' } });
    let finish!: (row: ClientCase) => void;
    let fail!: (reason: Error) => void;
    vi.mocked(apiService.updateCaseV2).mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    fireEvent.click(screen.getAllByRole('button', { name: /Сохранить дело/ })[0]);
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledOnce());
    view.rerender(<StrictMode><CaseDetailPage {...props} caseRefreshKey={1} /></StrictMode>);
    expect(await screen.findByDisplayValue('Current unsaved draft')).toBeTruthy();
    await act(async () => {
      if (response === 'denial') fail(new Error('HTTP 403'));
      else finish(createCase({ strategy: 'Stale save response' }));
    });
    expect(screen.queryByDisplayValue('Stale save response')).toBeNull();
    expect(screen.getByDisplayValue('Current unsaved draft')).toBeTruthy();
    expect(screen.queryByText('Карточка дела обновлена.')).toBeNull();
    expect(apiService.updateCaseV2).toHaveBeenCalledOnce();
    view.rerender(<StrictMode><CaseDetailPage {...props} caseRefreshKey={2} /></StrictMode>);
    expect(await screen.findByDisplayValue('Current unsaved draft')).toBeTruthy();
  });

  it.each(['Failed to fetch', 'HTTP 503'])('connection refresh: keeps a draft hidden after %s until an explicit successful retry', async failure => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Hidden network draft' } });
    vi.mocked(apiService.getCaseV2).mockRejectedValueOnce(new Error(failure));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByDisplayValue('Hidden network draft')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить загрузку' }));
    expect(await screen.findByDisplayValue('Hidden network draft')).toBeTruthy();
    expect(apiService.getCaseV2).toHaveBeenCalledTimes(3);
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it('connection refresh: a hidden network draft cannot survive a later access-scope replacement', async () => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Former scope hidden draft' } });
    vi.mocked(apiService.getCaseV2).mockRejectedValueOnce(new Error('Failed to fetch'));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    await screen.findByRole('alert');
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} canEdit={false} />);
    await act(async () => {});
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={3} />);
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(screen.queryByDisplayValue('Former scope hidden draft')).toBeNull();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404])('connection refresh: a fresh %s discards the draft even if later access succeeds', async status => {
    const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
    const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
    fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Denied private draft' } });
    vi.mocked(apiService.getCaseV2).mockRejectedValueOnce(new Error('HTTP ' + status));
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={1} />);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('HTTP ' + status));
    expect(screen.queryByDisplayValue('Denied private draft')).toBeNull();
    view.rerender(<CaseDetailPage {...props} caseRefreshKey={2} />);
    expect(await screen.findByRole('button', { name: 'Редактировать дело' })).toBeTruthy();
    expect(apiService.updateCaseV2).not.toHaveBeenCalled();
  });

  it.each(['case', 'case-access', 'task-access', 'rights', 'actor', 'login', 'logout'] as const)(
    'connection refresh: discards a draft across the %s boundary', async boundary => {
      const session = documentCopyTestSession(); onTestFinished(() => session.restore());
      const props = { caseId: 15, onBack: vi.fn(), canEdit: true };
      const view = render(<CaseDetailPage {...props} caseRefreshKey={0} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Редактировать дело' }));
      fireEvent.change(screen.getByLabelText('Стратегия и план действий'), { target: { value: 'Old scope private draft' } });
      if (boundary === 'actor') session.replace('actor');
      if (boundary === 'login') session.replace('login');
      if (boundary === 'logout') session.replace('logout');
      view.rerender(<CaseDetailPage {...props} caseRefreshKey={1}
        caseId={boundary === 'case' ? 16 : 15} canEdit={boundary !== 'rights'}
        caseAccessKey={boundary === 'case-access' ? 'new' : undefined}
        taskAccessKey={boundary === 'task-access' ? 'new' : undefined} />);
      await act(async () => {});
      expect(screen.queryByDisplayValue('Old scope private draft')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Редактирование дела' })).toBeNull();
      expect(apiService.updateCaseV2).not.toHaveBeenCalled();
    },
  );

  it('participant directory linked page: an excluded first portion still exposes the next available choices', async () => {
    vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([{ id: 61, clientCaseId: 15, sourceType: 'legalEntity', sourceId: 25, legalEntityId: 25, displayName: 'Связанная организация', role: 'Ответчик', createdAt: '2026-11-04T00:00:00Z' }]);
    vi.mocked(apiService.getLegalEntityDirectoryPage).mockImplementation(async query => ({ items: [{ id: query?.page === 2 ? 251 : 25, shortName: 'Организация' }], total: 51, page: query?.page ?? 1, pageSize: 50 }));
    render(<CaseDetailPage caseId={15} onBack={vi.fn()} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
    fireEvent.change(screen.getByLabelText('Тип участника'), { target: { value: 'legalEntity' } });
    const more = await screen.findByRole('button', { name: 'Ещё записи справочника участников' });
    expect((screen.getByLabelText('Участник дела') as HTMLSelectElement).options[0].textContent).toBe('В этой порции нет доступных записей');
    fireEvent.click(more);
    await waitFor(() => expect(Array.from((screen.getByLabelText('Участник дела') as HTMLSelectElement).options).some(option => option.value === '251')).toBe(true));
  });

});
