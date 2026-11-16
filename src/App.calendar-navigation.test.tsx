import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import App from './App';
import { LAST_TAB_STORAGE_KEY } from './appRouting';
const userLastTabKey = `${LAST_TAB_STORAGE_KEY}.1`;
import { apiService } from './services/api';
import { USER_NOTIFICATIONS_EVENT } from './utils/userNotifications';
import type { CaseDetailNavigation } from './components/Cases/CaseDetailPage';
import type { CaseConversationPosition } from './components/Cases/CaseTaskConversation';
import type { ContractDocumentListPosition, ContractPartiesPosition, ContractPaymentListPosition } from './components/Contracts/ContractDetailPage';
import type { ContractDocumentCasePosition } from './components/Contracts/ContractDocumentCases';
import type { ContractTaskListPosition } from './components/Contracts/ContractTasksPanel';
import type { ContractJournalPosition } from './components/Contracts/Contracts';
import type { ActsJournalPosition } from './components/Acts/Acts';
import type { AccountsJournalPosition } from './components/Accounts/Accounts';
import type { MoneyJournalPosition } from './components/Money/MoneyOperations';

const caseNavigationTestState = vi.hoisted(() => ({
  current: null as { navigation: CaseDetailNavigation; apply: (navigation: CaseDetailNavigation) => void } | null,
}));

const permissionsState = vi.hoisted(() => ({
  paymentsCanView: true,
  casesCanView: true,
  requestsCanView: true,
  casesCanExport: true,
  clientsCanView: true,
  auditCanView: true,
  yandexViewScope: 'all' as 'all' | 'own',
  yandexCanCreate: true,
  tasksCanView: true,
  accountsCanCreate: true,
  accountsCanView: true,
  actsCanCreate: true,
  legalEntitiesCanView: true,
  loaded: true,
}));

const authState = vi.hoisted(() => ({
  loading: false,
  userId: 1,
}));

vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: authState.loading ? null : {
      id: authState.userId,
      email: 'admin@example.test',
      fullName: 'Admin',
      role: { id: 1, name: 'admin' },
      isActive: true,
      isApproved: true,
      isEmployee: true,
      createdAt: '2026-05-07T00:00:00Z',
    },
    loading: authState.loading,
    signOut: vi.fn(),
    isAdmin: () => true,
    isManager: () => true,
    refreshUser: vi.fn(),
  }),
}));

vi.mock('./hooks/useActivityLogger', () => ({
  useActivityLogger: () => vi.fn(),
}));

vi.mock('./hooks/useRolePermissions', () => {
  const section = {
    canView: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    canExport: true,
  };

  return {
    useRolePermissions: () => {
      const blocked = {
        canView: false,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        canExport: false,
      };
      const currentSection = permissionsState.loaded ? section : blocked;
      return {
        calendar: { ...currentSection, canViewAnalytics: permissionsState.loaded },
        tasks: { ...currentSection, canView: permissionsState.loaded && permissionsState.tasksCanView },
        notes: currentSection,
        reports: currentSection,
        calculator: currentSection,
        legalEntities: { ...currentSection, canView: permissionsState.loaded && permissionsState.legalEntitiesCanView },
        clients: { ...currentSection, canView: permissionsState.loaded && permissionsState.clientsCanView },
        cases: { ...currentSection, canView: permissionsState.loaded && permissionsState.casesCanView, canExport: permissionsState.loaded && permissionsState.casesCanExport },
        requests: { ...currentSection, canView: permissionsState.loaded && permissionsState.requestsCanView },
        accounts: { ...currentSection, canView: permissionsState.loaded && permissionsState.accountsCanView, canCreate: permissionsState.loaded && permissionsState.accountsCanCreate },
        acts: { ...currentSection, canCreate: permissionsState.loaded && permissionsState.actsCanCreate },
        payments: { ...currentSection, canView: permissionsState.loaded && permissionsState.paymentsCanView },
        contracts: currentSection,
        dictionaries: currentSection,
        roles: currentSection,
        audit: { ...currentSection, canView: permissionsState.loaded && permissionsState.auditCanView },
        integrations: currentSection,
        yandexDisk: { ...currentSection, canCreate: permissionsState.loaded && permissionsState.yandexCanCreate, viewScope: permissionsState.yandexViewScope },
        s3Storage: currentSection,
      };
    },
    useRolePermissionsLoaded: () => permissionsState.loaded,
  };
});

vi.mock('./components/Navigation/Navigation', () => ({
  default: ({ activeTab }: { activeTab: string }) => <nav data-testid="navigation">{activeTab}</nav>,
}));

vi.mock('./components/TopBar/TopBar', () => ({
  default: ({ title }: { title: string }) => <header data-testid="topbar">{title}</header>,
}));

vi.mock('./components/ui/DoubleHorizontalScrollbars', () => ({
  DoubleHorizontalScrollbars: () => null,
}));

vi.mock('./components/Calendar/Calendar', () => ({
  Calendar: ({ onOpenClient }: { onOpenClient?: (clientId: number, caseId?: number) => void }) => (
    <section data-testid="calendar-view">
      <button type="button" onClick={() => onOpenClient?.(42, 7)}>
        open calendar client
      </button>
    </section>
  ),
}));

vi.mock('./components/Notifications/NotificationCenter', () => ({
  NotificationCenter: ({ onOpenTask }: { onOpenTask?: (taskId: number) => void }) => (
    <section data-testid="notification-center">
      <button type="button" onClick={() => onOpenTask?.(101)}>
        open notification task
      </button>
    </section>
  ),
}));

vi.mock('./components/Notifications/ForcedTaskRevisionModal', () => ({
  ForcedTaskRevisionModal: () => <section data-testid="forced-notification-queue" />,
}));

vi.mock('./components/Reports/Reports', () => ({
  Reports: ({
    onOpenCaseSection,
    onOpenTask,
  }: {
    onOpenCaseSection?: (caseId: number, section: 'tasks' | 'documents' | 'court' | 'workOrder') => void;
    onOpenTask?: (taskId: number) => void;
  }) => (
    <section data-testid="reports-view">
      <button type="button" onClick={() => onOpenCaseSection?.(77, 'documents')}>
        open report document
      </button>
      <button type="button" onClick={() => onOpenTask?.(202)}>
        open report task
      </button>
    </section>
  ),
}));

vi.mock('./components/Tasks/TaskJournal', () => ({
  TaskJournal: ({
    routeTaskId,
    onRouteTaskChange,
    billingAnalysisMode,
    onCreateInvoiceDraft,
    onOpenLegalEntity,
    onOpenClient,
    onOpenCase,
  }: {
    routeTaskId?: number | null;
    onRouteTaskChange?: (taskId: number | null) => void;
    billingAnalysisMode?: boolean;
    onCreateInvoiceDraft?: (draft: unknown) => void;
    onOpenLegalEntity?: (id: number) => void;
    onOpenClient?: (id: number, caseId?: number) => void;
    onOpenCase?: (id: number, clientId?: number) => void;
  }) => (
    <section data-testid="task-journal">
      <span>task {routeTaskId}</span>
      {billingAnalysisMode && <><span>accounting billing queue</span><input aria-label="billing queue state" />{onCreateInvoiceDraft && <button onClick={() => onCreateInvoiceDraft({ mode: 'create', billingTaskIds: [42] })}>prepare billing invoice</button>}</>}
      {billingAnalysisMode && <button onClick={() => onOpenLegalEntity?.(37)}>open billing organization</button>}
      {billingAnalysisMode && <button onClick={() => onOpenClient?.(42)}>open billing client</button>}
      {billingAnalysisMode && <button onClick={() => onOpenCase?.(77)}>open billing case</button>}
      <button type="button" onClick={() => onRouteTaskChange?.(null)}>
        save task
      </button>
    </section>
  ),
}));

