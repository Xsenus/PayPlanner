import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { DialogProvider } from '../../contexts/DialogContext';
import { apiService } from '../../services/api';
import type { ClientCase } from '../../types';
import type { TaskJournalItem } from '../../utils/taskJournalStore';
import { CasesRegistry } from './CasesRegistry';
import { documentCopyTestSession } from '../../test/documentCopySession';

function mockPrintWindow() {
  const preview = {
    opener: window,
    document: document.implementation.createHTMLDocument(),
    location: { replace: vi.fn() },
    close: vi.fn(),
    closed: false,
  };
  const open = vi.spyOn(window, 'open').mockReturnValue(preview as unknown as Window);
  onTestFinished(() => open.mockRestore());
  return { open, preview };
}

const authState = vi.hoisted(() => ({
  user: {
    id: 7,
    fullName: 'Администратор',
    email: 'admin@example.com',
    role: { id: 1, name: 'admin' },
  },
  isAdmin: true,
}));

const viewsKey = 'pp.cases_registry_views.v2.user:7';
const otherViewsKey = 'pp.cases_registry_views.v2.user:8';
const tableKey = 'pp.cases_registry_table_settings.v2.user:7';

const permissionsState = vi.hoisted(() => ({
  casesCanExport: true,
  casesCanEdit: true,
  clientsCanView: true,
  legalEntitiesCanView: true,
  paymentsCanView: true,
  paymentsViewScope: 'all',
}));

const dialogMock = vi.hoisted(() => ({
  prompt: vi.fn(),
}));

function createTaskJournalItem(overrides: Partial<TaskJournalItem> = {}): TaskJournalItem {
  return {
    id: 501,
    objectName: 'Дело',
    title: 'Проверить дело',
    description: '',
    assigneeName: 'Администратор',
    authorName: 'Система',
    dueAt: '2026-05-20T10:00:00Z',
    plannedDurationMinutes: 60,
    type: 'task',
    priority: 'normal',
    status: 'new',
    result: '',
    reminders: [],
    channels: [],
    tags: [],
    createdAt: '2026-05-19T10:00:00Z',
    updatedAt: '2026-05-19T10:00:00Z',
    ...overrides,
  };
}

vi.mock('../../services/api', async (importOriginal) => ({
  ApiHttpFailure: (await importOriginal<typeof import('../../services/api')>()).ApiHttpFailure,
  apiService: {
    getCasesV2: vi.fn(),
    exportCasesRegistryCsv: vi.fn(),
    exportCasesRegistryExcel: vi.fn(),
    exportCasesRegistryPdf: vi.fn(),
    getCasesRegistryPrintHtml: vi.fn(),
    getActResponsibles: vi.fn(),
    bulkUpdateCases: vi.fn(),
    getCaseAccessRequests: vi.fn(),
    resolveCaseAccessRequest: vi.fn(),
    createTaskJournalCaseAutomationTask: vi.fn(),
    getTaskBillingContext: vi.fn(async (params: { clientCaseId: number; clientId?: number; legalEntityId?: number }) => ({ ...params, clientCaseTitle: 'Дело', contracts: [] })),
    createTaskJournalItem: vi.fn(),
    runCaseCourtSync: vi.fn(),
    createCaseV2: vi.fn(),
    updateCaseV2: vi.fn(),
    reviewCasePosition: vi.fn(),
    updateCaseControl: vi.fn(),
    getCaseDocumentTemplates: vi.fn(),
    getCasePositionTemplates: vi.fn(),
    getCaseDocuments: vi.fn(),
    getTaskJournalItems: vi.fn(),
    getClientCaseFinanceSummaries: vi.fn(),
    getLegalEntityCaseFinanceSummaries: vi.fn(),
    markCaseActivity: vi.fn(),
    getCaseRelatedParties: vi.fn(),
    getCourtRecoveries: vi.fn(),
    getContacts: vi.fn(),
    getClients: vi.fn(),
    getLegalEntities: vi.fn(),
    getLegalEntitiesPaged: vi.fn(),
    getUserSetting: vi.fn(),
    upsertUserSetting: vi.fn(),
  },
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: authState.user,
    isAdmin: () => authState.isAdmin,
  }),
}));

vi.mock('../../hooks/useRolePermissions', () => ({
  useRolePermissions: () => {
    const section = {
      canView: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canExport: true,
      viewScope: 'all',
    };

    return {
      calendar: { ...section, canViewAnalytics: true },
      tasks: { ...section },
      reports: { ...section },
      calculator: { ...section },
      legalEntities: { ...section, canView: permissionsState.legalEntitiesCanView },
      clients: { ...section, canView: permissionsState.clientsCanView },
      cases: { ...section, canExport: permissionsState.casesCanExport, canEdit: permissionsState.casesCanEdit },
      accounts: { ...section },
      acts: { ...section },
      payments: { ...section, canView: permissionsState.paymentsCanView, viewScope: permissionsState.paymentsViewScope },
      contracts: { ...section },
      dictionaries: { ...section },
      roles: { ...section },
      audit: { ...section },
    };
  },
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => dialogMock,
}));

function createCase(overrides: Partial<ClientCase> = {}): ClientCase {
  return {
    id: 1,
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
    caseNumber: '2026-001',
    caseType: 'Банкротство',
    stage: 'Подготовка заявления',
    responsibleUserId: 7,
    responsibleUserName: 'Кожеваткин Андрей Владимирович',
    startDate: '2026-05-10',
    dueDate: '2026-06-15',
    feeAmount: 150000,
    incomeTotal: 50000,
    incomePaid: 35000,
    incomeOutstanding: 15000,
    incomeCount: 2,
    lastViewedAt: '2026-05-12T10:15:00Z',
    lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
    activityConfirmedAt: '2026-05-12T10:20:00Z',
    activityConfirmedByUserName: 'Кожеваткин Андрей Владимирович',
    inactivityRemindersEnabled: true,
    priority: 'high',
    courtName: 'Арбитражный суд Самарской области',
    courtCaseNumber: 'А55-12345/2026',
    nextHearingAt: '2026-05-20T09:30:00Z',
    title: 'ЗЕМЦОВ - банкротство',
    description: 'Подготовить заявление',
    status: 'Open',
    createdAt: '2026-05-01T10:00:00Z',
    ...overrides,
  } as ClientCase;
}

const registryTextFilters = {
  caseNumber: '2026-001',
  caseTitle: 'Земцов',
  clientName: 'Виктор',
  courtName: 'Арбитражный суд',
  courtCaseNumber: 'А55-123',
};
const registryHearingFilters = { hearingFrom: '2026-05-21', hearingTo: '2026-05-24' };
const enterRegistryColumnFilters = () => {
  fireEvent.click(screen.getByText('Номер, название, клиент и суд', { selector: 'summary' }));
  fireEvent.change(screen.getByLabelText('По внутреннему номеру'), { target: { value: registryTextFilters.caseNumber } });
  fireEvent.change(screen.getByLabelText('По названию дела'), { target: { value: registryTextFilters.caseTitle } });
  fireEvent.change(screen.getByLabelText('По клиенту или юрлицу'), { target: { value: registryTextFilters.clientName } });
  fireEvent.change(screen.getByLabelText('По названию суда'), { target: { value: registryTextFilters.courtName } });
  fireEvent.change(screen.getByLabelText('По номеру дела в суде'), { target: { value: registryTextFilters.courtCaseNumber } });
  fireEvent.change(screen.getByLabelText('Заседание с'), { target: { value: registryHearingFilters.hearingFrom } });
  fireEvent.change(screen.getByLabelText('Заседание по'), { target: { value: registryHearingFilters.hearingTo } });
};

const registryTimestampFilters = {
  createdFrom: '2026-05-02',
  createdTo: '2026-05-10',
  updatedFrom: '2026-05-18',
  updatedTo: '2026-05-24',
};

function enterRegistryTimestampFilters() {
  fireEvent.change(screen.getByLabelText('Создано с'), { target: { value: registryTimestampFilters.createdFrom } });
  fireEvent.change(screen.getByLabelText('Создано по'), { target: { value: registryTimestampFilters.createdTo } });
  fireEvent.change(screen.getByLabelText('Обновлено с'), { target: { value: registryTimestampFilters.updatedFrom } });
  fireEvent.change(screen.getByLabelText('Обновлено по'), { target: { value: registryTimestampFilters.updatedTo } });
}