vi.mock('./components/Cases/CaseDetailPage', () => ({
  CaseDetailPage: ({
    caseId,
    navigation,
    onNavigationApplied,
    caseAccessKey,
    caseRefreshKey,
    canViewFinance,
    documentCreation,
    canSendToYandexDisk,
    onOpenFinance,
    onOpenWorkOrderInvoice,
    onOpenTask,
    onBack,
    backLabel,
  }: {
    caseId: number;
    navigation?: CaseDetailNavigation;
    onNavigationApplied?: (navigation: CaseDetailNavigation) => void;
    caseAccessKey?: string;
    caseRefreshKey?: number;
    canViewFinance?: boolean;
    documentCreation?: { invoice: boolean; act: boolean; contract: boolean };
    canSendToYandexDisk?: boolean;
    onOpenFinance?: (caseItem: { id: number; clientId: number | null; legalEntityId: number | null }) => void;
    onOpenWorkOrderInvoice?: (paymentId: number) => void;
    onOpenTask?: (id: number, position?: CaseConversationPosition) => void;
    onBack?: () => void;
    backLabel?: string;
  }) => {
    caseNavigationTestState.current = navigation && onNavigationApplied ? { navigation, apply: onNavigationApplied } : null;
    return (
    <section data-testid="case-detail">
      <span>case {caseId}</span>
      <span data-testid="case-access-key">{caseAccessKey}</span>
      <span data-testid="case-refresh-key">{caseRefreshKey}</span>
      <span data-testid="case-document-access">{JSON.stringify({ canViewFinance, documentCreation })}</span>
      <span data-testid="case-disk-admission">{canSendToYandexDisk ? 'allowed' : 'denied'}</span>
      <span data-testid="case-navigation">{navigation ? JSON.stringify({ activeTab: navigation.tab,
        ...(navigation.documentId ? { documentId: navigation.documentId } : {}),
        ...(navigation.courtOverview ? { courtOverview: true } : {}) }) : ''}</span>
      <button type="button" onClick={onBack}>{backLabel ?? 'back from case'}</button>
      <button type="button" onClick={() => onOpenFinance?.({ id: caseId, clientId: null, legalEntityId: 37 })}>
        open legal entity finance
      </button>
      {onOpenWorkOrderInvoice && (
        <button type="button" onClick={() => onOpenWorkOrderInvoice(471)}>open work order invoice</button>
      )}
      {onOpenTask && <button type="button" onClick={() => onOpenTask(91, {
        source: 'all', messageId: 17, pageCount: 2, filters: { search: 'Сверка' },
        searchDraft: { searchInput: 'Черновик поиска', taskNumber: '', fromDate: '', toDate: '' },
      })}>open task from case conversation</button>}
    </section>
    );
  },
}));

vi.mock('./components/Requests/SalesRequestsPage', () => ({
  SalesRequestsPage: ({ currentUserId, initialRequestId, initialPosition, onOpenCaseTasks, onOpenResultCase }: {
    currentUserId?: number | null;
    initialRequestId?: number | null;
    onOpenCaseTasks?: (caseId: number) => void;
    initialPosition?: import('./components/Requests/SalesRequestsPage').SalesRequestViewPosition;
    onOpenResultCase?: (caseId: number, requestId: number, position: import('./components/Requests/SalesRequestsPage').SalesRequestViewPosition) => void;
  }) => (
    <section data-testid="requests-view">
      <span>request actor {currentUserId}</span>
      <span>open request {initialRequestId ?? 'none'}</span>
      <span data-testid="request-position">{JSON.stringify(initialPosition ?? null)}</span>
      <button type="button" disabled={!onOpenCaseTasks} onClick={() => onOpenCaseTasks?.(91)}>open existing case tasks</button>
      <button type="button" disabled={!onOpenResultCase} onClick={() => onOpenResultCase?.(92, 7, {
        filters: { statusId: '2', source: 'Max', responsibleUserId: '', q: 'private-search', closed: true, overdueOnly: false, page: 2 },
        view: 'board', stagePages: { 2: 3 },
      })}>open result case</button>
    </section>
  ),
}));

vi.mock('./components/LegalEntities/LegalEntities', () => ({
  LegalEntities: ({ initialLegalEntityId, onDetailClose }: { initialLegalEntityId?: number | null; onDetailClose?: () => void }) => (
    <section data-testid="legal-entities-view">legal entity {initialLegalEntityId ?? 'none'}{onDetailClose && <button onClick={onDetailClose}>close organization</button>}</section>
  ),
}));

vi.mock('./components/Clients/ClientDetail', () => ({
  ClientDetail: ({
    clientId,
    onBack,
    onOpenInvoicePage,
  }: {
    clientId: number;
    onBack: () => void;
    onOpenInvoicePage?: (invoiceId: number) => void;
  }) => (
    <section data-testid="client-detail">
      <span>client {clientId}</span>
      <button type="button" onClick={() => onOpenInvoicePage?.(528)}>
        open client invoice
      </button>
      <button type="button" onClick={onBack}>
        back from client
      </button>
    </section>
  ),
}));

vi.mock('./components/Clients/Clients', () => ({
  Clients: () => <section data-testid="clients-view">clients list</section>,
}));

vi.mock('./components/Accounts/Accounts', () => ({
  Accounts: ({ routeInvoiceId, onOpenTaskBilling, initialCreateDraft, onRouteInvoicePageBack, overviewPeriod, onBackToAccountingOverview,
    initialPosition, onLeaveOverviewJournal, onOpenPayment }: {
    routeInvoiceId?: number | null; onOpenTaskBilling?: () => void; initialCreateDraft?: { draft: { billingTaskIds?: number[] } } | null;
    onRouteInvoicePageBack?: () => void; overviewPeriod?: { from: string; to: string; workflowStatus?: string }; onBackToAccountingOverview?: () => void;
    initialPosition?: AccountsJournalPosition; onLeaveOverviewJournal?: (position: AccountsJournalPosition) => void;
    onOpenPayment?: (id: number, type: 'Expense') => void;
  }) => (
    <>
    <section data-testid="accounts-view">invoice {routeInvoiceId ?? 'none'}
      {onOpenTaskBilling && <button onClick={onOpenTaskBilling}>open billing analysis</button>}
      {initialCreateDraft && <span>draft tasks {initialCreateDraft.draft.billingTaskIds?.join(',')}</span>}
      {overviewPeriod && <span data-testid="invoice-journal-period">{overviewPeriod.from} {overviewPeriod.to}</span>}
      {overviewPeriod?.workflowStatus && <span data-testid="invoice-journal-workflow">{overviewPeriod.workflowStatus}</span>}
      {initialPosition && <output data-testid="invoice-journal-position">{JSON.stringify(initialPosition)}</output>}
      {overviewPeriod && <button type="button" onClick={() => {
        onLeaveOverviewJournal?.({
          period: { mode: 'custom', from: '2026-06-10', to: '2026-06-25' },
          statusFilter: 'partial', typeFilter: 'Expense', selectedCounterparty: null, contractId: null,
          clientRoleFilter: 'all', payablesOnly: false, search: 'Счёт поставщика',
          sortState: { key: 'number', direction: 'asc' }, page: 2, expandedAccounts: {},
        });
        onOpenPayment?.(208, 'Expense');
      }}>open payment from invoice journal</button>}
      {onBackToAccountingOverview && <button onClick={onBackToAccountingOverview}>back to accounting overview</button>}
    </section>
    {routeInvoiceId && <button onClick={onRouteInvoicePageBack}>back from invoice {routeInvoiceId}</button>}
    </>
  ),
}));

vi.mock('./components/Payments/Payments', () => ({
  Payments: ({ routePaymentId, onRoutePaymentExit }: { routePaymentId?: number | null; onRoutePaymentExit?: () => void }) => (
    <section data-testid="payments-view">
      payment {routePaymentId ?? 'none'}
      <button type="button" onClick={onRoutePaymentExit}>finish employee payment</button>
    </section>
  ),
}));

vi.mock('./components/Acts/ActDetailPage', () => ({
  ActDetailPage: ({ actId, onBack }: { actId: number; onBack: () => void }) => (
    <button type="button" onClick={onBack}>back from act {actId}</button>
  ),
}));

vi.mock('./components/Contracts/ContractDetailPage', () => ({
  ContractDetailPage: ({ contractId, onBack, onOpenMoneyEditor, onOpenCaseDocuments, initialPaymentListPosition,
    onOpenActEditor, onOpenInvoiceEditor, initialDocumentListPosition, onOpenLegalEntity, onOpenClient, initialPartiesPosition,
    initialCaseDocumentPosition, initialTaskListPosition, onOpenTask }: {
    contractId: number;
    onBack: () => void;
    onOpenMoneyEditor?: (id: number, type: 'Income' | 'Expense', position: ContractPaymentListPosition) => void;
    onOpenCaseDocuments?: (id: number, position: ContractDocumentCasePosition) => void;
    initialCaseDocumentPosition?: ContractDocumentCasePosition;
    initialTaskListPosition?: ContractTaskListPosition;
    onOpenTask?: (id: number, position: ContractTaskListPosition) => void;
    initialPaymentListPosition?: ContractPaymentListPosition;
    onOpenActEditor?: (id: number, position: ContractDocumentListPosition) => void;
    onOpenInvoiceEditor?: (id: number, position: ContractDocumentListPosition) => void;
    initialDocumentListPosition?: ContractDocumentListPosition;
    onOpenClient?: (id: number, position?: ContractPartiesPosition) => void;
    initialPartiesPosition?: ContractPartiesPosition;
    onOpenLegalEntity?: (id: number) => void;
  }) => (
    <section data-testid="contract-detail">
      contract {contractId}
      <button type="button" onClick={onBack}>back from contract</button>
      <button type="button" onClick={() => onOpenClient?.(10, { scope: 'parties' })}>open client from contract parties</button>
      <button type="button" onClick={() => onOpenClient?.(10)}>open client from contract overview</button>
      {initialPartiesPosition && <span>restore contract parties {initialPartiesPosition.scope}</span>}
      {onOpenLegalEntity && <button type="button" onClick={() => onOpenLegalEntity(42)}>open contract organization</button>}
      <button type="button" onClick={() => onOpenMoneyEditor?.(146, 'Income', { scope: 'test', page: 2, type: 'Income' })}>open contract payment</button>
      {initialPaymentListPosition && <span>{initialPaymentListPosition.type} page {initialPaymentListPosition.page}</span>}
      <button type="button" onClick={() => onOpenActEditor?.(201, { tab: 'acts', scope: 'test', page: 2, relatedScope: 'clients' })}>open contract act</button>
      <button type="button" onClick={() => onOpenInvoiceEditor?.(87, { tab: 'invoices', scope: 'test', page: 3,
        relatedScope: 'contract', outstandingType: 'Expense' })}>open contract invoice</button>
      {initialDocumentListPosition && <span>{initialDocumentListPosition.tab} {initialDocumentListPosition.relatedScope} page {initialDocumentListPosition.page}</span>}
      <button type="button" onClick={() => onOpenInvoiceEditor?.(87, { tab: 'invoices', scope: 'test', page: 1,
        relatedScope: 'contract', outstandingType: null, returnTab: 'chronology' })}>open chronology invoice</button>
      {(initialDocumentListPosition?.returnTab || initialPaymentListPosition?.returnTab) && <span>return to chronology</span>}
      {onOpenCaseDocuments && <button type="button" onClick={() => onOpenCaseDocuments(42, { scope: 'cases', page: 2, caseId: 42 })}>
        open contract case documents
      </button>}
      {initialCaseDocumentPosition && <span>restore contract case {initialCaseDocumentPosition.caseId} page {initialCaseDocumentPosition.page}</span>}
      {onOpenTask && <button type="button" onClick={() => onOpenTask(91, {
        scope: 'tasks', page: 2, pageSize: 10, search: 'заявление', status: 'done', taskId: 91,
      })}>open task from contract</button>}
      {initialTaskListPosition && <span>restore contract task {initialTaskListPosition.taskId} page {initialTaskListPosition.page}</span>}
    </section>
  ),
}));

vi.mock('./components/Money/MoneyOperations', () => ({
  MoneyOperations: ({ source, overviewPeriod, onBackToAccountingOverview, initialPosition, onOpenInvoice }: {
    source: string; overviewPeriod?: { from: string; to: string }; onBackToAccountingOverview?: () => void;
    initialPosition?: MoneyJournalPosition; onOpenInvoice: (id: number, type: 'Income', position: MoneyJournalPosition) => void;
  }) => (
    <section data-testid="money-view">
      <span>{source} {overviewPeriod?.from} {overviewPeriod?.to}</span>
      {initialPosition && <output data-testid="money-journal-position">{JSON.stringify(initialPosition)}</output>}
      {overviewPeriod && <button type="button" onClick={() => onOpenInvoice(802, 'Income', {
        from: '2026-06-04', to: '2026-06-20', page: 3, search: 'Платёж',
        view: 'cashflow', showFilters: true, showAdvancedSearch: false,
      })}>open invoice from money journal</button>}
      {onBackToAccountingOverview && <button type="button" onClick={onBackToAccountingOverview}>back from money journal</button>}
    </section>
  ),
}));

vi.mock('./components/Accounts/AccountingOverview', () => ({
  default: ({ onOpenContracts, onOpenInvoiceJournal, onOpenActJournal, onOpenMoneyJournal, onOpenInvoice, onOpenPayment, view, onViewChange }: {
    onOpenContracts: (filters: { from: string; to: string; status: 'Concluded' }) => void;
    onOpenInvoiceJournal: (type: 'Income' | 'Expense', period: { from: string; to: string; workflowStatus?: 'OnApproval' }) => void;
    onOpenActJournal: (period: { from: string; to: string; workflowStatus: 'Signed' }) => void;
    onOpenMoneyJournal: (tab: 'moneyCash', period: { from: string; to: string }) => void;
    onOpenInvoice: (id: number, type: 'Income' | 'Expense') => void;
    onOpenPayment?: (id: number, type: 'Income' | 'Expense') => void;
    view?: import('./components/Accounts/AccountingOverview').AccountingOverviewView;
    onViewChange: (view: import('./components/Accounts/AccountingOverview').AccountingOverviewView) => void;
  }) => (
    <>
    <button type="button" onClick={() => onOpenContracts({ from: '2026-06-01', to: '2026-06-30', status: 'Concluded' })}>
      open filtered contracts
    </button>
    <button type="button" onClick={() => onOpenInvoiceJournal('Expense', { from: '2026-06-01', to: '2026-06-30', workflowStatus: 'OnApproval' })}>
      open filtered expense invoices
    </button>
    <button type="button" onClick={() => onOpenActJournal({ from: '2026-06-01', to: '2026-06-30', workflowStatus: 'Signed' })}>
      open filtered acts
    </button>
    <button type="button" onClick={() => onOpenMoneyJournal('moneyCash', { from: '2026-06-01', to: '2026-06-30' })}>
      open filtered cash journal
    </button>
    <button type="button" onClick={() => onViewChange({
      selection: { from: '2026-11-01', to: '2026-11-14' }, annualMovements: false, expandedInvoices: {},
      debtorPage: 2, debtorDocuments: { 'client:8': 3 }, expandedDebtDocuments: { Income: ['client:8'] },
    })}>set accounting debt view</button>
    {view && <output data-testid="accounting-overview-state">{JSON.stringify(view)}</output>}
    <button type="button" onClick={() => onOpenInvoice(802, 'Income')}>open receivable invoice</button>
    {onOpenPayment && <button type="button" onClick={() => {
      onViewChange({
        selection: { from: '2026-11-01', to: '2026-11-14' }, annualMovements: false, expandedInvoices: {},
        supplierPage: 2, supplierDocuments: { 'entity:12': 3 }, expandedDebtDocuments: { Expense: ['entity:12'] },
        returnToSupplierGroup: 'entity:12',
      });
      onOpenPayment(208, 'Expense');
    }}>open supplier payment</button>}
    </>
  ),
}));