describe('CasesRegistry', () => {
  beforeEach(() => {
    dialogMock.prompt.mockReset();
    dialogMock.prompt.mockResolvedValue('\u0410\u043a\u0442\u0438\u0432\u043d\u044b\u0435 \u0417\u0435\u043c\u0446\u043e\u0432');
    authState.isAdmin = true;
    permissionsState.casesCanExport = true;
    permissionsState.casesCanEdit = true;
    permissionsState.clientsCanView = true;
    permissionsState.legalEntitiesCanView = true;
    permissionsState.paymentsCanView = true;
    permissionsState.paymentsViewScope = 'all';
    window.localStorage.removeItem('pp.cases_registry_views.v1');
    window.localStorage.removeItem(viewsKey);
    window.localStorage.removeItem(otherViewsKey);
    authState.user.id = 7;
    vi.mocked(apiService.getCasesV2).mockReset();
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase()],
      total: 1,
      page: 1,
      pageSize: 25,
    });
    vi.mocked(apiService.exportCasesRegistryCsv).mockReset();
    vi.mocked(apiService.exportCasesRegistryCsv).mockResolvedValue({
      blob: new Blob(['csv'], { type: 'text/csv' }),
      fileName: 'cases-registry.csv',
    });
    vi.mocked(apiService.exportCasesRegistryExcel).mockReset();
    vi.mocked(apiService.exportCasesRegistryExcel).mockResolvedValue({
      blob: new Blob(['xls'], { type: 'application/vnd.ms-excel' }),
      fileName: 'cases-registry.xls',
    });
    vi.mocked(apiService.exportCasesRegistryPdf).mockReset();
    vi.mocked(apiService.exportCasesRegistryPdf).mockResolvedValue({
      blob: new Blob(['pdf'], { type: 'application/pdf' }),
      fileName: 'cases-registry.pdf',
    });
    vi.mocked(apiService.getCasesRegistryPrintHtml).mockReset();
    vi.mocked(apiService.getCasesRegistryPrintHtml).mockResolvedValue('<html><body>cases</body></html>');
    vi.mocked(apiService.getActResponsibles).mockReset();
    vi.mocked(apiService.getActResponsibles).mockResolvedValue([
      { id: 7, fullName: 'Кожеваткин Андрей Владимирович' },
      { id: 8, fullName: 'Диденко Анна Владимировна' },
    ]);
    vi.mocked(apiService.bulkUpdateCases).mockReset();
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ updated: 1, requested: 1 });
    vi.mocked(apiService.getCaseAccessRequests).mockReset();
    vi.mocked(apiService.getCaseAccessRequests).mockResolvedValue([]);
    vi.mocked(apiService.resolveCaseAccessRequest).mockReset();
    vi.mocked(apiService.resolveCaseAccessRequest).mockResolvedValue({
      clientCaseId: 1,
      granted: true,
      resolvedAt: '2026-05-19T10:00:00Z',
      resolvedByUserName: 'Администратор',
      isHiddenFromExecutor: false,
    });
    vi.mocked(apiService.createTaskJournalCaseAutomationTask).mockReset();
    vi.mocked(apiService.createTaskJournalCaseAutomationTask).mockResolvedValue(createTaskJournalItem());
    vi.mocked(apiService.createTaskJournalItem).mockReset();
    vi.mocked(apiService.createTaskJournalItem).mockResolvedValue(createTaskJournalItem());
    vi.mocked(apiService.runCaseCourtSync).mockReset();
    vi.mocked(apiService.runCaseCourtSync).mockResolvedValue({
      clientCaseId: 1,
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
    vi.mocked(apiService.createCaseV2).mockReset();
    vi.mocked(apiService.createCaseV2).mockResolvedValue(createCase({ id: 99, title: 'Новое дело' }));
    vi.mocked(apiService.updateCaseV2).mockReset();
    vi.mocked(apiService.updateCaseV2).mockImplementation(async (id, payload) => createCase({ ...payload, id }));
    vi.mocked(apiService.updateCaseControl).mockReset();
    vi.mocked(apiService.updateCaseControl).mockResolvedValue(createCase({ isUnderControl: true }));
    vi.mocked(apiService.getCaseDocumentTemplates).mockReset();
    vi.mocked(apiService.getCaseDocumentTemplates).mockResolvedValue([]);
    vi.mocked(apiService.getCasePositionTemplates).mockResolvedValue({ items: [], canManageShared: false });
    vi.mocked(apiService.getCaseDocuments).mockReset();
    vi.mocked(apiService.getCaseDocuments).mockResolvedValue([]);
    vi.mocked(apiService.getCourtRecoveries).mockReset();
    vi.mocked(apiService.getCourtRecoveries).mockResolvedValue({
      awardedAmount: null,
      receivedAmount: 0,
      remainingAmount: null,
      linkedPayments: [],
      availablePayments: [],
      hasMoreAvailablePayments: false,
      hasCompletePaymentVisibility: true,
    });
    vi.mocked(apiService.getTaskJournalItems).mockReset();
    vi.mocked(apiService.getTaskJournalItems).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
    vi.mocked(apiService.getClientCaseFinanceSummaries).mockReset();
    vi.mocked(apiService.getClientCaseFinanceSummaries).mockResolvedValue([]);
    vi.mocked(apiService.getLegalEntityCaseFinanceSummaries).mockReset();
    vi.mocked(apiService.getLegalEntityCaseFinanceSummaries).mockResolvedValue([]);
    vi.mocked(apiService.markCaseActivity).mockReset();
    vi.mocked(apiService.markCaseActivity).mockResolvedValue({
      lastViewedAt: '2026-05-12T10:15:00Z',
      lastViewedByUserId: 7,
      lastViewedByUserName: 'Кожеваткин Андрей Владимирович',
      activityConfirmedAt: null,
      activityConfirmedByUserId: null,
      activityConfirmedByUserName: null,
      inactivityRemindersEnabled: true,
      eventHistory: '',
    });
    vi.mocked(apiService.getCaseRelatedParties).mockReset();
    vi.mocked(apiService.getCaseRelatedParties).mockResolvedValue([]);
    vi.mocked(apiService.getContacts).mockReset();
    vi.mocked(apiService.getContacts).mockResolvedValue([]);
    vi.mocked(apiService.getClients).mockReset();
    vi.mocked(apiService.getClients).mockResolvedValue([createCase().client!]);
    vi.mocked(apiService.getLegalEntities).mockReset();
    vi.mocked(apiService.getLegalEntities).mockResolvedValue([]);
    vi.mocked(apiService.getLegalEntitiesPaged).mockReset();
    vi.mocked(apiService.getLegalEntitiesPaged).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 });
    vi.mocked(apiService.getUserSetting).mockReset();
    vi.mocked(apiService.getUserSetting).mockRejectedValue(new Error('not found'));
    vi.mocked(apiService.upsertUserSetting).mockReset();
    vi.mocked(apiService.upsertUserSetting).mockResolvedValue({ key: 'cases_registry_table_settings_v1', value: '{}' });
  });

  it('wraps scope controls and saved views without expanding tablet and mobile pages', async () => {
    render(<CasesRegistry />);

    expect(await screen.findByText('Реестр дел')).toBeTruthy();

    const scopeBar = screen.getByRole('button', { name: 'Все' }).parentElement;
    expect(scopeBar?.className).toContain('w-full');
    expect(scopeBar?.className).toContain('flex-wrap');
    expect(scopeBar?.className).toContain('sm:w-fit');

    const savedViewBar = screen.getByRole('button', { name: 'Сохранить вид' }).parentElement;
    const filterHeader = savedViewBar?.parentElement;
    expect(filterHeader?.className).toContain('xl:flex-row');
    expect(filterHeader?.className).not.toContain('lg:flex-row');
  });

  it('shows status counts for the complete filtered selection, including other pages', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase()],
      total: 91,
      page: 1,
      pageSize: 25,
      statusCounts: { Open: 90, OnHold: 1 },
    });
    render(<CasesRegistry />);

    const summary = await screen.findByRole('region', { name: 'Дела по статусам' });
    expect(within(summary).getByText('В работе').nextElementSibling?.textContent).toBe('90');
    expect(within(summary).getByText('Приостановлено').nextElementSibling?.textContent).toBe('1');
    expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeStatusSummary: true, page: 1, pageSize: 25 }), expect.any(Object),
    );

    vi.mocked(apiService.getCasesV2).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25, statusCounts: {} });
    fireEvent.change(screen.getByDisplayValue('Все статусы'), { target: { value: 'Lost' } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Дела по статусам' })).toBeNull());
    expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'Lost', includeStatusSummary: true }), expect.any(Object),
    );
  });

  it('loads the registry and opens the related client case', async () => {
    const onOpenClient = vi.fn();

    render(<CasesRegistry onOpenClient={onOpenClient} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(screen.getAllByText('Земцов Виктор Александрович').length).toBeGreaterThan(0);
    expect(screen.getByText('Подготовка заявления')).toBeTruthy();
    expect(screen.getByText('Арбитражный суд Самарской области')).toBeTruthy();
    expect(screen.getAllByText('Кожеваткин Андрей Владимирович').length).toBeGreaterThan(0);
    expect(screen.getByText(/35\s*000\s*₽/u)).toBeTruthy();
    expect(screen.getAllByText(/15\s*000\s*₽/u).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '2026-001' }));

    expect(onOpenClient).toHaveBeenCalledWith(12, 1);
    expect(apiService.getCasesV2).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 1,
        pageSize: 25,
        sortBy: 'createdAt',
        sortDir: 'desc',
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('warns when registry financial totals include only visible payments', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ hasCompletePaymentVisibility: false })],
      total: 1,
      page: 1,
      pageSize: 25,
    });

    render(<CasesRegistry />);

    expect((await screen.findByRole('status')).textContent).toMatch(/суммы.*могут быть неполными/i);
  });

  it('shows the last activity, next control and exclusion reason in the registry', async () => {
    const futureControlAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const dueControlAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [
        createCase({
          id: 1,
          lastMeaningfulActivityAt: '2026-05-12T10:20:00Z',
          nextInactivityControlAt: futureControlAt,
        }),
        createCase({
          id: 2,
          caseNumber: '2026-002',
          title: 'Дело без автоконтроля',
          inactivityRemindersEnabled: false,
          inactivityControlExclusionReason: 'Ожидаем решение клиента',
          nextInactivityControlAt: null,
        }),
        createCase({
          id: 3,
          caseNumber: '2026-003',
          title: 'Дело с активной задачей',
          inactivityControlExclusionReason: 'Есть активная задача',
          nextInactivityControlAt: null,
        }),
        createCase({
          id: 4,
          caseNumber: '2026-004',
          title: 'Дело с наступившим контролем',
          nextInactivityControlAt: dueControlAt,
        }),
      ],
      total: 4,
      page: 1,
      pageSize: 25,
    });

    render(<CasesRegistry />);

    expect((await screen.findAllByText(/Последняя:/u)).length).toBe(4);
    expect(screen.getByText('Проверка запланирована').className).toContain('bg-cyan-50');
    expect(screen.getByText('Пора проверить').className).toContain('bg-amber-50');
    expect(screen.getByText('Контроль выключен')).toBeTruthy();
    expect(screen.getByText('Ожидаем решение клиента')).toBeTruthy();
    expect(screen.getByText('Есть активная задача').className).toContain('bg-emerald-50');
    expect(screen.getByText('Отдельная контрольная задача пока не требуется')).toBeTruthy();
  });

  it('does not say control is paused when access to its summary is restricted', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ inactivityControlExclusionReason: 'Сведения автоконтроля недоступны из-за ограничений доступа' })],
      total: 1, page: 1, pageSize: 25,
    });
    render(<CasesRegistry />);
    expect(await screen.findByText('Сведения недоступны')).toBeTruthy();
    expect(screen.queryByText('Контроль приостановлен')).toBeNull();
  });

  it('explains and disables activity filtering without complete access', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25, canFilterActivity: false });
    render(<CasesRegistry />);
    expect(await screen.findByText('Фильтр активности доступен при полном доступе к задачам и заявкам.')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /Фильтр активности дела/u }));
    expect((screen.getByRole('option', { name: 'Есть движение или контроль не нужен' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('option', { name: 'Без движения по сроку' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('clears an active activity filter after access is revoked and reloads the registry', async () => {
    vi.mocked(apiService.getCasesV2)
      .mockResolvedValueOnce({ items: [createCase()], total: 1, page: 1, pageSize: 25, canFilterActivity: true })
      .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }))
      .mockResolvedValue({ items: [createCase()], total: 1, page: 1, pageSize: 25, canFilterActivity: false });
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(screen.getByDisplayValue('Любая активность'), { target: { value: 'inactive' } });
    expect(await screen.findByText('Фильтр активности сброшен: текущие права не позволяют его применять.')).toBeTruthy();
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ activity: undefined }), expect.any(Object),
    ));
    expect(await screen.findByText('Фильтр активности доступен при полном доступе к задачам и заявкам.')).toBeTruthy();
  });

  it('marks unavailable and partial task counts instead of presenting them as complete', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [
        createCase({ id: 1, taskSummaryVisibility: 'none', overdueTaskCount: 0 }),
        createCase({ id: 2, caseNumber: '2026-002', taskSummaryVisibility: 'partial', overdueTaskCount: 0 }),
      ],
      total: 2, page: 1, pageSize: 25,
    });
    render(<CasesRegistry />);
    expect((await screen.findAllByText(/Недоступно|Сведения недоступны/u)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/доступные/u).length).toBeGreaterThan(0);
  });

  it('lets the server use the configured inactivity period instead of sending a fixed threshold', async () => {
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.change(screen.getByDisplayValue('Любая активность'), {
      target: { value: 'inactive' },
    });

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ activity: 'inactive' }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    const lastParams = vi.mocked(apiService.getCasesV2).mock.calls.at(-1)?.[0];
    expect(lastParams).not.toHaveProperty('inactiveDays');
  });

  it('keeps case owners closed when clients and legal entities are hidden', async () => {
    authState.isAdmin = false;
    permissionsState.clientsCanView = false;
    permissionsState.legalEntitiesCanView = false;
    const onOpenClient = vi.fn();
    const onOpenLegalEntity = vi.fn();

    render(<CasesRegistry onOpenClient={onOpenClient} onOpenLegalEntity={onOpenLegalEntity} />);

    expect(await screen.findByText('ЗЕМЦОВ - банкротство')).toBeTruthy();
    expect(screen.getAllByText('Земцов Виктор Александрович').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: '2026-001' }));

    expect(onOpenClient).not.toHaveBeenCalled();
    expect(onOpenLegalEntity).not.toHaveBeenCalled();

    const createButton = screen.getByRole('button', { name: 'Создать дело' }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);
    fireEvent.click(createButton);

    expect(screen.queryByText('Выбор владельца дела')).toBeNull();
    expect(apiService.getClients).not.toHaveBeenCalled();
    expect(apiService.getLegalEntities).not.toHaveBeenCalled();
  });

  it('passes filters to the cases api', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.change(screen.getByPlaceholderText('Поиск по делу, клиенту, суду'), {
      target: { value: 'земцов' },
    });
    fireEvent.change(screen.getByDisplayValue('Все статусы'), {
      target: { value: 'Open' },
    });
    fireEvent.click(screen.getByText('Все ответственные', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Кожеваткин Андрей Владимирович' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Диденко Анна Владимировна' }));

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: 'земцов',
          status: 'Open',
          responsibleUserIds: [7, 8],
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('combines rapid registry search input and does not reload auxiliary data', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCasesV2).mockClear();
    vi.mocked(apiService.getActResponsibles).mockClear();
    vi.mocked(apiService.getCaseAccessRequests).mockClear();

    const searchInput = screen.getByPlaceholderText('Поиск по делу, клиенту, суду');
    fireEvent.change(searchInput, { target: { value: 'зе' } });
    fireEvent.change(searchInput, { target: { value: 'земц' } });
    fireEvent.change(searchInput, { target: { value: 'земцов' } });

    expect(apiService.getCasesV2).not.toHaveBeenCalled();
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenCalledTimes(1));
    expect(apiService.getCasesV2).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'земцов', page: 1 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(apiService.getActResponsibles).not.toHaveBeenCalled();
    expect(apiService.getCaseAccessRequests).not.toHaveBeenCalled();
  });

  it('aborts the pending access requests call when the registry closes', async () => {
    let requestSignal: AbortSignal | undefined;
    vi.mocked(apiService.getCaseAccessRequests).mockImplementation((options) => {
      requestSignal = options?.signal;
      return new Promise(() => undefined);
    });

    const { unmount } = render(<CasesRegistry />);

    await waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    expect(requestSignal?.aborted).toBe(false);

    unmount();

    expect(requestSignal?.aborted).toBe(true);
  });

  it('retries timed-out access requests without reloading the registry or showing the old response', async () => {
    const current = {
      clientCaseId: 15, caseNumber: 'CASE-15', title: 'Текущий запрос',
      ownerName: 'Клиент', responsibleName: 'Ответственный', requestedByUserName: 'Сотрудник', reason: '',
      requestedAt: '2026-05-19T09:00:00Z', isHiddenFromExecutor: true,
    };
    let finish!: (items: typeof current[]) => void;
    const read = vi.mocked(apiService.getCaseAccessRequests);
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([current]);
    vi.useFakeTimers();
    try {
      await act(async () => { render(<CasesRegistry />); });
      const signal = read.mock.calls[0][0]?.signal;
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(signal?.aborted).toBe(true);
      expect(screen.getByText('Запросы доступа не успели загрузиться.')).toBeTruthy();
      const registryReads = vi.mocked(apiService.getCasesV2).mock.calls.length;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Обновить запросы доступа' }));
      });
      expect(screen.getByText(/Текущий запрос/u)).toBeTruthy();
      expect(apiService.getCaseAccessRequests).toHaveBeenCalledTimes(2);
      expect(apiService.getCasesV2).toHaveBeenCalledTimes(registryReads);
      await act(async () => { finish([{ ...current, title: 'Запоздавший запрос' }]); });
      expect(screen.queryByText(/Запоздавший запрос/u)).toBeNull();
      expect(apiService.resolveCaseAccessRequest).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears access requests and ignores a pending decision after the editor loses permission', async () => {
    authState.isAdmin = false;
    const read = vi.mocked(apiService.getCaseAccessRequests);
    read.mockResolvedValueOnce([{
      clientCaseId: 15, caseNumber: 'CASE-15', title: 'Тестовый запрос доступа',
      ownerName: 'Клиент', responsibleName: 'Ответственный', requestedByUserName: 'Сотрудник', reason: '',
      requestedAt: '2026-05-19T09:00:00Z', isHiddenFromExecutor: true,
    }]);
    const resolve = vi.mocked(apiService.resolveCaseAccessRequest);
    const response = {
      clientCaseId: 15, granted: true, resolvedAt: '2026-05-19T10:00:00Z',
      resolvedByUserName: 'Администратор', isHiddenFromExecutor: false,
    };
    let finish!: (result: typeof response) => void;
    resolve.mockReturnValueOnce(new Promise(done => { finish = done; }));
    const view = render(<CasesRegistry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Разрешить' }));
    expect(resolve).toHaveBeenCalledOnce();
    permissionsState.casesCanEdit = false;
    view.rerender(<CasesRegistry />);
    expect(screen.queryByText(/Тестовый запрос доступа/u)).toBeNull();
    await act(async () => { finish(response); });
    expect(screen.queryByText(/Доступ к делу .* открыт/u)).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  });

  it('aborts an obsolete active registry request', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCasesV2).mockClear();
    const signals: AbortSignal[] = [];
    const resolvePending: Array<(result: { items: ClientCase[]; total: number; page: number; pageSize: number }) => void> = [];
    vi.mocked(apiService.getCasesV2).mockImplementation((_params, options) => {
      if (options?.signal) signals.push(options.signal);
      return new Promise((resolve) => resolvePending.push(resolve));
    });

    const searchInput = screen.getByPlaceholderText('Поиск по делу, клиенту, суду');
    fireEvent.change(searchInput, { target: { value: 'иван' } });
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenCalledTimes(1));
    expect(signals[0]?.aborted).toBe(false);

    fireEvent.change(searchInput, { target: { value: 'иванов' } });

    await waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenCalledTimes(2));
    resolvePending.forEach((resolve) => resolve({ items: [], total: 0, page: 1, pageSize: 25 }));
  });

  it('passes registry scope to the cases api', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Архив' }));

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: 'archive', status: undefined, page: 1 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('passes the manual control scope to the cases api', async () => {
    render(<CasesRegistry />);

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'На контроле' }));

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: 'control', status: undefined, page: 1 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('marks a case for manual control from the row actions', async () => {
    render(<CasesRegistry />);

    const controlButtons = await screen.findAllByLabelText('Поставить дело на контроль');
    fireEvent.click(controlButtons[0]);

    await waitFor(() => {
      expect(apiService.updateCaseControl).toHaveBeenCalledWith(1, true);
    });
    expect(await screen.findByText('Дело поставлено на контроль.')).toBeTruthy();
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenCalledTimes(2));
  });

  it('reuses the list date, stage and assignee filters for CSV, Excel and PDF exports', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cases-registry');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => ({
      items: [createCase()], total: 26, page: params?.page ?? 1, pageSize: 25,
    }));

    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByRole('button', { name: 'Вперёд' })[0]);
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }), expect.any(Object),
    ));
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    expect(screen.getByText(/Выбрано дел: 1/u)).toBeTruthy();

    const filters = {
      ...registryTimestampFilters,
      ...registryTextFilters,
      ...registryHearingFilters,
      stage: 'Подготовка', dueFrom: '2026-05-19', dueTo: '2026-05-21',
      search: 'земцов', status: 'Open', sortBy: 'createdAt', sortDir: 'desc',
      responsibleUserIds: [7, 8],
    };
    enterRegistryTimestampFilters();
    expect(screen.queryByText(/Выбрано дел: 1/u)).toBeNull();
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...registryTimestampFilters, page: 1 }), expect.any(Object),
    ));
    expect(vi.mocked(apiService.getCasesV2).mock.calls.some(([params]) => !!params?.createdFrom && params.page !== 1)).toBe(false);
    fireEvent.click(screen.getByText('Все ответственные', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Кожеваткин Андрей Владимирович' }));
    expect(screen.queryByText(/Выбрано дел: 1/u)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Диденко Анна Владимировна' }));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ responsibleUserIds: [7, 8], page: 1 }), expect.any(Object),
    ));
    expect(vi.mocked(apiService.getCasesV2).mock.calls.some(([params]) => !!params?.responsibleUserIds && params.page !== 1)).toBe(false);
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: ` ${filters.stage} ` } });
    expect(screen.queryByText(/Выбрано дел: 1/u)).toBeNull();
    expect((screen.getByRole('button', { name: /^CSV$/u }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ stage: filters.stage, page: 1 }), expect.any(Object),
    ));
    expect(vi.mocked(apiService.getCasesV2).mock.calls.some(([params]) => !!params?.stage && params.page !== 1)).toBe(false);
    fireEvent.change(screen.getByLabelText('Срок с'), { target: { value: filters.dueFrom } });
    fireEvent.change(screen.getByLabelText('Срок по'), { target: { value: filters.dueTo } });
    fireEvent.change(screen.getByPlaceholderText('Поиск по делу, клиенту, суду'), {
      target: { value: filters.search },
    });
    fireEvent.change(screen.getByDisplayValue('Все статусы'), {
      target: { value: filters.status },
    });
    enterRegistryColumnFilters();
    expect((screen.getByRole('button', { name: /^CSV$/u }) as HTMLButtonElement).disabled).toBe(true);

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...filters, page: 1 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    }, { timeout: 5000 });

    fireEvent.click(screen.getByRole('button', { name: /^CSV$/u }));

    await waitFor(() => {
      expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(expect.objectContaining(filters), undefined, expect.any(AbortSignal));
    });
    expect(createObjectUrl).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^Excel$/u }));
    await waitFor(() => {
      expect(apiService.exportCasesRegistryExcel).toHaveBeenCalledWith(expect.objectContaining(filters), undefined, expect.any(AbortSignal));
    });

    fireEvent.click(screen.getByRole('button', { name: /^PDF$/u }));
    await waitFor(() => {
      expect(apiService.exportCasesRegistryPdf).toHaveBeenCalledWith(expect.objectContaining(filters), undefined, expect.any(AbortSignal));
    });
  });

  it('opens the filtered registry print form through the backend endpoint', async () => {
    onTestFinished(documentCopyTestSession().restore);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cases-print');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const { open, preview } = mockPrintWindow();
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
    });

    const storageKey = tableKey;
    const previousSettings = window.localStorage.getItem(storageKey);
    onTestFinished(() => {
      if (previousSettings === null) window.localStorage.removeItem(storageKey);
      else window.localStorage.setItem(storageKey, previousSettings);
    });
    window.localStorage.setItem(storageKey, JSON.stringify({
      visibleColumns: ['title', 'caseNumber', 'actions'],
      columnOrder: [
        'title', 'caseNumber', 'client', 'responsible', 'status', 'caseType', 'stage', 'createdAt', 'updatedAt',
        'startDate', 'dueDate', 'lastViewedAt', 'feeAmount', 'priority', 'court', 'courtCaseNumber', 'contractNumber',
        'nextHearingAt', 'incomeTotal', 'overdueTaskCount', 'progress', 'activity', 'incomePaid', 'incomeOutstanding', 'actions',
      ],
      pageSize: 25,
    }));
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    const filters = {
      ...registryTimestampFilters,
      ...registryTextFilters,
      ...registryHearingFilters,
      stage: 'Подготовка', dueFrom: '2026-05-19', dueTo: '2026-05-21', responsibleUserIds: [7, 8],
    };
    const reads = vi.mocked(apiService.getCasesV2).mock.calls.length;
    enterRegistryColumnFilters();
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: filters.stage } });
    enterRegistryTimestampFilters();
    fireEvent.change(screen.getByLabelText('Срок с'), { target: { value: filters.dueFrom } });
    fireEvent.change(screen.getByLabelText('Срок по'), { target: { value: filters.dueTo } });
    fireEvent.click(screen.getByText('Все ответственные', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Кожеваткин Андрей Владимирович' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Диденко Анна Владимировна' }));
    expect(apiService.getCasesV2).toHaveBeenCalledTimes(reads);
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining(filters), expect.any(Object),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Печать' }));

    await waitFor(() => {
      expect(apiService.getCasesRegistryPrintHtml).toHaveBeenCalledWith(expect.objectContaining({
        ...filters,
        sortBy: 'createdAt',
        sortDir: 'desc',
        printColumns: ['title', 'caseNumber'],
      }), expect.any(AbortSignal));
    });
    expect(createObjectUrl).toHaveBeenCalled();
    expect(open).toHaveBeenCalledExactlyOnceWith('', '_blank');
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(apiService.getCasesRegistryPrintHtml).mock.invocationCallOrder[0]);
    expect(preview.opener).toBeNull();
    expect(preview.location.replace).toHaveBeenCalledExactlyOnceWith('blob:cases-print');
    expect(preview.close).not.toHaveBeenCalled();
  });

  it('explains blocked print tabs before requesting the report', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    onTestFinished(() => open.mockRestore());
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Печать' }));

    expect(await screen.findByText('Разрешите открытие новой вкладки для печати и повторите попытку.')).toBeTruthy();
    expect(apiService.getCasesRegistryPrintHtml).not.toHaveBeenCalled();
  });

  it('closes the pending print tab if the request fails', async () => {
    const { preview } = mockPrintWindow();
    vi.mocked(apiService.getCasesRegistryPrintHtml).mockRejectedValueOnce(new Error('Не удалось подготовить реестр.'));
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Печать' }));

    expect(await screen.findByText('Не удалось подготовить реестр.')).toBeTruthy();
    expect(preview.close).toHaveBeenCalledTimes(1);
    expect(preview.location.replace).not.toHaveBeenCalled();
  });

  it.each(['timeout', 'closed tab'] as const)('allows another print attempt after %s', async (reason) => {
    const { open, preview } = mockPrintWindow();
    const nextTab = { ...preview, document: document.implementation.createHTMLDocument(), location: { replace: vi.fn() }, close: vi.fn() };
    open.mockReturnValueOnce(preview as unknown as Window).mockReturnValueOnce(nextTab as unknown as Window);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:recovered-print');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      vi.useRealTimers();
    });
    let finish!: (html: string) => void;
    const print = vi.mocked(apiService.getCasesRegistryPrintHtml);
    print.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.useFakeTimers();

    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Печать' });
    fireEvent.click(button);
    const [filters, signal] = print.mock.calls[0];
    expect(button.disabled).toBe(true);
    if (reason === 'closed tab') preview.closed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 60000 : 500); });
    expect(signal?.aborted).toBe(true);
    expect(button.disabled).toBe(false);
    expect(preview.close).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0);
    expect(screen.queryByText(/Реестр не успел подготовиться к печати/)).toBe(reason === 'timeout'
      ? screen.getByText(/Реестр не успел подготовиться к печати/)
      : null);

    await act(async () => { fireEvent.click(button); });
    expect(print).toHaveBeenCalledTimes(2);
    expect(print).toHaveBeenLastCalledWith(filters, expect.any(AbortSignal));
    expect(nextTab.location.replace).toHaveBeenCalledExactlyOnceWith('blob:recovered-print');
    await act(async () => { finish('<html>Запоздавший результат</html>'); });
    expect(preview.location.replace).not.toHaveBeenCalled();
    expect(nextTab.close).not.toHaveBeenCalled();
    expect(screen.queryByText(/Реестр не успел подготовиться к печати/)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:recovered-print');
  });

  it('adds the optional update column without changing saved columns and reuses its order for export', async () => {
    onTestFinished(documentCopyTestSession().restore);
    const key = tableKey;
    const oldSettings = window.localStorage.getItem(key);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cases-registry');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => {
      if (oldSettings === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, oldSettings);
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    window.localStorage.setItem(key, JSON.stringify({
      visibleColumns: ['title'], columnOrder: ['title', 'createdAt'], pageSize: 25,
    }));
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ auditUpdatedAt: '2026-05-21T10:35:00Z' })], total: 1, page: 1, pageSize: 25,
    });

    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.queryByRole('columnheader', { name: /Создано/ })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Обновлено/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));
    fireEvent.click(screen.getByLabelText('Показать колонку Обновлено'));
    expect(screen.getByRole('columnheader', { name: /Обновлено/ })).toBeTruthy();
    expect(screen.getByText(/21\.05\.2026/u)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Обновлено/u }));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'updatedAt', sortDir: 'asc' }), expect.any(Object),
    ));
    fireEvent.click(screen.getByRole('button', { name: /^Обновлено/u }));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: 'updatedAt', sortDir: 'desc' }), expect.any(Object),
    ));
    fireEvent.click(screen.getByRole('button', { name: /^CSV$/u }));
    await waitFor(() => expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: 'updatedAt', sortDir: 'desc',
    }), undefined, expect.any(AbortSignal)));
    expect(anchorClick).toHaveBeenCalledOnce();
  });

  it('selects and sorts the court case number separately from the registry number and court', async () => {
    onTestFinished(documentCopyTestSession().restore);
    const key = tableKey;
    const oldSettings = window.localStorage.getItem(key);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cases-registry');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => {
      if (oldSettings === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, oldSettings);
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    const visibleColumns = ['caseNumber', 'court', 'title'];
    window.localStorage.setItem(key, JSON.stringify({
      visibleColumns, columnOrder: [...visibleColumns, 'createdAt'], pageSize: 25,
    }));
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ caseNumber: 'CRM-002', courtCaseNumber: 'А55-010/2026' })],
      total: 1, page: 1, pageSize: 25,
    });

    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    expect(screen.getByText('CRM-002')).toBeTruthy();
    expect(screen.getByText('№ А55-010/2026')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: /^№ в суде/u })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /^Создано/u })).toBeNull();
    const savedVisibleColumns = JSON.parse(window.localStorage.getItem(key) ?? '{}').visibleColumns;
    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));
    fireEvent.click(screen.getByLabelText('Показать колонку № в суде'));
    expect(screen.getByRole('cell', { name: 'А55-010/2026' })).toBeTruthy();
    expect(screen.getByText('№ А55-010/2026')).toBeTruthy();
    const nextVisibleColumns: string[] = JSON.parse(window.localStorage.getItem(key) ?? '{}').visibleColumns;
    expect(nextVisibleColumns).toContain('courtCaseNumber');
    expect(nextVisibleColumns.filter((column) => column !== 'courtCaseNumber')).toEqual(savedVisibleColumns);

    for (const [label, sortBy, sortDir] of [
      ['№ дела', 'caseNumber', 'asc'],
      ['Суд', 'court', 'asc'],
      ['№ в суде', 'courtCaseNumber', 'asc'],
      ['№ в суде', 'courtCaseNumber', 'desc'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ sortBy, sortDir }), expect.any(Object),
      ));
    }
    fireEvent.click(screen.getByRole('button', { name: /^CSV$/u }));
    await waitFor(() => expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(expect.objectContaining({
      sortBy: 'courtCaseNumber', sortDir: 'desc',
    }), undefined, expect.any(AbortSignal)));
    expect(anchorClick).toHaveBeenCalledOnce();
  });

  it('preserves the full tooltip text of compact registry cells', async () => {
    const caseNumber = 'CRM-2026-123456789-123456789';
    const title = 'Длинное название дела о восстановлении срока подачи заявления';
    const description = 'Подготовить ходатайство и собрать подтверждения для нового заседания.';
    const clientName = 'Независимая организация правовой поддержки и консультаций';
    const context = createCase();
    const onOpenCase = vi.fn();
    expect(context.client).toBeTruthy();
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({
        caseNumber, title, description, client: { ...context.client!, name: clientName },
        responsibleUserName: 'Сотрудник с длинным полным именем',
        stage: 'Подготовка документов для нового судебного заседания',
        courtName: 'Арбитражный суд с длинным официальным названием',
        courtCaseNumber: 'А55-123456789-123456789/2026',
      })],
      total: 1, page: 1, pageSize: 25,
    });

    render(<CasesRegistry onOpenCase={onOpenCase} />);

    const number = await screen.findByRole('button', { name: caseNumber });
    expect(number.getAttribute('title')).toBe(caseNumber);
    fireEvent.click(number);
    expect(onOpenCase).toHaveBeenCalledWith(1);
    for (const fullText of [
      title, description, clientName, 'Сотрудник с длинным полным именем',
      'Подготовка документов для нового судебного заседания',
      'Арбитражный суд с длинным официальным названием', '№ А55-123456789-123456789/2026',
    ]) {
      expect(screen.getByTitle(fullText).textContent).toBe(fullText);
    }
  });

  it('replaces rows and clears the selection when the payment scope narrows', async () => {
    authState.isAdmin = false;
    const restricted = {
      items: [createCase({ title: 'Дело после обновления доступа' })],
      total: 1,
      page: 1,
      pageSize: 25,
    };
    let resolve!: (response: typeof restricted) => void;
    const pending = new Promise<typeof restricted>(done => { resolve = done; });
    const view = render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    expect(screen.getByText(/Выбрано дел: 1/u)).toBeTruthy();

    vi.mocked(apiService.getCasesV2).mockReturnValue(pending);
    permissionsState.paymentsViewScope = 'own';
    view.rerender(<CasesRegistry />);

    expect(screen.queryByText('ЗЕМЦОВ - банкротство')).toBeNull();
    expect(screen.queryByText(/Выбрано дел: 1/u)).toBeNull();
    await act(async () => resolve(restricted));
    expect(await screen.findByText('Дело после обновления доступа')).toBeTruthy();
  });

  it('drops delayed exports and print after a change to the payment scope', async () => {
    authState.isAdmin = false;
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old-scope');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { open, preview } = mockPrintWindow();
    const report = { blob: new Blob(['старые суммы']), fileName: 'old-scope' };
    let resolveReport!: (value: typeof report) => void;
    let resolvePrint!: (value: string) => void;
    const reportResult = new Promise<typeof report>(done => { resolveReport = done; });
    const printResult = new Promise<string>(done => { resolvePrint = done; });
    vi.mocked(apiService.exportCasesRegistryCsv).mockReturnValueOnce(reportResult);
    vi.mocked(apiService.exportCasesRegistryExcel).mockReturnValueOnce(reportResult);
    vi.mocked(apiService.exportCasesRegistryPdf).mockReturnValueOnce(reportResult);
    vi.mocked(apiService.getCasesRegistryPrintHtml).mockReturnValueOnce(printResult);

    try {
      const view = render(<CasesRegistry />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      for (const name of ['CSV', 'Excel', 'PDF', 'Печать']) {
        fireEvent.click(screen.getByRole('button', { name }));
      }
      expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledOnce();
      expect(apiService.exportCasesRegistryExcel).toHaveBeenCalledOnce();
      expect(apiService.exportCasesRegistryPdf).toHaveBeenCalledOnce();
      expect(apiService.getCasesRegistryPrintHtml).toHaveBeenCalledOnce();

      permissionsState.paymentsViewScope = 'own';
      view.rerender(<CasesRegistry />);
      await act(async () => {
        resolveReport(report);
        resolvePrint('<html>старые суммы</html>');
      });

      expect(createObjectUrl).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(1);
      expect(preview.close).toHaveBeenCalledTimes(1);
      expect(preview.location.replace).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole('button', { name: 'CSV' })).toHaveProperty('disabled', false));
      fireEvent.click(screen.getByRole('button', { name: 'CSV' }));
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
    } finally {
      createObjectUrl.mockRestore();
      click.mockRestore();
    }
  });

  it('hides registry export actions when the role cannot export cases', async () => {
    authState.isAdmin = false;
    permissionsState.casesCanExport = false;

    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    expect(screen.queryByRole('button', { name: /^CSV$/u })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Excel$/u })).toBeNull();
    expect(screen.queryByRole('button', { name: /^PDF$/u })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Печать' })).toBeNull();
  });

  it('shows and searches visible contract numbers in the registry', async () => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ registryContractNumbers: ['DOC-010', 'DOC-011'] })], total: 1, page: 1, pageSize: 25,
    });
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));
    fireEvent.click(screen.getByLabelText('Показать колонку Договоры'));
    expect(screen.getByTitle('DOC-010, DOC-011')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Договоры' }));
    fireEvent.click(screen.getByText('Номер, название, клиент и суд', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('По номеру договора'), { target: { value: 'DOC-010' } });
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(expect.objectContaining({
      contractNumber: 'DOC-010', includeContractNumbers: true, sortBy: 'contractNumber', sortDir: 'asc',
    }), expect.any(Object)));
  });

  it('combines rapid payment range edits and applies the final amounts to the list and reports', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:payment-cases');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase()], total: 26, page: 1, pageSize: 25,
    });
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    vi.mocked(apiService.getCasesV2).mockClear();
    const csvButton = screen.getByRole('button', { name: /^CSV$/u });
    const selectAll = screen.getByRole('button', { name: 'Выбрать все дела (26)' });
    fireEvent.click(screen.getByText('Счета, оплата и долг', { selector: 'summary' }));
    fireEvent.change(screen.getByLabelText('Счета от'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Счета от'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Счета от'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Счета до'), { target: { value: '210.5' } });
    fireEvent.change(screen.getByLabelText('Оплачено от'), { target: { value: '55.25' } });
    fireEvent.change(screen.getByLabelText('Оплачено до'), { target: { value: '140' } });
    fireEvent.change(screen.getByLabelText('Долг от'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Долг до'), { target: { value: '80' } });
    fireEvent.click(screen.getByRole('button', { name: 'Долг' }));
    const expected = {
      minIncomeTotal: 120, maxIncomeTotal: 210.5, minPaid: 55.25, maxPaid: 140, minDebt: 0, maxDebt: 80,
      sortBy: 'incomeOutstanding', sortDir: 'asc',
    };

    expect(apiService.getCasesV2).not.toHaveBeenCalled();
    expect(csvButton).toHaveProperty('disabled', true);
    expect(selectAll).toHaveProperty('disabled', true);
    fireEvent.click(csvButton);
    expect(apiService.exportCasesRegistryCsv).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ...expected, page: 1 }), expect.any(Object),
      );
      expect(csvButton).toHaveProperty('disabled', false);
      expect(selectAll).toHaveProperty('disabled', false);
    });
    fireEvent.click(csvButton);
    await waitFor(() => expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(expect.objectContaining(expected), undefined, expect.any(AbortSignal)));
  });

  it('hides case finance data and actions when the role cannot view payments', async () => {
    authState.isAdmin = false;
    permissionsState.paymentsCanView = false;
    const onOpenCaseFinance = vi.fn();

    render(<CasesRegistry onOpenCaseFinance={onOpenCaseFinance} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    expect(screen.queryByText('Гонорар')).toBeNull();
    expect(screen.queryByText('Счета')).toBeNull();
    expect(screen.queryByText('Оплачено')).toBeNull();
    expect(screen.queryByText('Долг')).toBeNull();
    expect(screen.queryByPlaceholderText('Гонорар от')).toBeNull();
    expect(screen.queryByPlaceholderText('Гонорар до')).toBeNull();
    expect(screen.queryByText('Счета, оплата и долг', { selector: 'summary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Долг' })).toBeNull();
    expect(screen.queryByLabelText('Открыть финансы дела')).toBeNull();
    expect(screen.queryByText(/150\s*000\s*₽/u)).toBeNull();
    expect(screen.queryByText(/35\s*000\s*₽/u)).toBeNull();
    expect(screen.queryByText(/15\s*000\s*₽/u)).toBeNull();

    expect(apiService.getCasesV2).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'createdAt', minFee: undefined, maxFee: undefined }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(onOpenCaseFinance).not.toHaveBeenCalled();
  });

  it('opens the standalone case card when the registry callback is provided', async () => {
    const onOpenCase = vi.fn();

    render(<CasesRegistry onOpenCase={onOpenCase} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getByRole('button', { name: '2026-001' }));

    expect(onOpenCase).toHaveBeenCalledWith(1);
  });

  it('runs a bulk status and responsible update for selected cases', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    fireEvent.change(screen.getByDisplayValue('Не менять статус'), {
      target: { value: 'OnHold' },
    });
    fireEvent.change(screen.getByDisplayValue('Не менять ответственного'), {
      target: { value: '8' },
    });
    expect(screen.getByText(/Проверьте исполнителей задач, доверенности и согласования отдельно/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Массово сменить стадию'), {
      target: { value: 'Судебное производство' },
    });
    fireEvent.change(screen.getByLabelText('Массово сменить приоритет'), {
      target: { value: 'urgent' },
    });
    fireEvent.change(screen.getByLabelText('Массово изменить контроль'), {
      target: { value: 'on' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }));

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith({
        ids: [1],
        status: 'OnHold',
        responsibleUserId: 8,
        stage: 'Судебное производство',
        priority: 'urgent',
        isUnderControl: true,
      }, expect.any(AbortSignal));
    });
    expect(await screen.findByText('Массовое изменение применено: обновлено дел 1.')).toBeTruthy();
  });

  it.each(['on', 'off'] as const)('changes inactivity reminders across the selected cases (%s)', async (choice) => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({
      items: [createCase({ inactivityRemindersEnabled: true }), createCase({
        id: 2, caseNumber: '2026-002', title: 'Второе дело', inactivityRemindersEnabled: false,
      })],
      total: 2, page: 1, pageSize: 25,
    });
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ updated: 2, requested: 2 });
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-002')[0]);
    fireEvent.change(screen.getByLabelText('Массово изменить напоминания о бездействии'), { target: { value: choice } });
    const apply = screen.getByRole<HTMLButtonElement>('button', { name: 'Применить' });
    if (choice === 'off') {
      expect(apply.disabled).toBe(true);
      expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('Причина отключения напоминаний'), {
        target: { value: '  Ожидаем судебное решение  ' },
      });
    } else {
      expect(screen.queryByLabelText('Причина отключения напоминаний')).toBeNull();
    }

    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() => expect(apiService.bulkUpdateCases).toHaveBeenCalledWith(expect.objectContaining({
      ids: [1, 2],
      inactivityRemindersEnabled: choice === 'on',
      inactivityRemindersDisabledReason: choice === 'off' ? 'Ожидаем судебное решение' : undefined,
    }), expect.any(AbortSignal)));
    expect(await screen.findByText('Массовое изменение применено: обновлено дел 2.')).toBeTruthy();
    expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce();
  });

  it('requires a reason when disabling reminders for a selection that extends beyond the current page', async () => {
    const selectedIds = Array.from({ length: 26 }, (_, index) => index + 1);
    const caseOnPage = createCase({ inactivityRemindersEnabled: false });
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => ({
      items: params?.includeSelectionIds ? [] : [caseOnPage],
      total: selectedIds.length,
      page: 1,
      pageSize: params?.pageSize ?? 25,
      selectionIds: params?.includeSelectionIds ? selectedIds : undefined,
    }));
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ updated: 26, requested: 26 });
    render(<CasesRegistry />);

    fireEvent.click(await screen.findByRole('button', { name: 'Выбрать все дела (26)' }));
    await screen.findByText('Выбрано дел: 26');
    fireEvent.change(screen.getByLabelText('Массово изменить напоминания о бездействии'), { target: { value: 'off' } });

    const apply = screen.getByRole<HTMLButtonElement>('button', { name: 'Применить' });
    expect(apply.disabled).toBe(true);
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Причина отключения напоминаний'), { target: { value: 'Ожидаем документы' } });
    fireEvent.click(apply);
    await waitFor(() => expect(apiService.bulkUpdateCases).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ids: selectedIds,
      inactivityRemindersEnabled: false,
      inactivityRemindersDisabledReason: 'Ожидаем документы',
    }), expect.any(AbortSignal)));
  });

  it.each(['apply', 'archive'])('case bulk boundary: %s reports the visible subset instead of the selected count', async action => {
    vi.mocked(apiService.getCasesV2).mockResolvedValue({ items: [createCase(), createCase({ id: 2, caseNumber: '2026-002', title: 'Второе дело' })], total: 2, page: 1, pageSize: 25 });
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ updated: 1, requested: 2 });
    render(<CasesRegistry />); await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]); fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-002')[0]);
    if (action === 'apply') { fireEvent.change(screen.getByDisplayValue('Не менять статус'), { target: { value: 'OnHold' } }); fireEvent.click(screen.getByRole('button', { name: 'Применить' })); }
    else fireEvent.click(screen.getByText('В архив', { selector: 'button' }));
    expect(await screen.findByText(action === 'apply' ? 'Массовое изменение применено: обработано дел 1 из 2. Остальные дела недоступны или удалены.' : 'В архив отправлено дел: 1 из 2. Остальные дела недоступны или удалены.')).toBeTruthy();
    expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce();
  });

  it('case bulk boundary: an old login response cannot clear the new selection or reload its view', async () => {
    const session = documentCopyTestSession();
    const read = vi.mocked(apiService.getCasesV2);
    let resolve!: (value: { updated: number; requested: number }) => void;
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise(done => { resolve = done; }));
    try {
      const view = render(<CasesRegistry />);
      await screen.findByText('ЗЕМЦОВ - банкротство');
      const selection = () => screen.getAllByLabelText<HTMLInputElement>('Выбрать дело 2026-001')[0];
      fireEvent.click(selection());
      fireEvent.change(screen.getByDisplayValue('Не менять статус'), { target: { value: 'OnHold' } });
      fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
      await waitFor(() => expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce());

      // Finish the identity change and select the same row in the new session
      // before letting the previous user's request complete.
      read.mockResolvedValue({ items: [createCase({ title: 'Дело в новом сеансе' })], total: 1, page: 1, pageSize: 25 });
      session.replace('actor');
      view.rerender(<CasesRegistry />);
      await screen.findByText('Дело в новом сеансе');
      expect(selection().checked).toBe(false);
      fireEvent.click(selection());
      expect(selection().checked).toBe(true);
      const reads = read.mock.calls.length;

      await act(async () => resolve({ updated: 1, requested: 1 }));
      expect(screen.queryByText('Массовое изменение применено: обновлено дел 1.')).toBeNull();
      expect(selection().checked).toBe(true);
      expect(read).toHaveBeenCalledTimes(reads);
      expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce();
    } finally { session.restore(); }
  });

  it('case bulk boundary: an unconfirmed result retains selection and offers no automatic replay', async () => {
    vi.mocked(apiService.bulkUpdateCases).mockResolvedValue({ updated: 2, requested: 1 });
    render(<CasesRegistry />); await screen.findByText('ЗЕМЦОВ - банкротство'); fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]); fireEvent.change(screen.getByDisplayValue('Не менять статус'), { target: { value: 'OnHold' } }); fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
    expect(await screen.findByText('Не удалось подтвердить результат массового изменения. Обновите список дел перед повторной попыткой.')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Применить' }).disabled).toBe(true);
    expect((screen.getAllByLabelText('Выбрать дело 2026-001')[0] as HTMLInputElement).checked).toBe(true); expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce();
  });

  it('keeps the bulk draft through a lost response and unlocks writes after a successful refresh', async () => {
    const update = vi.mocked(apiService.bulkUpdateCases);
    const read = vi.mocked(apiService.getCasesV2);
    let finishLate!: (result: { updated: number; requested: number }) => void;
    update.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    const draft = screen.getByLabelText<HTMLInputElement>('Массово сменить стадию');
    fireEvent.change(draft, { target: { value: 'Подготовка отчёта' } });
    const apply = screen.getByRole<HTMLButtonElement>('button', { name: 'Применить' });
    const refresh = screen.getByRole('button', { name: /^Обновить$/u });
    read.mockClear();
    read.mockRejectedValueOnce(new Error('Реестр недоступен')).mockResolvedValueOnce({
      items: [createCase({ title: 'Дело после обновления', stage: 'Подготовка отчёта' })], total: 1, page: 1, pageSize: 25,
    });

    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    fireEvent.click(apply);
    fireEvent.change(draft, { target: { value: 'Следующее изменение' } });
    expect(apply.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(update.mock.calls[0][1]?.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('Обновите список дел перед повторной попыткой');
    expect(apply.disabled).toBe(true);
    expect(draft.value).toBe('Следующее изменение');
    expect(read).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(refresh); });
    expect(screen.getByText('Реестр недоступен')).toBeTruthy();
    expect(apply.disabled).toBe(true);
    await act(async () => { fireEvent.click(refresh); });
    expect(screen.getByText('Дело после обновления')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(apply.disabled).toBe(false);
    expect(draft.value).toBe('Следующее изменение');
    await act(async () => { finishLate({ updated: 1, requested: 1 }); });
    expect(screen.queryByText('Массовое изменение применено: обновлено дел 1.')).toBeNull();
    expect((screen.getAllByLabelText('Выбрать дело 2026-001')[0] as HTMLInputElement).checked).toBe(true);
    expect(update).toHaveBeenCalledOnce();
  });

  it.each((['selection', 'role', 'permission', 'draft', 'login', 'unmount'] as const).flatMap(change => ['success', 'error'].map(outcome => ({ change, outcome }))))('case bulk ownership: late $outcome cannot follow $change', async ({ change, outcome }) => {
    const session = documentCopyTestSession(); let resolve!: (value: { updated: number; requested: number }) => void; let reject!: (error: Error) => void;
    vi.mocked(apiService.bulkUpdateCases).mockReturnValue(new Promise((done, fail) => { resolve = done; reject = fail; }));
    try {
      const view = render(<CasesRegistry />); await screen.findByText('ЗЕМЦОВ - банкротство');
      fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]); fireEvent.change(screen.getByDisplayValue('Не менять статус'), { target: { value: 'OnHold' } }); fireEvent.click(screen.getByRole('button', { name: 'Применить' }));
      await waitFor(() => expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce());
      if (change === 'selection') fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
      else if (change === 'role') { authState.user.role.id = 2; view.rerender(<CasesRegistry />); }
      else if (change === 'permission') { authState.isAdmin = false; permissionsState.casesCanEdit = false; view.rerender(<CasesRegistry />); }
      else if (change === 'draft') fireEvent.change(screen.getByLabelText('Массово сменить стадию'), { target: { value: 'Новый черновик' } });
      else if (change === 'login') session.replace('actor');
      else view.unmount();
      await act(async () => { if (outcome === 'success') resolve({ updated: 1, requested: 1 }); else reject(new Error('Ошибка прежнего действия')); });
      expect(screen.queryByText('Массовое изменение применено: обновлено дел 1.')).toBeNull(); expect(screen.queryByText('Ошибка прежнего действия')).toBeNull(); expect(apiService.bulkUpdateCases).toHaveBeenCalledOnce();
      if (change === 'draft') expect((screen.getByLabelText('Массово сменить стадию') as HTMLInputElement).value).toBe('Новый черновик');
    } finally { authState.user.role.id = 1; authState.isAdmin = true; permissionsState.casesCanEdit = true; session.restore(); }
  });

  it('archives selected cases through the bulk actions panel', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'В архив' })[0]);

    await waitFor(() => {
      expect(apiService.bulkUpdateCases).toHaveBeenCalledWith({
        ids: [1],
        status: 'Closed',
      }, expect.any(AbortSignal));
    });
  });

  it('shows pending hidden case access requests and grants access', async () => {
    const onOpenCase = vi.fn();
    vi.mocked(apiService.getCaseAccessRequests).mockResolvedValueOnce([
      {
        clientCaseId: 15,
        caseNumber: 'CASE-15',
        title: 'Скрытое дело',
        ownerName: 'Земцов Виктор Александрович',
        responsibleUserId: 7,
        responsibleName: 'Кожеваткин Андрей Владимирович',
        requestedAt: '2026-05-19T09:00:00Z',
        requestedByUserId: 8,
        requestedByUserName: 'Диденко Анна Владимировна',
        reason: 'Нужно проверить срок.',
        isHiddenFromExecutor: true,
      },
    ]);

    render(<CasesRegistry onOpenCase={onOpenCase} />);

    await screen.findByText('Запросы доступа к скрытым делам');
    expect(screen.getByText('Нужно проверить срок.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /№ CASE-15/u }));
    expect(onOpenCase).toHaveBeenCalledWith(15);

    fireEvent.click(screen.getByRole('button', { name: 'Разрешить' }));

    await waitFor(() => {
      expect(apiService.resolveCaseAccessRequest).toHaveBeenCalledWith(15, { grant: true });
    });
    expect(await screen.findByText('Доступ к делу «Скрытое дело» открыт.')).toBeTruthy();
  });

  it('can deny a hidden case access request', async () => {
    vi.mocked(apiService.getCaseAccessRequests).mockResolvedValueOnce([
      {
        clientCaseId: 16,
        caseNumber: 'CASE-16',
        title: 'Дело на проверке',
        ownerName: 'Земцов Виктор Александрович',
        responsibleUserId: 7,
        responsibleName: 'Кожеваткин Андрей Владимирович',
        requestedAt: '2026-05-19T09:00:00Z',
        requestedByUserId: 8,
        requestedByUserName: 'Диденко Анна Владимировна',
        reason: '',
        isHiddenFromExecutor: true,
      },
    ]);

    render(<CasesRegistry />);

    await screen.findByText(/Дело на проверке/u);
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));

    await waitFor(() => {
      expect(apiService.resolveCaseAccessRequest).toHaveBeenCalledWith(16, { grant: false });
    });
  });

  it('exports the fixed selection across pages and clears it when filters change', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cases-selected');
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    const file = new Blob(['№ дела\n2026-001\n2026-003'], { type: 'text/csv' });
    vi.mocked(apiService.exportCasesRegistryCsv).mockResolvedValue({ blob: file, fileName: 'cases-selected.csv' });
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => {
      const page = params?.page ?? 1;
      const items = page === 1 ? [createCase(), createCase({
        id: 2, caseNumber: '2026-002', title: 'Дело без отметки',
      })] : [createCase({ id: 3, caseNumber: '2026-003', title: 'Дело со второй страницы' })];
      return { items, total: 26, page, pageSize: 25 };
    });

    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Вперёд' })[0]);

    await screen.findByText('Дело со второй страницы');
    expect(screen.getByText('Выбрано дел: 1')).toBeTruthy();
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-003')[0]);
    expect(screen.getByText('Выбрано дел: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /CSV выбранных/u }));

    await waitFor(() => expect(anchorClick).toHaveBeenCalledOnce());
    expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'createdAt', sortDir: 'desc' }), [1, 3], expect.any(AbortSignal),
    );
    expect(createObjectUrl).toHaveBeenCalledWith(file);
    fireEvent.click(screen.getByRole('button', { name: /Excel выбранных/u }));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(2));
    expect(apiService.exportCasesRegistryExcel).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'createdAt', sortDir: 'desc' }), [1, 3], expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByRole('button', { name: /PDF выбранных/u }));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(3));
    expect(apiService.exportCasesRegistryPdf).toHaveBeenCalledWith(
      expect.objectContaining({ sortBy: 'createdAt', sortDir: 'desc' }), [1, 3], expect.any(AbortSignal),
    );

    fireEvent.change(screen.getByDisplayValue('Все статусы'), { target: { value: 'Closed' } });
    expect(screen.queryByText('Выбрано дел: 2')).toBeNull();
  });

  it('retries a stalled registry refresh with the same search and ignores its late rows', async () => {
    const request = vi.mocked(apiService.getCasesV2);
    const firstResult = { items: [createCase()], total: 1, page: 1, pageSize: 25 };
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(screen.getByPlaceholderText('Поиск по делу, клиенту, суду'), { target: { value: 'Земцов' } });
    await waitFor(() => expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'Земцов' }), expect.anything()));
    await screen.findByText('ЗЕМЦОВ - банкротство');
    request.mockClear();
    let finishLate!: (result: Awaited<ReturnType<typeof apiService.getCasesV2>>) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }))
      .mockResolvedValueOnce({ ...firstResult, items: [createCase({ title: 'Дело после повтора' })] });

    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const refresh = screen.getByRole('button', { name: /^Обновить$/u });
    fireEvent.click(refresh);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText('Не удалось дождаться загрузки реестра дел. Нажмите «Обновить».')).toBeTruthy();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);

    await act(async () => { fireEvent.click(refresh); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toEqual(request.mock.calls[0][0]);
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await act(async () => { finishLate({ ...firstResult, items: [createCase({ title: 'Запоздавшее дело' })] }); });
    expect(screen.getByText('Дело после повтора')).toBeTruthy();
    expect(screen.queryByText('Запоздавшее дело')).toBeNull();
  });

  it('retries a stalled all-matching selection while keeping the selected row', async () => {
    const request = vi.mocked(apiService.getCasesV2);
    const ids = Array.from({ length: 26 }, (_, index) => index + 1);
    const result = { items: [createCase()], total: ids.length, page: 1, pageSize: 25 };
    request.mockResolvedValue(result);
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    request.mockClear();
    let finishLate!: (selection: Awaited<ReturnType<typeof apiService.getCasesV2>>) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }))
      .mockResolvedValueOnce({ ...result, selectionIds: ids });

    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const selectAll = screen.getByRole('button', { name: 'Выбрать все дела (26)' });
    fireEvent.click(selectAll);
    expect(selectAll).toHaveProperty('disabled', true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText('Не удалось дождаться выбора всех дел. Повторите попытку.')).toBeTruthy();
    expect(screen.getByText('Выбрано дел: 1')).toBeTruthy();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(selectAll).toHaveProperty('disabled', false);

    await act(async () => { fireEvent.click(selectAll); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toEqual(request.mock.calls[0][0]);
    await act(async () => { finishLate({ ...result, total: 2, selectionIds: [1, 90] }); });
    expect(screen.getByText('Выбрано дел: 26')).toBeTruthy();
    expect(screen.queryByText('Выбрано дел: 2')).toBeNull();
  });

  it('selects every matching case across pages without requesting the other case rows', async () => {
    const selectedIds = Array.from({ length: 26 }, (_, index) => index + 1);
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => ({
      items: params?.includeSelectionIds ? [] : [createCase()],
      total: selectedIds.length,
      page: 1,
      pageSize: params?.pageSize ?? 25,
      selectionIds: params?.includeSelectionIds ? selectedIds : undefined,
    }));
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все дела (26)' }));
    expect(await screen.findByText('Выбрано дел: 26')).toBeTruthy();
    expect(apiService.getCasesV2).toHaveBeenLastCalledWith(expect.objectContaining({
      page: 1, pageSize: 1, includeSelectionIds: true,
    }), { signal: expect.any(AbortSignal) });
    expect(screen.queryByRole('button', { name: 'Выбрать все дела (26)' })).toBeNull();
  });

  it('exports selected and all matching cases with export permission alone', async () => {
    authState.isAdmin = false;
    permissionsState.casesCanEdit = false;
    const selectedIds = Array.from({ length: 26 }, (_, index) => index + 1);
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export-only');
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => {
      createObjectUrl.mockRestore();
      anchorClick.mockRestore();
    });
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => ({
      items: params?.includeSelectionIds ? [] : [createCase()],
      total: selectedIds.length,
      page: 1,
      pageSize: params?.pageSize ?? 25,
      selectionIds: params?.includeSelectionIds ? selectedIds : undefined,
    }));

    const { rerender } = render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    expect(screen.getByText('Выбрано дел: 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Применить' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'В архив' })).toBeNull();
    expect(screen.queryByLabelText('Массово сменить ответственного')).toBeNull();

    fireEvent.contextMenu(screen.getAllByRole('button', { name: '2026-001' })[0]);
    expect(screen.getByRole('menu', { name: 'Действия по делу 2026-001' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'В архив' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Выбрать все дела (26)' }));
    expect(await screen.findByText('Выбрано дел: 26')).toBeTruthy();
    expect(apiService.getCasesV2).toHaveBeenLastCalledWith(expect.objectContaining({ includeSelectionIds: true }), { signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByRole('button', { name: /CSV выбранных/u }));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledOnce());
    expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledWith(expect.anything(), selectedIds, expect.any(AbortSignal));
    expect(apiService.bulkUpdateCases).not.toHaveBeenCalled();

    permissionsState.casesCanExport = false;
    rerender(<CasesRegistry />);
    expect(screen.queryAllByLabelText('Выбрать дело 2026-001')).toHaveLength(0);
    expect(screen.queryByText('Выбрано дел: 26')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Выбрать все дела (26)' })).toBeNull();
  });

  it('discards a selected CSV response from an earlier login', async () => {
    const session = documentCopyTestSession();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old-selected-cases');
    onTestFinished(() => {
      session.restore();
      createObjectUrl.mockRestore();
    });
    let resolve!: (file: { blob: Blob; fileName: string }) => void;
    vi.mocked(apiService.exportCasesRegistryCsv).mockReturnValue(new Promise(done => { resolve = done; }));
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    fireEvent.click(screen.getByRole('button', { name: /CSV выбранных/u }));
    await waitFor(() => expect(apiService.exportCasesRegistryCsv).toHaveBeenCalledOnce());
    session.replace('actor');
    await act(async () => resolve({ blob: new Blob(['2026-001']), fileName: 'old-selection.csv' }));

    expect(createObjectUrl).not.toHaveBeenCalled();
  });

  it.each(['all', 'selected'] as const)('lets the user retry a stalled %s CSV export without downloading its late result', async (scope) => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:registry-retry');
    const clickLink = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => {
      vi.useRealTimers();
      createObjectUrl.mockRestore();
      clickLink.mockRestore();
    });
    const request = vi.mocked(apiService.exportCasesRegistryCsv);
    const fresh = new Blob(['fresh CSV']);
    let finishLate!: (file: { blob: Blob; fileName: string }) => void;
    request.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }))
      .mockResolvedValueOnce({ blob: fresh, fileName: 'fresh.csv' });

    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    if (scope === 'selected') fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    const button = screen.getByRole('button', { name: scope === 'selected' ? /CSV выбранных/u : /^CSV$/u });

    vi.useFakeTimers();
    fireEvent.click(button);
    expect(button).toHaveProperty('disabled', true);
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(screen.getByText(/Не удалось дождаться выгрузки в CSV/u)).toBeTruthy();
    const first = request.mock.calls[0];
    expect(first[2]).toHaveProperty('aborted', true);
    expect(button).toHaveProperty('disabled', false);

    await act(async () => { fireEvent.click(button); });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1].slice(0, 2)).toEqual(first.slice(0, 2));
    expect(request.mock.calls[1][2]).toHaveProperty('aborted', false);
    await act(async () => { finishLate({ blob: new Blob(['old CSV']), fileName: 'old.csv' }); });
    expect(createObjectUrl).toHaveBeenCalledExactlyOnceWith(fresh);
    expect(clickLink).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['CSV', 'exportCasesRegistryCsv'],
    ['Excel', 'exportCasesRegistryExcel'],
    ['PDF', 'exportCasesRegistryPdf'],
  ] as const)('discards a full %s response from an earlier login and accepts a new request', async (label, method) => {
    const session = documentCopyTestSession();
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report-session');
    const clickLink = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => {
      session.restore();
      createObjectUrl.mockRestore();
      clickLink.mockRestore();
    });
    let resolveOld!: (file: { blob: Blob; fileName: string }) => void;
    const request = vi.mocked(apiService[method]);
    const currentFile = new Blob(['current cases']);
    request
      .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValueOnce({ blob: currentFile, fileName: 'current-cases' });
    const { rerender } = render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    const button = screen.getByRole('button', { name: label });
    fireEvent.click(button);
    expect(request).toHaveBeenCalledOnce();
    expect(button).toHaveProperty('disabled', true);
    session.replace('login');
    await act(async () => resolveOld({ blob: new Blob(['old cases']), fileName: 'old-cases' }));
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(clickLink).not.toHaveBeenCalled();

    rerender(<CasesRegistry />);
    await waitFor(() => expect(screen.getByRole('button', { name: label })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(clickLink).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledTimes(2);
    expect(createObjectUrl).toHaveBeenCalledExactlyOnceWith(currentFile);
  });

  it('discards a pending print form when the role loses export permission', async () => {
    authState.isAdmin = false;
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old-print-form');
    const { open, preview } = mockPrintWindow();
    onTestFinished(() => {
      createObjectUrl.mockRestore();
    });
    let resolve!: (html: string) => void;
    vi.mocked(apiService.getCasesRegistryPrintHtml).mockImplementationOnce(
      () => new Promise(done => { resolve = done; }),
    );
    const { rerender } = render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: 'Печать' }));
    expect(apiService.getCasesRegistryPrintHtml).toHaveBeenCalledOnce();
    const signal = vi.mocked(apiService.getCasesRegistryPrintHtml).mock.calls[0][1];
    permissionsState.casesCanExport = false;
    rerender(<CasesRegistry />);
    await act(async () => resolve('<html><body>old cases</body></html>'));

    expect(screen.queryByRole('button', { name: 'Печать' })).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(createObjectUrl).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect(preview.close).toHaveBeenCalledTimes(1);
    expect(preview.location.replace).not.toHaveBeenCalled();
  });

  it('allows the user to hide columns and persists the registry preset', async () => {
    onTestFinished(documentCopyTestSession().restore);
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    await waitFor(() => {
      expect(apiService.getUserSetting).toHaveBeenCalledWith('cases_registry_table_settings_v1');
    });
    vi.mocked(apiService.upsertUserSetting).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Колонки' }));
    fireEvent.click(screen.getByLabelText('Показать колонку Суд'));

    expect(screen.queryByRole('columnheader', { name: /Суд/u })).toBeNull();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });

    expect(apiService.upsertUserSetting).toHaveBeenCalledWith(
      'cases_registry_table_settings_v1',
      expect.stringContaining('"visibleColumns"'),
    );
  });

  describe('CASE-05 personal registry views', () => {
    let session: ReturnType<typeof documentCopyTestSession>;
    beforeEach(() => {
      session = documentCopyTestSession();
      return session.restore;
    });

    const rowTitle = 'ЗЕМЦОВ - банкротство';
    const search = () => screen.getByPlaceholderText('Поиск по делу, клиенту, суду');
    const select = () => screen.getByLabelText('Сохраненные представления');
    const choose = (id: string) => fireEvent.change(select(), { target: { value: id } });
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить вид' }));
    const remove = () => screen.getByRole('button', { name: 'Удалить сохраненное представление' });
    const saved = (name: string, id = 'first') => ({ id, name, filters: { search: name, page: 1 } });
    const selectRow = () => fireEvent.click(screen.getAllByLabelText('Выбрать дело 2026-001')[0]);
    const deferName = () => {
      let finish!: (name: string) => void;
      dialogMock.prompt.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
      return finish;
    };

    it('isolates saved views, filters and the bulk draft across employees, even on remount', async () => {
      const legacy = JSON.stringify([saved('Общий старый вид')]);
      localStorage.setItem('pp.cases_registry_views.v1', legacy);
      localStorage.setItem(otherViewsKey, JSON.stringify([saved('Личный вид коллеги')]));
      const view = render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      expect(select().textContent).not.toMatch(/Общий старый вид|Личный вид коллеги/);
      fireEvent.change(search(), { target: { value: 'Частный запрос' } });
      dialogMock.prompt.mockResolvedValueOnce('Мой вид');
      save();
      await screen.findByText('Представление «Мой вид» сохранено.');
      const mine = localStorage.getItem(viewsKey);
      expect(mine).toContain('Частный запрос');
      await waitFor(() => expect(apiService.getCasesV2).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Частный запрос' }), expect.any(Object),
      ));
      selectRow();
      fireEvent.change(screen.getByLabelText('Массово сменить стадию'), { target: { value: 'Чужой черновик' } });
      vi.mocked(apiService.getCasesV2).mockClear();
      authState.user.id = 8;
      session.replace('actor');
      view.rerender(<CasesRegistry />);
      expect(select().textContent).not.toContain('Мой вид');
      expect(select().textContent).toContain('Личный вид коллеги');
      expect(search()).toHaveProperty('value', '');
      expect(remove()).toHaveProperty('disabled', true);
      await screen.findByText(rowTitle);
      expect(apiService.getCasesV2).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ search: undefined, page: 1 }), expect.any(Object),
      );
      selectRow();
      expect(screen.getByLabelText('Массово сменить стадию')).toHaveProperty('value', '');
      expect(screen.getByRole('button', { name: 'Применить' })).toHaveProperty('disabled', true);
      choose('first');
      fireEvent.click(remove());
      expect(localStorage.getItem(otherViewsKey)).toBe('[]');
      expect(localStorage.getItem(viewsKey)).toBe(mine);
      expect(localStorage.getItem('pp.cases_registry_views.v1')).toBe(legacy);
      view.unmount();
      authState.user.id = 7;
      session.refresh();
      render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      expect(select().textContent).toContain('Мой вид');
      expect(select().textContent).not.toContain('Личный вид коллеги');
      expect(search()).toHaveProperty('value', '');
    });

    it('retains a draft through token refresh, but only saved views survive a new login', async () => {
      localStorage.setItem(viewsKey, JSON.stringify([saved('Личный вид')]));
      const view = render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      choose('first');
      fireEvent.change(search(), { target: { value: 'Не сохранено' } });
      session.refresh();
      view.rerender(<CasesRegistry />);
      expect(search()).toHaveProperty('value', 'Не сохранено');
      session.replace('login');
      view.rerender(<CasesRegistry />);
      expect(search()).toHaveProperty('value', '');
      expect(select()).toHaveProperty('value', '');
      expect(select().textContent).toContain('Личный вид');
      expect(remove()).toHaveProperty('disabled', true);
      await screen.findByText(rowTitle);
    });

    it.each(['actor', 'logout'] as const)('hides personal views while the auth context catches up after %s', async change => {
      localStorage.setItem(viewsKey, JSON.stringify([saved('Личный вид')]));
      const view = render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      expect(select().textContent).toContain('Личный вид');
      vi.mocked(apiService.getUserSetting).mockClear();
      session.replace(change);
      view.rerender(<CasesRegistry />);
      expect(select().textContent).not.toContain('Личный вид');
      expect(screen.getByRole('button', { name: 'Сохранить вид' })).toHaveProperty('disabled', true);
      await screen.findByText(rowTitle);
      expect(apiService.getUserSetting).not.toHaveBeenCalledWith('cases_registry_table_settings_v1');
    });

    it.each(['login', 'employee', 'edit permission', 'filters', 'unmount'] as const)(
      'ignores a pending name after a change to %s', async change => {
        authState.isAdmin = false;
        const view = render(<CasesRegistry />);
        await screen.findByText(rowTitle);
        const answer = deferName();
        save();
        save();
        expect(dialogMock.prompt).toHaveBeenCalledOnce();
        if (change === 'login') session.replace();
        if (change === 'employee') {
          authState.user.id = 8;
          session.replace('actor');
          view.rerender(<CasesRegistry />);
        }
        if (change === 'edit permission') {
          permissionsState.casesCanEdit = false;
          view.rerender(<CasesRegistry />);
        }
        if (change === 'filters') fireEvent.change(search(), { target: { value: 'Другой запрос' } });
        if (change === 'unmount') view.unmount();
        await act(async () => answer('Запоздалое имя'));
        expect(localStorage.getItem(viewsKey)).toBeNull();
        expect(localStorage.getItem(otherViewsKey)).toBeNull();
        expect(screen.queryByText(/Запоздалое имя/)).toBeNull();
      },
    );

    it('merges a view saved in another tab while naming a new one and handles storage events', async () => {
      render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      const answer = deferName();
      save();
      const another = saved('Соседняя вкладка');
      localStorage.setItem(viewsKey, JSON.stringify([another]));
      await act(async () => answer('Эта вкладка'));
      const current = JSON.parse(localStorage.getItem(viewsKey) ?? '[]');
      expect(current).toEqual([expect.objectContaining({ name: 'Эта вкладка' }), another]);
      expect(select().textContent).toContain('Соседняя вкладка');
      choose(another.id);
      localStorage.setItem(otherViewsKey, JSON.stringify([saved('Другая учётная запись')]));
      fireEvent(window, new StorageEvent('storage', { key: otherViewsKey }));
      expect(select().textContent).not.toContain('Другая учётная запись');
      expect(select()).toHaveProperty('value', another.id);
      localStorage.setItem(viewsKey, JSON.stringify([current[0]]));
      fireEvent(window, new StorageEvent('storage', { key: viewsKey }));
      expect(select().textContent).not.toContain('Соседняя вкладка');
      expect(select()).toHaveProperty('value', '');
      expect(remove()).toHaveProperty('disabled', true);
      expect(search()).toHaveProperty('value', another.name);
    });

    it.each(['save', 'delete'] as const)('does not %s over a newer same-ID version before the storage event', async action => {
      localStorage.setItem(viewsKey, JSON.stringify([saved('Исходный вид')]));
      render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      choose('first');
      const newer = JSON.stringify([saved('Обновлённый вид')]);
      if (action === 'save') {
        const answer = deferName();
        save();
        localStorage.setItem(viewsKey, newer);
        await act(async () => answer('Предыдущее название'));
      } else {
        localStorage.setItem(viewsKey, newer);
        fireEvent.click(remove());
      }
      expect(localStorage.getItem(viewsKey)).toBe(newer);
      expect(select().textContent).toContain('Обновлённый вид');
      expect(remove()).toHaveProperty('disabled', true);
      expect(screen.getByText(/Представление изменено в другой вкладке/)).toBeTruthy();
    });

    it.each(['save', 'delete'] as const)('keeps the selected view on a blocked %s and allows retry', async action => {
      const original = JSON.stringify([saved('Исходный вид')]);
      localStorage.setItem(viewsKey, original);
      render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      choose('first');
      const write = Storage.prototype.setItem;
      const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key === viewsKey) throw new DOMException('Blocked', 'QuotaExceededError');
        write.call(this, key, value);
      });
      onTestFinished(() => blocked.mockRestore());
      const perform = () => action === 'save' ? save() : fireEvent.click(remove());
      perform();
      await screen.findByText(/Не удалось записать изменения представлений/);
      expect(localStorage.getItem(viewsKey)).toBe(original);
      expect(select()).toHaveProperty('value', 'first');
      expect(screen.queryByText(/Представление «.*» (сохранено|удалено)/)).toBeNull();
      blocked.mockRestore();
      perform();
      await screen.findByText(/Представление «.*» (сохранено|удалено)/);
      expect(localStorage.getItem(viewsKey)).not.toBe(original);
      expect(screen.queryByText(/Не удалось записать изменения представлений/)).toBeNull();
    });

    it('keeps unreadable storage intact and still loads the registry', async () => {
      localStorage.setItem(viewsKey, '{');
      render(<CasesRegistry />);
      await screen.findByText(rowTitle);
      expect(screen.getByText(/Не удалось прочитать сохранённые представления/)).toBeTruthy();
      await act(async () => { save(); });
      expect(localStorage.getItem(viewsKey)).toBe('{');
      expect(screen.queryByText(/Представление «.*» сохранено/)).toBeNull();
    });

    it('closes the case editor immediately after edit rights are removed', async () => {
      authState.isAdmin = false;
      const view = render(<DialogProvider><CasesRegistry /></DialogProvider>);
      await screen.findByText(rowTitle);
      fireEvent.contextMenu(screen.getAllByRole('button', { name: '2026-001' })[0]);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Редактировать дело' }));
      const title = await screen.findByLabelText('Название дела');
      fireEvent.change(title, { target: { value: 'Черновик для редактора' } });
      permissionsState.casesCanEdit = false;
      view.rerender(<DialogProvider><CasesRegistry /></DialogProvider>);
      expect(screen.queryByDisplayValue('Черновик для редактора')).toBeNull();
      expect(screen.queryByLabelText('Название дела')).toBeNull();
      expect(apiService.updateCaseV2).not.toHaveBeenCalled();
    });
  });

  it('saves and applies registry filters and the current page', async () => {
    onTestFinished(documentCopyTestSession().restore);
    const storageKey = viewsKey;
    window.localStorage.setItem(storageKey, JSON.stringify([{
      id: 'legacy-view',
      name: 'Прежнее представление',
      filters: { status: 'Closed', from: '2026-05-01', to: '2026-05-30', responsibleUserId: '8' },
    }]));
    const filters = {
      ...registryTimestampFilters,
      ...registryHearingFilters,
      search: 'земцов', status: 'Open', stage: 'Подготовка', dueFrom: '2026-05-19', dueTo: '2026-05-21',
      responsibleUserIds: [7, 8],
    };
    vi.mocked(apiService.getCasesV2).mockImplementation(async (params) => ({
      items: [createCase()], total: 76, page: params?.page ?? 1, pageSize: 25,
    }));

    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.change(screen.getByPlaceholderText('Поиск по делу, клиенту, суду'), {
      target: { value: filters.search },
    });
    fireEvent.change(screen.getByDisplayValue('Все статусы'), {
      target: { value: filters.status },
    });
    fireEvent.change(screen.getByLabelText('Стадия дела'), { target: { value: filters.stage } });
    enterRegistryTimestampFilters();
    enterRegistryColumnFilters();
    fireEvent.change(screen.getByLabelText('Срок с'), { target: { value: filters.dueFrom } });
    fireEvent.change(screen.getByLabelText('Срок по'), { target: { value: filters.dueTo } });
    fireEvent.click(screen.getByText('Все ответственные', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Кожеваткин Андрей Владимирович' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Диденко Анна Владимировна' }));
    expect(screen.getByText('Ответственные: 2', { selector: 'summary' })).toBeTruthy();

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...filters, ...registryTextFilters }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.click(screen.getAllByRole('button', { name: 'Вперёд' })[0]);
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ ...filters, page: 2 }), expect.any(Object),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить вид' }));

    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')).toHaveLength(2);
    });
    const savedRaw = window.localStorage.getItem(storageKey);
    expect(savedRaw).not.toBeNull();
    const savedViews = JSON.parse(savedRaw!);
    expect(savedViews[0]).toEqual(expect.objectContaining({
      name: 'Активные Земцов',
    }));
    expect(savedViews[0].filters).toEqual(expect.objectContaining({
      ...filters,
      textFilters: registryTextFilters,
      sortBy: 'createdAt',
      sortDir: 'desc',
      page: 2,
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: undefined, status: undefined, stage: undefined, dueFrom: undefined, dueTo: undefined,
        createdFrom: undefined, createdTo: undefined, updatedFrom: undefined, updatedTo: undefined,
        caseNumber: undefined, caseTitle: undefined, clientName: undefined, courtName: undefined, courtCaseNumber: undefined,
        hearingFrom: undefined, hearingTo: undefined,
        responsibleUserIds: undefined, page: 1,
      }),
      expect.any(Object),
    ));
    vi.mocked(apiService.getCasesV2).mockClear();
    fireEvent.change(screen.getByLabelText('Сохраненные представления'), {
      target: { value: savedViews[0].id },
    });

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...filters, ...registryTextFilters, page: 2 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
    expect(apiService.getCasesV2).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Сохраненные представления'), { target: { value: 'legacy-view' } });
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'Closed', from: '2026-05-01', to: '2026-05-30', stage: undefined, dueFrom: undefined, dueTo: undefined,
        createdFrom: undefined, createdTo: undefined, updatedFrom: undefined, updatedTo: undefined,
        caseNumber: undefined, caseTitle: undefined, clientName: undefined, courtName: undefined, courtCaseNumber: undefined,
        hearingFrom: undefined, hearingTo: undefined,
        responsibleUserIds: [8], page: 1,
      }),
      expect.any(Object),
    ));
    expect(screen.getByRole('checkbox', { name: 'Диденко Анна Владимировна' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Кожеваткин Андрей Владимирович' })).toHaveProperty('checked', false);

    fireEvent.click(screen.getByRole('button', { name: 'Сбросить выбор ответственных' }));
    await waitFor(() => expect(apiService.getCasesV2).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'Closed', responsibleUserIds: undefined }),
      expect.any(Object),
    ));

    fireEvent.change(screen.getByLabelText('Сохраненные представления'), { target: { value: savedViews[0].id } });

    fireEvent.click(screen.getByRole('button', { name: 'Удалить сохраненное представление' }));

    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')).toHaveLength(1);
    });
    expect(screen.getByText('Представление «Активные Земцов» удалено.')).toBeTruthy();
  });

  it('loads the last available page when a saved view now has fewer results', async () => {
    onTestFinished(documentCopyTestSession().restore);
    window.localStorage.setItem(viewsKey, JSON.stringify([{
      id: 'saved-page',
      name: 'Банкротство',
      filters: { search: 'банкротство', page: 4, pageSize: 50 },
    }]));
    vi.mocked(apiService.getCasesV2).mockImplementation(async ({ search, page = 1, pageSize = 25 } = {}) => ({
      items: page === 4 ? [] : [createCase({ title: search ? 'Последняя доступная страница' : 'Начальный список' })],
      total: 53,
      page,
      pageSize,
    }));
    render(<CasesRegistry />);
    await screen.findByText('Начальный список');
    vi.mocked(apiService.getCasesV2).mockClear();

    fireEvent.change(screen.getByLabelText('Сохраненные представления'), { target: { value: 'saved-page' } });

    await screen.findByText('Последняя доступная страница');
    expect(screen.getAllByText('2 / 2')).toHaveLength(2);
    expect(vi.mocked(apiService.getCasesV2).mock.calls.map(([params]) => [params?.search, params?.page, params?.pageSize]))
      .toEqual([['банкротство', 4, 50], ['банкротство', 2, 50]]);
  });

  it('runs row quick actions for task creation and case finance', async () => {
    const onOpenCaseFinance = vi.fn();

    render(<CasesRegistry onOpenCaseFinance={onOpenCaseFinance} />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getAllByLabelText('Создать задачу по делу')[0]);
    await waitFor(() => {
      expect(apiService.createTaskJournalItem).toHaveBeenCalledWith(expect.objectContaining({
        clientCaseId: 1,
        clientId: 12,
        title: expect.stringContaining('ЗЕМЦОВ - банкротство'),
        type: 'task',
      }));
      expect(apiService.createTaskJournalCaseAutomationTask).not.toHaveBeenCalled();
    });

    fireEvent.click(screen.getAllByLabelText('Проверить суд по делу')[0]);
    await waitFor(() => {
      expect(apiService.runCaseCourtSync).toHaveBeenCalledWith(1);
    });

    fireEvent.click(screen.getAllByLabelText('Открыть финансы дела')[0]);
    expect(onOpenCaseFinance).toHaveBeenCalledWith(expect.objectContaining({ id: 1, caseNumber: '2026-001' }));
  });

  it('opens a right-click action menu for a registry row and edits the case', async () => {
    render(
      <DialogProvider>
        <CasesRegistry />
      </DialogProvider>,
    );

    await screen.findByText('ЗЕМЦОВ - банкротство');

    const row = screen.getAllByRole('button', { name: '2026-001' })[0].closest('tr');
    expect(row).toBeTruthy();

    fireEvent.contextMenu(row as HTMLElement, { clientX: 120, clientY: 160 });

    expect(screen.getByRole('menu', { name: 'Действия по делу 2026-001' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Открыть карточку' })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Редактировать дело' }));

    const titleInput = await screen.findByLabelText('Название дела');
    fireEvent.change(titleInput, { target: { value: 'ЗЕМЦОВ - обновленное дело' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Сохранить' }).at(-1) as HTMLElement);

    await waitFor(() => {
      expect(apiService.updateCaseV2).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          title: 'ЗЕМЦОВ - обновленное дело',
          clientId: 12,
          status: 'Open',
        }), expect.objectContaining({ id: 1 })
      );
    });
  });

  it('case draft boundary: registry review updates metadata while retaining input and the original save source', async () => {
    const source = createCase({ strategy: 'Исходная позиция' });
    vi.mocked(apiService.getCasesV2).mockResolvedValue({ items: [source], total: 1, page: 1, pageSize: 25 });
    vi.mocked(apiService.reviewCasePosition).mockResolvedValue({ positionReviewedAt: '2026-11-03T01:00:00Z', positionReviewedByUserId: 7, positionReviewedByName: 'Юрист' });
    render(<CasesRegistry />);
    await screen.findByText('ЗЕМЦОВ - банкротство');
    fireEvent.contextMenu(screen.getAllByRole('button', { name: '2026-001' })[0], { clientX: 160, clientY: 220 });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Редактировать дело' }));
    fireEvent.change(await screen.findByLabelText('Название дела'), { target: { value: 'Несохранённый черновик' } });
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить проверку позиции' }));
    await screen.findByText(/Позиция проверена.*Юрист/);
    expect((screen.getByLabelText('Название дела') as HTMLInputElement).value).toBe('Несохранённый черновик');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(apiService.updateCaseV2).toHaveBeenCalledWith(source.id, expect.objectContaining({ title: 'Несохранённый черновик' }), expect.objectContaining({ title: source.title })));
    expect(vi.mocked(apiService.updateCaseV2).mock.lastCall![2]?.positionReviewedAt).toBe(source.positionReviewedAt);
  });

  it('renders a compact mobile case list with the key fields', async () => {
    render(<CasesRegistry />);

    await screen.findByText('Краткий список дел');

    expect(screen.getByText(/2026-001 · ЗЕМЦОВ - банкротство/u)).toBeTruthy();
    expect(screen.getByText('Ближайший срок')).toBeTruthy();
    expect(screen.getByText('Индикатор риска')).toBeTruthy();
  });

  it('provides a mobile filter drawer toggle', async () => {
    render(<CasesRegistry />);

    await screen.findByText('ЗЕМЦОВ - банкротство');

    fireEvent.click(screen.getByRole('button', { name: /Показать фильтры/u }));
    expect(screen.getByRole('button', { name: /Скрыть фильтры/u })).toBeTruthy();
  });

  it('creates a case from the registry after choosing an owner', async () => {
    render(
      <DialogProvider>
        <CasesRegistry />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(apiService.getCasesV2).toHaveBeenCalled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Создать дело' }));
    expect(await screen.findByText('Выбор владельца дела')).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Выбрать' }));

    const titleInput = await screen.findByLabelText('Название дела');
    fireEvent.change(titleInput, { target: { value: 'ЗЕМЦОВ - новое производство' } });
    fireEvent.change(screen.getByLabelText('Ответственный'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('Сумма гонорара'), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(apiService.createCaseV2).toHaveBeenCalledWith(expect.objectContaining({
        clientId: 12,
        legalEntityId: null,
        title: 'ЗЕМЦОВ - новое производство',
        responsibleUserId: 7,
        feeAmount: 25000,
        status: 'Open',
        priority: 'normal',
      }));
    });
  });
});