vi.mock('./components/Acts/Acts', () => ({
  Acts: ({ overviewPeriod, onBackToAccountingOverview, initialPosition, onOpenAct }: {
    overviewPeriod?: { from: string; to: string; workflowStatus: string };
    onBackToAccountingOverview?: () => void;
    initialPosition?: ActsJournalPosition;
    onOpenAct: (id: number, position?: ActsJournalPosition) => void;
  }) => <>
    {overviewPeriod && <span data-testid="act-journal-period">{overviewPeriod.from} {overviewPeriod.to} {overviewPeriod.workflowStatus}</span>}
    {initialPosition && <output data-testid="act-journal-position">{JSON.stringify(initialPosition)}</output>}
    {overviewPeriod && <button type="button" onClick={() => onOpenAct(201, {
      period: { mode: 'custom', from: '2026-06-10', to: '2026-06-25' },
      statusFilter: 'all', typeFilter: 'Income', workflowStatusFilter: 'all',
      search: 'Акт клиента', sortState: { key: 'number', direction: 'asc' }, page: 3,
    })}>open act from filtered journal</button>}
    {onBackToAccountingOverview && <button type="button" onClick={onBackToAccountingOverview}>back from act journal</button>}
  </>,
}));

vi.mock('./components/Contracts/Contracts', () => ({
  Contracts: ({ initialFilters, initialPosition, onBackToAccountingOverview, onOpenContract }: {
    initialFilters?: object; initialPosition?: ContractJournalPosition; onBackToAccountingOverview?: () => void;
    onOpenContract: (id: number, position?: ContractJournalPosition) => void;
  }) => (
    <section>
      <span data-testid="contract-journal-filters">{JSON.stringify(initialFilters)}</span>
      {initialPosition && <span data-testid="contract-journal-page">{initialPosition.page} {initialPosition.search}</span>}
      <button type="button" onClick={() => onOpenContract(77, {
        from: '2026-06-01', to: '2026-06-30', status: 'Concluded', clientFilter: 'all', search: 'Договор',
        sort: { key: 'number', direction: 'asc' }, page: 2, pageSize: 20,
      })}>open contract from journal</button>
      {onBackToAccountingOverview && <button type="button" onClick={onBackToAccountingOverview}>back from contract journal</button>}
    </section>
  ),
}));

vi.mock('./components/Users/UserDetailPage', () => ({
  UserDetailPage: ({
    userId,
    initialSection,
    canOpenContractorPaymentLinks,
    onOpenContractorPayment,
  }: {
    userId: number | null;
    initialSection?: string;
    canOpenContractorPaymentLinks?: boolean;
    onOpenContractorPayment?: (paymentId: number) => void;
  }) => (
    <section data-testid="user-detail">
      user {userId}
      <span data-testid="user-detail-section">{initialSection ?? 'main'}</span>
      <span data-testid="user-payment-link-access">{String(canOpenContractorPaymentLinks)}</span>
      <button type="button" onClick={() => onOpenContractorPayment?.(2069)}>open employee payment</button>
    </section>
  ),
}));

vi.mock('./components/Profile/ProfilePage', () => ({
  ProfilePage: () => <section data-testid="profile-page">profile</section>,
}));

describe('App calendar client navigation', () => {
  beforeEach(() => {
    caseNavigationTestState.current = null;
    window.history.replaceState({}, '', '/?ppTab=calendar');
    window.localStorage.clear();
    window.sessionStorage.clear();
    permissionsState.paymentsCanView = true;
    permissionsState.casesCanView = true;
    permissionsState.requestsCanView = true;
    permissionsState.casesCanExport = true;
    permissionsState.clientsCanView = true;
    permissionsState.auditCanView = true;
    permissionsState.yandexViewScope = 'all';
    permissionsState.yandexCanCreate = true;
    permissionsState.tasksCanView = true;
    permissionsState.accountsCanCreate = true;
    permissionsState.accountsCanView = true;
    permissionsState.actsCanCreate = true;
    permissionsState.legalEntitiesCanView = true;
    permissionsState.loaded = true;
    authState.loading = false;
    authState.userId = 1;
  });

  it('opens billing analysis in income accounts and keeps the queue when preparing an invoice', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    expect(await screen.findByText('accounting billing queue')).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('billing queue state'), { target: { value: 'selected task' } });
    fireEvent.click(screen.getByRole('button', { name: 'prepare billing invoice' }));
    expect(await screen.findByText('draft tasks 42')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'prepare billing invoice' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open billing analysis' }));
    expect((screen.getByLabelText('billing queue state') as HTMLInputElement).value).toBe('selected task');
    fireEvent.click(screen.getByRole('button', { name: 'К доходным счетам' }));
    expect(screen.getByRole('button', { name: 'open billing analysis' })).toBeTruthy();
  });

  it('returns from a billing organization to the same selected queue', async () => {
    vi.spyOn(apiService, 'getLegalEntity').mockResolvedValue({ id: 37 } as Awaited<ReturnType<typeof apiService.getLegalEntity>>);
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    fireEvent.change(await screen.findByLabelText('billing queue state'), { target: { value: 'selected task' } });
    fireEvent.click(screen.getByRole('button', { name: 'open billing organization' }));
    expect((await screen.findByTestId('legal-entities-view')).textContent).toContain('legal entity 37');
    fireEvent.click(screen.getByRole('button', { name: 'close organization' }));
    expect((screen.getByLabelText('billing queue state') as HTMLInputElement).value).toBe('selected task');
    expect(screen.getByTestId('navigation').textContent).toBe('accountsIncome');
  });

  it.each(['client', 'case'] as const)('retains selected billing tasks after visiting a %s', async (target) => {
    vi.spyOn(apiService, 'getClient').mockResolvedValue({ id: 42 } as Awaited<ReturnType<typeof apiService.getClient>>);
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    fireEvent.change(await screen.findByLabelText('billing queue state'), { target: { value: 'selected task' } });
    fireEvent.click(screen.getByRole('button', { name: `open billing ${target}` }));
    fireEvent.click(await screen.findByRole('button', { name: target === 'case' ? 'К анализу оплаты задач' : 'back from client' }));
    expect((await screen.findByLabelText('billing queue state') as HTMLInputElement).value).toBe('selected task');
    expect(screen.getByTestId('navigation').textContent).toBe('accountsIncome');
  });

  it.each(['accountsCanView', 'tasksCanView'] as const)('discards the hidden billing queue when %s is revoked while viewing a client', async (permission) => {
    vi.spyOn(apiService, 'getClient').mockResolvedValue({ id: 42 } as Awaited<ReturnType<typeof apiService.getClient>>);
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    fireEvent.change(await screen.findByLabelText('billing queue state'), { target: { value: 'selected task' } });
    fireEvent.click(screen.getByRole('button', { name: 'open billing client' }));
    await screen.findByRole('button', { name: 'back from client' });
    permissionsState[permission] = false;
    view.rerender(<App />);
    expect(screen.queryByLabelText('billing queue state')).toBeNull();
    permissionsState[permission] = true;
    view.rerender(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'back from client' }));
    expect((await screen.findByLabelText('billing queue state') as HTMLInputElement).value).toBe('');
  });

  it('does not open an organization from billing without access', async () => {
    const getOrganization = vi.spyOn(apiService, 'getLegalEntity');
    getOrganization.mockClear();
    permissionsState.legalEntitiesCanView = false;
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    fireEvent.click(await screen.findByRole('button', { name: 'open billing organization' }));
    expect(getOrganization).not.toHaveBeenCalled();
    expect(screen.queryByTestId('legal-entities-view')).toBeNull();
  });

  it('closes the billing organization on revoked access and does not reopen it on restoration', async () => {
    vi.spyOn(apiService, 'getLegalEntity').mockResolvedValue({ id: 37 } as Awaited<ReturnType<typeof apiService.getLegalEntity>>);
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    fireEvent.click(await screen.findByRole('button', { name: 'open billing organization' }));
    await screen.findByTestId('legal-entities-view');
    permissionsState.legalEntitiesCanView = false;
    view.rerender(<App />);
    await waitFor(() => expect(screen.queryByTestId('legal-entities-view')).toBeNull());
    permissionsState.legalEntitiesCanView = true;
    view.rerender(<App />);
    expect(screen.queryByTestId('legal-entities-view')).toBeNull();
    expect(screen.getByLabelText('billing queue state')).toBeTruthy();
  });

  it('does not offer or retain billing analysis when task viewing is revoked', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    expect(await screen.findByText('accounting billing queue')).toBeTruthy();
    permissionsState.tasksCanView = false;
    view.rerender(<App />);
    await waitFor(() => expect(screen.queryByText('accounting billing queue')).toBeNull());
    expect(screen.queryByRole('button', { name: 'open billing analysis' })).toBeNull();
    expect(screen.getByTestId('accounts-view').closest('[hidden]')).toBeNull();
  });

  it('allows viewing the accounting queue without granting invoice creation', async () => {
    permissionsState.accountsCanCreate = false;
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    expect(await screen.findByText('accounting billing queue')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'prepare billing invoice' })).toBeNull();
  });

  it('hides the accounting queue when access to accounts is revoked', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountsIncome');
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open billing analysis' }));
    expect(await screen.findByText('accounting billing queue')).toBeTruthy();
    permissionsState.accountsCanView = false;
    view.rerender(<App />);
    await waitFor(() => expect(screen.queryByText('accounting billing queue')).toBeNull());
    expect(screen.queryByRole('button', { name: 'open billing analysis' })).toBeNull();
  });

  it('restores the signed-in employee tab after authentication without using the shared legacy key', async () => {
    window.history.replaceState({}, '', '/');
    window.localStorage.setItem(LAST_TAB_STORAGE_KEY, 'payments');
    window.localStorage.setItem(userLastTabKey, 'reports');
    authState.loading = true;
    const view = render(<App />);
    authState.loading = false;
    view.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('reports'));
    expect(window.localStorage.getItem(LAST_TAB_STORAGE_KEY)).toBe('payments');
    expect(window.localStorage.getItem(userLastTabKey)).toBe('reports');
  });

  it('switches personal tabs A to B and back without overwriting the other employee', async () => {
    window.history.replaceState({}, '', '/');
    window.localStorage.setItem(userLastTabKey, 'reports');
    window.localStorage.setItem(`${LAST_TAB_STORAGE_KEY}.2`, 'calendar');
    const view = render(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('reports'));
    authState.userId = 2;
    view.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('calendar'));
    expect(window.localStorage.getItem(`${LAST_TAB_STORAGE_KEY}.2`)).toBe('calendar');
    expect(window.localStorage.getItem(userLastTabKey)).toBe('reports');
    authState.userId = 1;
    view.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('reports'));
    expect(window.localStorage.getItem(`${LAST_TAB_STORAGE_KEY}.2`)).toBe('calendar');
  });

  it('clears a previous employee client detail when switching account', async () => {
    window.history.replaceState({}, '', '/clients/42');
    window.localStorage.setItem(`${LAST_TAB_STORAGE_KEY}.2`, 'calendar');
    const view = render(<App />);
    expect(await screen.findByTestId('client-detail')).toBeTruthy();
    authState.userId = 2;
    view.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('calendar'));
    expect(screen.queryByTestId('client-detail')).toBeNull();
    expect(window.location.pathname).not.toContain('/clients/42');
  });

  it('does not carry the previous employee request query into the next account', async () => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7&summary=private-sales');
    window.localStorage.setItem(`${LAST_TAB_STORAGE_KEY}.2`, 'requests');
    const view = render(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('requests'));
    authState.userId = 2;
    view.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).toBe('requests'));
    await waitFor(() => expect(new URL(window.location.href).searchParams.has('requestId')).toBe(false));
    expect(new URL(window.location.href).searchParams.has('summary')).toBe(false);
    await waitFor(() => expect(new URL(window.location.href).searchParams.get('ppTab')).toBe('requests'));
  });

  it('preserves the requests section and request link across a refresh', async () => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7');
    const view = render(<App />);
    await screen.findByTestId('requests-view');
    await waitFor(() => expect(new URL(window.location.href).searchParams.get('ppTab')).toBe('requests'));
    expect(new URL(window.location.href).searchParams.get('requestId')).toBe('7');
    view.unmount();
    render(<App />);
    expect(await screen.findByTestId('requests-view')).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get('requestId')).toBe('7');
  });

  it('opens the legal entity from a direct task link', async () => {
    window.history.replaceState({}, '', '/?ppTab=legalEntities&ppLegalEntityId=42');
    render(<App />);
    expect((await screen.findByTestId('legal-entities-view')).textContent).toContain('legal entity 42');
  });

  it('does not open a direct legal entity link without section access', async () => {
    permissionsState.legalEntitiesCanView = false;
    window.history.replaceState({}, '', '/?ppTab=legalEntities&ppLegalEntityId=42');
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('navigation').textContent).not.toBe('legalEntities'));
    expect(screen.queryByTestId('legal-entities-view')).toBeNull();
    expect(screen.queryByText('legal entity 42')).toBeNull();
  });

  it('returns to calendar after opening a client from calendar', async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open calendar client' }));

    expect(await screen.findByTestId('client-detail')).toBeTruthy();
    expect(screen.getByText('client 42')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'back from client' }));

    await waitFor(() => {
      expect(screen.queryByTestId('client-detail')).toBeNull();
      expect(screen.queryByTestId('clients-view')).toBeNull();
      expect(screen.getByTestId('calendar-view')).toBeTruthy();
    });
  });

  it('opens the organization card from case finance instead of leaving the active button without an action', async () => {
    window.history.replaceState({}, '', '/cases/164');
    vi.spyOn(apiService, 'getLegalEntity').mockResolvedValue({ id: 37 } as Awaited<ReturnType<typeof apiService.getLegalEntity>>);

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open legal entity finance' }));

    expect((await screen.findByTestId('legal-entities-view')).textContent).toContain('legal entity 37');
    expect(apiService.getLegalEntity).toHaveBeenCalledWith(37);
  });

  it('returns from a created work order invoice to the work order tab', async () => {
    permissionsState.paymentsCanView = false;
    permissionsState.actsCanCreate = false;
    window.history.replaceState({}, '', '/cases/15?ppCaseTab=workOrder');
    const view = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open work order invoice' }));
    expect((await screen.findByTestId('accounts-view')).textContent).toContain('invoice 471');
    fireEvent.click(screen.getByRole('button', { name: 'back from invoice 471' }));
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 15');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'workOrder' }));
    expect(JSON.parse(screen.getByTestId('case-document-access').textContent!)).toEqual({
      canViewFinance: false, documentCreation: { invoice: true, act: false, contract: true },
    });
    permissionsState.accountsCanView = false;
    permissionsState.actsCanCreate = true;
    view.rerender(<App />);
    expect(screen.queryByRole('button', { name: 'open work order invoice' })).toBeNull();
    expect(JSON.parse(screen.getByTestId('case-document-access').textContent!)).toEqual({
      canViewFinance: false, documentCreation: { invoice: false, act: true, contract: true },
    });
  });

  it('uses the existing case task navigation with a clean route instead of carrying request parameters', async () => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7&summary=private-sales');
    const replaceRoute = vi.spyOn(window.history, 'replaceState');
    render(<App />);

    expect(await screen.findByText('request actor 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'open existing case tasks' }));

    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 91');
    expect(replaceRoute).toHaveBeenCalledWith({}, document.title, '/cases/91?ppCaseTab=tasks');
    expect(window.location.pathname).toBe('/cases/91');
    expect(window.location.search).not.toContain('requestId');
    expect(window.location.search).not.toContain('private-sales');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'tasks' }));
    expect(window.sessionStorage.getItem('pp.case-detail.91.view.v1')).toBeNull();
    replaceRoute.mockRestore();
  });

  it.each(['casesCanView', 'tasksCanView'] as const)('does not grant request case navigation without %s', async (permission) => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7');
    permissionsState[permission] = false;
    render(<App />);

    const openCase = await screen.findByRole('button', { name: 'open existing case tasks' });
    expect((openCase as HTMLButtonElement).disabled).toBe(true);
    if (permission === 'casesCanView') {
      expect(screen.getByRole('button', { name: 'open result case' })).toHaveProperty('disabled', true);
    }
    fireEvent.click(openCase);

    expect(screen.queryByTestId('case-detail')).toBeNull();
    expect(window.location.search).toContain('requestId=7');
    expect(window.sessionStorage.getItem('pp.case-detail.91.view.v1')).toBeNull();
  });

  it.each([false, true])('opens the result case without task rights and checks the request permission on return (revoked=%s)', async revoked => {
    permissionsState.tasksCanView = false;
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7&summary=private-sales');
    const view = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open result case' }));

    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 92');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'overview' }));
    expect(window.location.pathname).toBe('/cases/92');
    expect(window.location.search).not.toMatch(/requestId|summary|private-search/);
    if (revoked) {
      permissionsState.requestsCanView = false;
      view.rerender(<App />);
      fireEvent.click(screen.getByRole('button', { name: 'back from case' }));
      expect(screen.queryByTestId('requests-view')).toBeNull();
      expect(window.location.search).not.toContain('requestId');
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'К заявке' }));
      expect(await screen.findByText('open request 7')).toBeTruthy();
      expect(JSON.parse(screen.getByTestId('request-position').textContent ?? 'null')).toMatchObject({
        filters: { q: 'private-search', source: 'Max', closed: true, page: 2 }, view: 'board', stagePages: { 2: 3 },
      });
      expect(window.location.search).not.toMatch(/summary|private-search/);
    }
  });

  it.each([false, true])('case navigation: carries the document deep-link through authentication loading=%s', async loading => {
    window.history.replaceState({}, '', '/cases/15?ppCaseTab=documents&ppCaseDocument=72');
    window.sessionStorage.setItem('pp.case-detail.15.view.v1', JSON.stringify({ activeTab: 'conversation' }));
    authState.loading = loading;
    const view = render(<App />);
    if (loading) {
      expect(screen.queryByTestId('case-detail')).toBeNull();
      authState.loading = false;
      view.rerender(<App />);
    }
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 15');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'documents', documentId: 72 }));
    expect(window.sessionStorage.getItem('pp.case-detail.15.view.v1')).toBe(JSON.stringify({ activeTab: 'conversation' }));
  });

  it('case navigation: clears an earlier case target when the signed-in employee changes', async () => {
    window.history.replaceState({}, '', '/cases/15?ppCaseTab=documents');
    window.localStorage.setItem(`${LAST_TAB_STORAGE_KEY}.2`, 'requests');
    const view = render(<App />);
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 15');
    authState.userId = 2;
    view.rerender(<App />);
    expect(await screen.findByText('request actor 2')).toBeTruthy();
    expect(screen.queryByTestId('case-detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open existing case tasks' }));
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 91');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'tasks' }));
  });

  it('case navigation: a late completion keeps a newer request for the same case', async () => {
    window.history.replaceState({}, '', '/?ppTab=reports');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open report document' }));
    await screen.findByTestId('case-detail');
    const first = caseNavigationTestState.current!;
    fireEvent.click(screen.getByRole('button', { name: 'back from case' }));
    fireEvent.click(await screen.findByRole('button', { name: 'open report document' }));
    await screen.findByTestId('case-detail');
    const second = caseNavigationTestState.current!;
    expect(second.navigation).not.toBe(first.navigation);
    act(() => first.apply(first.navigation));
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'documents' }));
    act(() => second.apply(second.navigation));
    expect(screen.getByTestId('case-navigation').textContent).toBe('');
  });

  it('returns to notifications after saving a task opened from notifications', async () => {
    window.history.replaceState({}, '', '/notifications');

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open notification task' }));

    expect(await screen.findByTestId('task-journal')).toBeTruthy();
    expect(screen.getByText('task 101')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'save task' }));

    await waitFor(() => {
      expect(screen.queryByTestId('task-journal')).toBeNull();
      expect(screen.getByTestId('notification-center')).toBeTruthy();
    });
  });

  it('opens an invoice from the client card even when notifications were the last saved tab', async () => {
    window.history.replaceState({}, '', '/clients/42');
    window.localStorage.setItem(userLastTabKey, 'notifications');

    render(<App />);

    expect(await screen.findByTestId('client-detail')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'open client invoice' }));

    await waitFor(() => {
      expect(screen.queryByTestId('notification-center')).toBeNull();
      expect(screen.getByTestId('accounts-view').textContent).toBe('invoice 528');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/invoices/528');
      expect(window.localStorage.getItem(userLastTabKey)).toBe('accounts');
    });
  });

  it('starts the mandatory notification queue only after current role permissions have loaded', async () => {
    permissionsState.loaded = false;
    const rendered = render(<App />);
    expect(screen.queryByTestId('forced-notification-queue')).toBeNull();
    permissionsState.loaded = true;
    rendered.rerender(<App />);
    await waitFor(() => expect(screen.getByTestId('forced-notification-queue')).toBeTruthy());
    permissionsState.loaded = false;
    rendered.rerender(<App />);
    expect(screen.queryByTestId('forced-notification-queue')).toBeNull();
  });
  it('keeps a routed invoice page while role permissions are loading', async () => {
    window.history.replaceState({}, '', '/invoices/528');
    window.localStorage.setItem(userLastTabKey, 'notifications');
    permissionsState.loaded = false;

    const rendered = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('accounts');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/invoices/528');
      expect(window.localStorage.getItem(userLastTabKey)).toBe('notifications');
    });

    permissionsState.loaded = true;
    rendered.rerender(<App />);

    await waitFor(() => {
      expect(screen.queryByTestId('notification-center')).toBeNull();
      expect(screen.getByTestId('accounts-view').textContent).toBe('invoice 528');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/invoices/528');
      expect(window.localStorage.getItem(userLastTabKey)).toBe('accounts');
    });
  });

  it('opens report drill-down targets and returns from report task', async () => {
    window.history.replaceState({}, '', '/?ppTab=reports');

    const firstRender = render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open report document' }));

    expect(await screen.findByTestId('case-detail')).toBeTruthy();
    expect(screen.getByText('case 77')).toBeTruthy();
    expect(screen.getByText('{"activeTab":"documents"}')).toBeTruthy();

    firstRender.unmount();
    window.history.replaceState({}, '', '/?ppTab=reports');
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open report task' }));

    expect(await screen.findByTestId('task-journal')).toBeTruthy();
    expect(screen.getByText('task 202')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'save task' }));

    await waitFor(() => {
      expect(screen.queryByTestId('task-journal')).toBeNull();
      expect(screen.getByTestId('reports-view')).toBeTruthy();
    });
  });

  it('does not overwrite a deep-linked user page with notifications while auth is loading', async () => {
    window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');
    window.localStorage.setItem(userLastTabKey, 'notifications');
    authState.loading = true;

    const rendered = render(<App />);

    await waitFor(() => {
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=userDetail&userId=10');
      expect(window.localStorage.getItem(userLastTabKey)).toBe('notifications');
    });

    authState.loading = false;
    rendered.rerender(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('userDetail');
      expect(screen.getByTestId('user-detail').textContent).toContain('user 10');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=userDetail&userId=10');
    });

    expect(window.localStorage.getItem(userLastTabKey)).toBe('userDetail');
  });

  it('does not restore notifications as the last working tab on plain refresh', async () => {
    window.history.replaceState({}, '', '/');
    window.localStorage.setItem(userLastTabKey, 'notifications');

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('calendar');
      expect(screen.getByTestId('calendar-view')).toBeTruthy();
    });

    expect(window.localStorage.getItem(userLastTabKey)).toBe('calendar');
  });

  it('keeps calendar in the route so F5 returns to calendar without stored state', async () => {
    window.history.replaceState({}, '', '/');

    const rendered = render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('calendar');
      expect(screen.getByTestId('calendar-view')).toBeTruthy();
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=calendar');
    });

    rendered.unmount();
    window.localStorage.clear();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('calendar');
      expect(screen.getByTestId('calendar-view')).toBeTruthy();
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=calendar');
    });
  });

  it('allows the user card to render contractor payment links without leaving the card', async () => {
    window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');

    render(<App />);

    expect(await screen.findByTestId('user-detail')).toBeTruthy();
    expect(screen.getByTestId('user-payment-link-access').textContent).toBe('true');
    expect(screen.getByTestId('navigation').textContent).toBe('userDetail');
    expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=userDetail&userId=10');
  });

  it('returns to the employee contractor balance after completing a payment opened from the user card', async () => {
    window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');

    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'open employee payment' }));

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('paymentsExpense');
      expect(screen.getByTestId('payments-view').textContent).toContain('payment 2069');
    });

    fireEvent.click(screen.getByRole('button', { name: 'finish employee payment' }));

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('userDetail');
      expect(screen.getByTestId('user-detail').textContent).toContain('user 10');
      expect(screen.getByTestId('user-detail-section').textContent).toBe('contractorBalance');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=userDetail&userId=10');
    });
  });

  it('passes accounting filters to the contract journal and preserves them when opening a contract', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open filtered contracts' }));
    const filters = JSON.stringify({ from: '2026-06-01', to: '2026-06-30', status: 'Concluded' });
    expect((await screen.findByTestId('contract-journal-filters')).textContent).toBe(filters);
    fireEvent.click(screen.getByRole('button', { name: 'open contract from journal' }));
    expect(await screen.findByTestId('contract-detail')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'back from contract' }));
    expect((await screen.findByTestId('contract-journal-filters')).textContent).toBe(filters);
    expect(screen.getByTestId('contract-journal-page').textContent).toBe('2 Договор');
    fireEvent.click(screen.getByRole('button', { name: 'back from contract journal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'open filtered contracts' }));
    await screen.findByTestId('contract-journal-filters');
    expect(screen.queryByTestId('contract-journal-page')).toBeNull();
  });

  it('opens an invoice journal with the accounting period and returns to the overview', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open filtered expense invoices' }));
    expect((await screen.findByTestId('invoice-journal-period')).textContent).toBe('2026-06-01 2026-06-30');
    expect(screen.getByTestId('invoice-journal-workflow').textContent).toBe('OnApproval');
    expect(screen.getByTestId('navigation').textContent).toBe('accountsExpense');
    fireEvent.click(screen.getByRole('button', { name: 'open payment from invoice journal' }));
    expect((await screen.findByTestId('payments-view')).textContent).toContain('payment 208');
    fireEvent.click(screen.getByRole('button', { name: 'finish employee payment' }));
    expect(JSON.parse((await screen.findByTestId('invoice-journal-position')).textContent ?? '')).toMatchObject({
      period: { mode: 'custom', from: '2026-06-10', to: '2026-06-25' },
      statusFilter: 'partial', search: 'Счёт поставщика', page: 2,
    });
    fireEvent.click(screen.getByRole('button', { name: 'back to accounting overview' }));
    expect(await screen.findByRole('button', { name: 'open filtered expense invoices' })).toBeTruthy();
    expect(screen.queryByTestId('invoice-journal-period')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open filtered expense invoices' }));
    expect(await screen.findByTestId('invoice-journal-workflow')).toBeTruthy();
    expect(screen.queryByTestId('invoice-journal-position')).toBeNull();
  });

  it('restores the accounting period and expanded debtor page after opening a receivable invoice', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'set accounting debt view' }));
    const accountingState = screen.getByTestId('accounting-overview-state').textContent;
    expect(JSON.parse(accountingState ?? '')).toMatchObject({
      selection: { from: '2026-11-01', to: '2026-11-14' },
      debtorPage: 2, debtorDocuments: { 'client:8': 3 }, expandedDebtDocuments: { Income: ['client:8'] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'open receivable invoice' }));
    const back = await screen.findByRole('button', { name: 'back from invoice 802' });
    expect(window.location.pathname).toBe('/invoices/802');
    expect(screen.queryByTestId('accounting-overview-state')).toBeNull();
    fireEvent.click(back);
    expect((await screen.findByTestId('accounting-overview-state')).textContent).toBe(accountingState);
    expect(new URL(window.location.href).searchParams.get('ppTab')).toBe('accountingOverview');
  });

  it('returns from an outgoing payment to the same supplier selection in the accounting overview', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open supplier payment' }));
    expect((await screen.findByTestId('payments-view')).textContent).toContain('payment 208');
    expect(screen.getByTestId('navigation').textContent).toBe('paymentsExpense');
    expect(screen.queryByTestId('accounting-overview-state')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'finish employee payment' }));
    expect(JSON.parse((await screen.findByTestId('accounting-overview-state')).textContent ?? '')).toMatchObject({
      selection: { from: '2026-11-01', to: '2026-11-14' },
      supplierPage: 2, supplierDocuments: { 'entity:12': 3 }, expandedDebtDocuments: { Expense: ['entity:12'] },
      returnToSupplierGroup: 'entity:12',
    });
    expect(new URL(window.location.href).searchParams.get('ppTab')).toBe('accountingOverview');
  });

  it('opens the act journal with the accounting period and document status and returns to the overview', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open filtered acts' }));
    expect((await screen.findByTestId('act-journal-period')).textContent).toBe('2026-06-01 2026-06-30 Signed');
    expect(screen.queryByTestId('act-journal-position')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open act from filtered journal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from act 201' }));
    expect(JSON.parse((await screen.findByTestId('act-journal-position')).textContent ?? '')).toEqual({
      period: { mode: 'custom', from: '2026-06-10', to: '2026-06-25' },
      statusFilter: 'all', typeFilter: 'Income', workflowStatusFilter: 'all',
      search: 'Акт клиента', sortState: { key: 'number', direction: 'asc' }, page: 3,
    });
    fireEvent.click(screen.getByRole('button', { name: 'back from act journal' }));
    expect(await screen.findByRole('button', { name: 'open filtered acts' })).toBeTruthy();
    expect(screen.queryByTestId('act-journal-period')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open filtered acts' }));
    expect((await screen.findByTestId('act-journal-period')).textContent).toBe('2026-06-01 2026-06-30 Signed');
    expect(screen.queryByTestId('act-journal-position')).toBeNull();
  });

  it('opens the source money journal with the accounting period and returns to the overview', async () => {
    window.history.replaceState({}, '', '/?ppTab=accountingOverview');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open filtered cash journal' }));
    expect((await screen.findByTestId('money-view')).textContent).toContain('Cash 2026-06-01 2026-06-30');
    expect(screen.getByTestId('navigation').textContent).toBe('moneyCash');
    fireEvent.click(screen.getByRole('button', { name: 'open invoice from money journal' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from invoice 802' }));
    expect(JSON.parse((await screen.findByTestId('money-journal-position')).textContent ?? '')).toMatchObject({
      from: '2026-06-04', to: '2026-06-20', page: 3, search: 'Платёж',
    });
    fireEvent.click(screen.getByRole('button', { name: 'back from money journal' }));
    expect(await screen.findByRole('button', { name: 'open filtered cash journal' })).toBeTruthy();
    expect(screen.queryByTestId('money-view')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'open filtered cash journal' }));
    expect(await screen.findByTestId('money-view')).toBeTruthy();
    expect(screen.queryByTestId('money-journal-position')).toBeNull();
  });

  it('returns from an organization to the mounted contract and closes the organization on access loss', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    const view = render(<App />);
    const contract = await screen.findByTestId('contract-detail');
    fireEvent.click(screen.getByRole('button', { name: 'open contract organization' }));
    expect((await screen.findByTestId('legal-entities-view')).textContent).toContain('legal entity 42');
    expect(screen.queryByRole('button', { name: 'back from contract' })).toBeNull();
    expect(window.location.pathname).toBe('/contracts/77');
    fireEvent.click(screen.getByRole('button', { name: 'close organization' }));
    expect(screen.getByTestId('contract-detail')).toBe(contract);
    fireEvent.click(screen.getByRole('button', { name: 'open contract organization' }));
    permissionsState.legalEntitiesCanView = false;
    view.rerender(<App />);
    expect(screen.queryByTestId('legal-entities-view')).toBeNull();
    expect(screen.getByRole('button', { name: 'back from contract' })).toBeTruthy();
    permissionsState.legalEntitiesCanView = true;
    view.rerender(<App />);
    expect(screen.queryByTestId('legal-entities-view')).toBeNull();
  });

  it('restores contract parties on return from their client and clears the position on the next overview visit', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open client from contract parties' }));
    expect((await screen.findByTestId('client-detail')).textContent).toContain('client 10');
    fireEvent.click(screen.getByRole('button', { name: 'back from client' }));
    expect(await screen.findByText('restore contract parties parties')).toBeTruthy();
    expect(window.location.pathname).toBe('/contracts/77');

    fireEvent.click(screen.getByRole('button', { name: 'open client from contract overview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from client' }));
    expect(await screen.findByTestId('contract-detail')).toBeTruthy();
    expect(screen.queryByText('restore contract parties parties')).toBeNull();
  });

  it('opens a payment from a contract and returns to the same contract', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open contract payment' }));
    expect((await screen.findByTestId('payments-view')).textContent).toContain('payment 146');
    expect(screen.getByTestId('navigation').textContent).toBe('paymentsIncome');

    fireEvent.click(screen.getByRole('button', { name: 'finish employee payment' }));
    expect((await screen.findByTestId('contract-detail')).textContent).toContain('contract 77');
    expect(screen.getByText('Income page 2')).toBeTruthy();
    expect(window.location.pathname).toBe('/contracts/77');
  });

  it('returns from an act to the previous contract document list', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open contract act' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from act 201' }));
    expect(await screen.findByText('acts clients page 2')).toBeTruthy();
    expect(window.location.pathname).toBe('/contracts/77');
  });

  it('returns from an invoice to the previous contract document list', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open contract invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from invoice 87' }));
    expect(await screen.findByText('invoices contract page 3')).toBeTruthy();
    expect(window.location.pathname).toBe('/contracts/77');
  });

  it('keeps the chronology destination through invoice navigation', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open chronology invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'back from invoice 87' }));
    expect(await screen.findByText('return to chronology')).toBeTruthy();
    expect(window.location.pathname).toBe('/contracts/77');
  });

  it('opens the documents tab of a case from the contract and returns to the contract', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open contract case documents' }));
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 42');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'documents' }));
    fireEvent.click(screen.getByRole('button', { name: 'К документам договора' }));
    expect((await screen.findByTestId('contract-detail')).textContent).toContain('contract 77');
    expect(await screen.findByText('restore contract case 42 page 2')).toBeTruthy();
  });

  it('returns from a task opened in the contract to its task list position', async () => {
    window.history.replaceState({}, '', '/contracts/77');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open task from contract' }));
    expect((await screen.findByTestId('task-journal')).textContent).toContain('task 91');
    fireEvent.click(screen.getByRole('button', { name: 'save task' }));
    expect((await screen.findByTestId('contract-detail')).textContent).toContain('contract 77');
    expect(await screen.findByText('restore contract task 91 page 2')).toBeTruthy();
  });

  it('returns to the case conversation position after opening a task from a message title', async () => {
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open task from case conversation' }));
    expect(await screen.findByText('task 91')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'save task' }));
    expect(await screen.findByText('case 164')).toBeTruthy();
    expect(caseNavigationTestState.current?.navigation).toEqual({
      tab: 'conversation', conversationPosition: {
        source: 'all', messageId: 17, pageCount: 2, filters: { search: 'Сверка' },
        searchDraft: { searchInput: 'Черновик поиска', taskNumber: '', fromDate: '', toDate: '' },
      },
    });
  });

  it('clears stale settings section when opening the profile page', async () => {
    window.history.replaceState({}, '', '/?settingsSection=notifications&ppTab=profile');
    window.localStorage.setItem(userLastTabKey, 'notifications');

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('profile');
      expect(screen.getByTestId('profile-page')).toBeTruthy();
      expect(`${window.location.pathname}${window.location.search}`).toBe('/?ppTab=profile');
    });

    expect(window.localStorage.getItem(userLastTabKey)).toBe('profile');
  });

  it('opens notifications and clears a forbidden last tab after role permissions change', async () => {
    window.history.replaceState({}, '', '/');
    window.localStorage.setItem(userLastTabKey, 'payments');
    permissionsState.paymentsCanView = false;

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('navigation').textContent).toBe('notifications');
      expect(screen.getByTestId('notification-center')).toBeTruthy();
      expect(`${window.location.pathname}${window.location.search}`).toBe('/notifications');
    });

    expect(window.localStorage.getItem(userLastTabKey)).toBeNull();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('case disk admission: case export=%s and disk create=%s reach the normal case entry', async (canExport, canCreate) => {
    permissionsState.casesCanExport = canExport;
    permissionsState.yandexCanCreate = canCreate;
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    expect((await screen.findByTestId('case-disk-admission')).textContent).toBe(canExport && canCreate ? 'allowed' : 'denied');
  });


  it('case reconnect: requests a fresh case without changing the semantic access identity', async () => {
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    const refreshBefore = screen.getByTestId('case-refresh-key').textContent;
    fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', reason: 'reconnected' } }));
    await waitFor(() => expect(screen.getByTestId('case-refresh-key').textContent).not.toBe(refreshBefore));
    expect(screen.getByTestId('case-access-key').textContent).toBe(previous);
  });

  it.each(['clients', 'legalEntities', 'audit', 'yandexDisk'] as const)('case source admission baseline: %s changes invalidate the active case context', async section => {
    window.history.replaceState({}, '', '/cases/164');
    const view = render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    if (section === 'clients') permissionsState.clientsCanView = false;
    if (section === 'legalEntities') permissionsState.legalEntitiesCanView = false;
    if (section === 'audit') permissionsState.auditCanView = false;
    if (section === 'yandexDisk') permissionsState.yandexViewScope = 'own';
    view.rerender(<App />);
    expect(screen.getByTestId('case-access-key').textContent).not.toBe(previous);
  });

});
