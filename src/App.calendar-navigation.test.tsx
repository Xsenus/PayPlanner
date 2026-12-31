import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import type { MenuUnreadSection } from './services/api';
import type { ContractorBalancePeriod } from './services/authService';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import App from './App';
import { LAST_TAB_STORAGE_KEY } from './appRouting';
const userLastTabKey = `${LAST_TAB_STORAGE_KEY}.1`;
import { apiService } from './services/api';
import { USER_NOTIFICATIONS_EVENT } from './utils/userNotifications';
import type { CaseDetailNavigation } from './components/Cases/CaseDetailPage';
import type { CaseConversationPosition } from './components/Cases/CaseTaskConversation';
import { documentCopyTestSession } from './test/documentCopySession';

const caseNavigationTestState = vi.hoisted(() => ({
  current: null as { navigation: CaseDetailNavigation; apply: (navigation: CaseDetailNavigation) => void } | null,
}));

const reopenUnreadRegister = vi.hoisted(() => vi.fn<() => boolean>());

const permissionsState = vi.hoisted(() => ({
  paymentsCanView: true,
  paymentsCanExport: true,
  actsCanView: true,
  contractsViewScope: 'all' as 'all' | 'own',
  casesCanView: true,
  casesCanExport: true,
  clientsCanView: true,
  auditCanView: true,
  yandexViewScope: 'all' as 'all' | 'own',
  yandexCanCreate: true,
  tasksCanView: true,
  calendarCanView: true,
  accountsCanCreate: true,
  accountsCanView: true,
  legalEntitiesCanView: true,
  loaded: true,
  refreshing: false,
}));

const authState = vi.hoisted(() => ({
  loading: false,
  userId: 1,
  companyIds: [1, 2],
}));

vi.mock('./contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({
    user: authState.loading ? null : {
      id: authState.userId,
      companyIds: authState.companyIds,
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
        calendar: { ...currentSection, canView: permissionsState.loaded && permissionsState.calendarCanView, canViewAnalytics: permissionsState.loaded },
        tasks: { ...currentSection, canView: permissionsState.loaded && permissionsState.tasksCanView },
        notes: currentSection,
        reports: currentSection,
        calculator: currentSection,
        legalEntities: { ...currentSection, canView: permissionsState.loaded && permissionsState.legalEntitiesCanView },
        clients: { ...currentSection, canView: permissionsState.loaded && permissionsState.clientsCanView },
        cases: { ...currentSection, canView: permissionsState.loaded && permissionsState.casesCanView, canExport: permissionsState.loaded && permissionsState.casesCanExport },
        requests: currentSection,
        accounts: { ...currentSection, canView: permissionsState.loaded && permissionsState.accountsCanView, canCreate: permissionsState.loaded && permissionsState.accountsCanCreate },
        acts: { ...currentSection, canView: permissionsState.loaded && permissionsState.actsCanView },
        payments: { ...currentSection, canView: permissionsState.loaded && permissionsState.paymentsCanView, canExport: permissionsState.loaded && permissionsState.paymentsCanExport },
        contracts: { ...currentSection, viewScope: permissionsState.contractsViewScope },
        dictionaries: currentSection,
        roles: currentSection,
        audit: { ...currentSection, canView: permissionsState.loaded && permissionsState.auditCanView },
        integrations: currentSection,
        yandexDisk: { ...currentSection, canCreate: permissionsState.loaded && permissionsState.yandexCanCreate, viewScope: permissionsState.yandexViewScope },
        s3Storage: currentSection,
      };
    },
    useRolePermissionsLoaded: () => permissionsState.loaded && !permissionsState.refreshing,
  };
});

vi.mock('./components/Navigation/Navigation', () => ({
  default: ({ activeTab, onTabChange, onOpenUnreadRecord }: {
    activeTab: string;
    onTabChange: (tab: string) => void;
    onOpenUnreadRecord?: (section: MenuUnreadSection, id: number, reopen: () => boolean) => void;
  }) => (
    <>
      <nav data-testid="navigation">{activeTab}</nav>
      {['reports', 'tasks', 'calendar', 'requests'].map(tab => (
        <button key={tab} type="button" onClick={() => onTabChange(tab)}>menu {tab}</button>
      ))}
      <button type="button" onClick={() => onOpenUnreadRecord?.('tasks', 101, reopenUnreadRegister)}>open unread task</button>
      <button type="button" onClick={() => onOpenUnreadRecord?.('invoices', 528, reopenUnreadRegister)}>open unread invoice</button>
    </>
  ),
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

vi.mock('./components/Money/PendingBankImports', () => ({
  PendingBankImports: ({ deferred }: { deferred: boolean }) => (
    <section data-testid="bank-import-queue">{deferred ? 'waiting' : 'ready'}</section>
  ),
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
    openRouteTaskChat,
    routeTaskChatMessageId,
    onRouteTaskChange,
    billingAnalysisMode,
    onCreateInvoiceDraft,
    onOpenLegalEntity,
    onOpenClient,
    onOpenCase,
  }: {
    routeTaskId?: number | null;
    openRouteTaskChat?: boolean;
    routeTaskChatMessageId?: number;
    onRouteTaskChange?: (taskId: number | null) => void;
    billingAnalysisMode?: boolean;
    onCreateInvoiceDraft?: (draft: unknown) => void;
    onOpenLegalEntity?: (id: number) => void;
    onOpenClient?: (id: number, caseId?: number) => void;
    onOpenCase?: (id: number, clientId?: number) => void;
  }) => (
    <section data-testid="task-journal">
      <span>task {routeTaskId}</span>
      {openRouteTaskChat && <span>chat message {routeTaskChatMessageId}</span>}
      {routeTaskId && <button type="button" onClick={() => onRouteTaskChange?.(92)}>open another task</button>}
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
    canExportPayments,
    onOpenTask,
    onOpenTaskChat,
    canViewFinance,
    canViewInvoices,
    canCreateInvoices,
    canSendToYandexDisk,
    onOpenFinance,
    onBack,
    backLabel,
  }: {
    caseId: number;
    navigation?: CaseDetailNavigation;
    onNavigationApplied?: (navigation: CaseDetailNavigation) => void;
    caseAccessKey?: string;
    caseRefreshKey?: number;
    canExportPayments?: boolean;
    onOpenTask?: (taskId: number, position?: CaseConversationPosition) => void;
    onOpenTaskChat?: (taskId: number, position: CaseConversationPosition) => void;
    canViewFinance?: boolean;
    canViewInvoices?: boolean;
    canCreateInvoices?: boolean;
    canSendToYandexDisk?: boolean;
    onOpenFinance?: (caseItem: { id: number; clientId: number | null; legalEntityId: number | null }) => void;
    onBack?: () => void;
    backLabel?: string;
  }) => {
    caseNavigationTestState.current = navigation && onNavigationApplied ? { navigation, apply: onNavigationApplied } : null;
    const position: CaseConversationPosition = {
      source: 'all', messageId: 17, pageCount: 2, filters: { search: 'Сверка' },
      searchDraft: { searchInput: 'Черновик поиска', taskNumber: '', fromDate: '', toDate: '' },
    };
    return (
    <section data-testid="case-detail">
      <span>case {caseId}</span>
      <span data-testid="case-access-key">{caseAccessKey}</span>
      <span data-testid="case-refresh-key">{caseRefreshKey}</span>
      <span data-testid="case-payment-export">{String(canExportPayments)}</span>
      <span data-testid="case-invoice-rights">{JSON.stringify({ canViewFinance, canViewInvoices, canCreateInvoices })}</span>
      <span data-testid="case-disk-admission">{canSendToYandexDisk ? 'allowed' : 'denied'}</span>
      <span data-testid="case-navigation">{navigation ? JSON.stringify({ activeTab: navigation.tab,
        ...(navigation.courtOverview ? { courtOverview: true } : {}) }) : ''}</span>
      <button type="button" onClick={onBack}>{backLabel ?? 'back from case'}</button>
      {onOpenTask && <button type="button" onClick={() => onOpenTask(91, position)}>case message task</button>}
      {onOpenTaskChat && <button type="button" onClick={() => onOpenTaskChat(91, position)}>case message chat</button>}
      <button type="button" onClick={() => onOpenFinance?.({ id: caseId, clientId: null, legalEntityId: 37 })}>
        open legal entity finance
      </button>
    </section>
    );
  },
}));

vi.mock('./components/Requests/SalesRequestsPage', () => ({
  SalesRequestsPage: ({ currentUserId, onOpenCaseTasks, initialRequestId, onDetailClose }: {
    initialRequestId?: number | null;
    onDetailClose?: () => void;
    currentUserId?: number | null;
    onOpenCaseTasks?: (caseId: number) => void;
  }) => (
    <section data-testid="requests-view">
      <span>request actor {currentUserId}</span>
      <span>linked request {initialRequestId ?? 'none'}</span>
      <button type="button" onClick={onDetailClose}>close linked request</button>
      <button type="button" disabled={!onOpenCaseTasks} onClick={() => onOpenCaseTasks?.(91)}>open existing case tasks</button>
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
  Accounts: ({ routeInvoiceId, onRouteInvoiceChange, onRouteInvoicePageBack, onOpenTaskBilling, initialCreateDraft }: {
    routeInvoiceId?: number | null;
    onRouteInvoiceChange?: (id: number | null) => void;
    onRouteInvoicePageBack?: () => void;
    onOpenTaskBilling?: () => void;
    initialCreateDraft?: { draft: { billingTaskIds?: number[] } } | null;
  }) => (
    <>
      <section data-testid="accounts-view">invoice {routeInvoiceId ?? 'none'}
        {onOpenTaskBilling && <button onClick={onOpenTaskBilling}>open billing analysis</button>}
        {initialCreateDraft && <span>draft tasks {initialCreateDraft.draft.billingTaskIds?.join(',')}</span>}
      </section>
      {routeInvoiceId && <button type="button" onClick={() => {
        onRouteInvoicePageBack?.();
        onRouteInvoiceChange?.(null);
      }}>back from unread invoice</button>}
    </>
  ),
}));

vi.mock('./components/Money/MoneyOperations', () => ({
  MoneyOperations: ({ source, onOpenPayment, initialCashflow }: {
    source: string;
    onOpenPayment: (id: number, type: 'Income' | 'Expense') => void;
    initialCashflow?: boolean;
  }) => (
    <section data-testid="money-return">
      {source} {initialCashflow ? 'cashflow' : 'journal'}
      <button type="button" onClick={() => onOpenPayment(707, 'Income')}>open journal payment</button>
    </section>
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

vi.mock('./components/Users/Users', () => ({
  Users: ({ onEditUser }: { onEditUser: (id: number) => void }) => (
    <>
      <button type="button" onClick={() => onEditUser(10)}>edit employee 10</button>
      <button type="button" onClick={() => onEditUser(11)}>edit employee 11</button>
    </>
  ),
}));

vi.mock('./components/Users/UserDetailPage', () => ({
  UserDetailPage: ({
    userId,
    initialSection,
    initialBalancePeriod,
    onBack,
    canOpenContractorPaymentLinks,
    onOpenContractorPayment,
  }: {
    userId: number | null;
    initialSection?: string;
    initialBalancePeriod?: ContractorBalancePeriod;
    onBack: () => void;
    canOpenContractorPaymentLinks?: boolean;
    onOpenContractorPayment?: (paymentId: number, period?: ContractorBalancePeriod) => void;
  }) => (
    <section data-testid="user-detail">
      user {userId}
      <span data-testid="user-detail-section">{initialSection ?? 'main'}</span>
      <span data-testid="user-payment-link-access">{String(canOpenContractorPaymentLinks)}</span>
      <span data-testid="employee-period">{JSON.stringify(initialBalancePeriod ?? null)}</span>
      <button type="button" onClick={() => onOpenContractorPayment?.(2069)}>open employee payment</button>
      <button type="button" onClick={() => {
        const applied = { from: '2026-05-01', to: '2026-05-31' };
        onOpenContractorPayment?.(2070, applied);
        applied.from = '2026-06-01';
      }}>open filtered payment</button>
      <button type="button" onClick={onBack}>back to employees</button>
    </section>
  ),
}));

vi.mock('./components/Profile/ProfilePage', () => ({
  ProfilePage: () => <section data-testid="profile-page">profile</section>,
}));

describe('App calendar client navigation', () => {
  beforeEach(() => {
    caseNavigationTestState.current = null;
    reopenUnreadRegister.mockReset().mockReturnValue(true);
    window.history.replaceState({}, '', '/?ppTab=calendar');
    window.localStorage.clear();
    window.sessionStorage.clear();
    permissionsState.paymentsCanView = true;
    permissionsState.paymentsCanExport = true;
    permissionsState.actsCanView = true;
    permissionsState.contractsViewScope = 'all';
    permissionsState.casesCanView = true;
    permissionsState.casesCanExport = true;
    permissionsState.clientsCanView = true;
    permissionsState.auditCanView = true;
    permissionsState.yandexViewScope = 'all';
    permissionsState.yandexCanCreate = true;
    permissionsState.tasksCanView = true;
    permissionsState.calendarCanView = true;
    permissionsState.accountsCanCreate = true;
    permissionsState.accountsCanView = true;
    permissionsState.legalEntitiesCanView = true;
    permissionsState.loaded = true;
    permissionsState.refreshing = false;
    authState.loading = false;
    authState.userId = 1;
    authState.companyIds = [1, 2];
  });

  it('UX-01 keeps the initial deep link through StrictMode and processes later traversals once', async () => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7');
    window.localStorage.setItem(userLastTabKey, 'calendar');
    const push = vi.spyOn(window.history, 'pushState');
    try {
      render(<StrictMode><App /></StrictMode>);
      await screen.findByText('linked request 7');
      expect(window.location.search).toBe('?ppTab=requests&requestId=7');
      expect(push).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('menu reports'));
      await screen.findByTestId('reports-view');
      window.history.back();
      await screen.findByText('linked request 7');
      window.history.forward();
      await screen.findByTestId('reports-view');
      expect(push).toHaveBeenCalledOnce();
    } finally {
      push.mockRestore();
    }
  });

  it.each(['/tasks/untriaged', '/tasks/control', '/tasks/approvals', '/tasks/calendar'])(
    'UX-01 traverses menu history from %s without duplicating the starting route',
    async path => {
      window.history.replaceState({ previous: 'discard' }, '', path);
      const push = vi.spyOn(window.history, 'pushState');
      try {
        render(<App />);
        await screen.findByTestId('task-journal');
        expect(push).not.toHaveBeenCalled();
        expect(window.history.state).toEqual({ ppOwnerId: 1, ppStep: 0 });
        fireEvent.click(screen.getByText('menu reports'));
        await screen.findByTestId('reports-view');
        expect(window.location.pathname + window.location.search).toBe('/?ppTab=reports');
        fireEvent.click(screen.getByText('menu reports'));
        expect(push).toHaveBeenCalledOnce();

        window.history.back();
        await screen.findByTestId('task-journal');
        expect(window.location.pathname).toBe(path);
        window.history.forward();
        await screen.findByTestId('reports-view');
        expect(window.location.pathname + window.location.search).toBe('/?ppTab=reports');
        expect(push).toHaveBeenCalledOnce();
      } finally {
        push.mockRestore();
      }
    },
  );

  it.each([
    ['/clients/42', 'client-detail', 'client 42'],
    ['/tasks/101', 'task-journal', 'task 101'],
    ['/payments/2069?ppTab=paymentsExpense', 'payments-view', 'payment 2069'],
    ['/invoices/528?ppTab=accountsIncome', 'accounts-view', 'invoice 528'],
    ['/?ppTab=userDetail&userId=10', 'user-detail', 'user 10'],
    ['/cases/15?ppCaseTab=documents', 'case-navigation', 'documents'],
  ])('UX-01 restores the allowed deep link %s from its URL', async (path, view, label) => {
    window.history.replaceState({}, '', path);
    render(<App />);
    expect((await screen.findByTestId(view)).textContent).toContain(label);
    fireEvent.click(screen.getByText('menu reports'));
    await screen.findByTestId('reports-view');
    expect(window.location.pathname + window.location.search).toBe('/?ppTab=reports');
    window.history.back();
    expect((await screen.findByTestId(view)).textContent).toContain(label);
    expect(window.location.pathname + window.location.search).toBe(path);
  });

  it('UX-01 keeps a request link for Back and drops it on explicit close', async () => {
    window.history.replaceState({ summary: 'private' }, '', '/?ppTab=requests&requestId=7&summary=private');
    render(<App />);
    await screen.findByText('linked request 7');
    fireEvent.click(screen.getByText('menu reports'));
    await screen.findByTestId('reports-view');
    expect(window.location.search).toBe('?ppTab=reports');
    expect(window.history.state).toEqual({ ppOwnerId: 1, ppStep: 1 });
    window.history.back();
    await screen.findByText('linked request 7');
    expect(window.location.search).toBe('?ppTab=requests&requestId=7');
    fireEvent.click(screen.getByText('close linked request'));
    await screen.findByText('linked request none');
    expect(window.location.search).toBe('?ppTab=requests');
    window.history.forward();
    await screen.findByTestId('reports-view');
    window.history.back();
    await screen.findByText('linked request none');
  });

  it('UX-01 rechecks permissions on Back and removes inaccessible details', async () => {
    window.history.replaceState({}, '', '/payments/2069');
    const view = render(<App />);
    await screen.findByTestId('payments-view');
    fireEvent.click(screen.getByText('menu reports'));
    await screen.findByTestId('reports-view');
    permissionsState.paymentsCanView = false;
    view.rerender(<App />);
    window.history.back();
    await screen.findByTestId('notification-center');
    expect(screen.queryByTestId('payments-view')).toBeNull();
    expect(window.location.pathname + window.location.search).toBe('/notifications');
    expect(window.history.state).toEqual({ ppOwnerId: 1, ppStep: 0 });
    window.history.forward();
    await screen.findByTestId('reports-view');
  });

  it.each(['switch', 'reload'])('UX-01 ignores another employee’s request history on %s', async action => {
    window.history.replaceState({}, '', '/?ppTab=requests&requestId=7&summary=private');
    const view = render(<App />);
    await screen.findByText('linked request 7');
    window.localStorage.setItem(LAST_TAB_STORAGE_KEY + '.2', 'calendar');
    if (action === 'switch') {
      fireEvent.click(screen.getByText('menu reports'));
      await screen.findByTestId('reports-view');
    } else {
      view.unmount();
    }
    authState.userId = 2;
    if (action === 'switch') {
      view.rerender(<App />);
      await screen.findByTestId('calendar-view');
      const replace = vi.spyOn(window.history, 'replaceState');
      try {
        window.history.back();
        await waitFor(() => expect(replace).toHaveBeenCalledWith({ ppOwnerId: 2, ppStep: 0 }, '', '/?ppTab=calendar'));
      } finally {
        replace.mockRestore();
      }
    } else {
      render(<App />);
    }
    await screen.findByTestId('calendar-view');
    expect(screen.queryByTestId('requests-view')).toBeNull();
    expect(window.location.search).toBe('?ppTab=calendar');
    expect(window.history.state).toEqual({ ppOwnerId: 2, ppStep: 0 });
  });

  it('UX-01 keeps the direction of history traversal across an employee change at step two', async () => {
    const view = render(<App />);
    await screen.findByTestId('calendar-view');
    fireEvent.click(screen.getByText('menu reports'));
    await screen.findByTestId('reports-view');
    fireEvent.click(screen.getByText('menu tasks'));
    await screen.findByTestId('task-journal');
    window.localStorage.setItem(LAST_TAB_STORAGE_KEY + '.2', 'calendar');
    authState.userId = 2;
    view.rerender(<App />);
    await screen.findByTestId('calendar-view');
    expect(window.history.state).toEqual({ ppOwnerId: 2, ppStep: 2 });
    window.history.back();
    await waitFor(() => expect(window.history.state).toEqual({ ppOwnerId: 2, ppStep: 1 }));
    expect(window.location.search).toBe('?ppTab=calendar');
    const field = document.createElement('textarea');
    field.dataset.unsaved = 'true';
    document.body.appendChild(field);
    const go = vi.spyOn(window.history, 'go');
    try {
      window.history.forward();
      await waitFor(() => expect(go).toHaveBeenCalledWith(-1));
      await waitFor(() => expect(window.history.state).toEqual({ ppOwnerId: 2, ppStep: 1 }));
      expect(screen.queryByTestId('reports-view')).toBeNull();
    } finally {
      field.remove();
      go.mockRestore();
    }
  });

  it('UX-01 protects an open editor without losing Back or Forward after close', async () => {
    render(<App />);
    await screen.findByTestId('calendar-view');
    fireEvent.click(screen.getByText('menu reports'));
    await screen.findByTestId('reports-view');
    const field = document.createElement('textarea');
    field.setAttribute('data-task-editor', 'true');
    field.value = 'unsaved';
    document.body.appendChild(field);
    const go = vi.spyOn(window.history, 'go');
    try {
      fireEvent.click(screen.getByText('menu tasks'));
      expect(screen.getByTestId('reports-view')).toBeTruthy();
      window.history.back();
      await waitFor(() => expect(go).toHaveBeenCalledWith(1));
      await waitFor(() => expect(window.location.search).toBe('?ppTab=reports'));
      expect(field.value).toBe('unsaved');
      expect(screen.getByTestId('reports-view')).toBeTruthy();
      field.readOnly = true;
      window.history.back();
      await screen.findByTestId('calendar-view');
      window.history.forward();
      await screen.findByTestId('reports-view');
    } finally {
      field.remove();
      go.mockRestore();
    }
  });

  it('UX-01 ignores read-only dialogs but respects explicit unsaved page state', async () => {
    render(<App />);
    await screen.findByTestId('calendar-view');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const field = document.createElement('input');
    field.disabled = true;
    dialog.appendChild(field);
    document.body.appendChild(dialog);
    try {
      dialog.dataset.unsaved = 'true';
      fireEvent.click(screen.getByText('menu reports'));
      expect(screen.getByTestId('calendar-view')).toBeTruthy();
      delete dialog.dataset.unsaved;
      fireEvent.click(screen.getByText('menu reports'));
      await screen.findByTestId('reports-view');
    } finally {
      dialog.remove();
    }
  });

  it('opens the task journal when a saved link to the task calendar is inaccessible', async () => {
    permissionsState.calendarCanView = false;
    window.history.replaceState({}, '', '/tasks/calendar');

    render(<App />);

    expect(await screen.findByTestId('task-journal')).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe('/tasks'));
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

  it.each(['task', 'chat'])('MSG-01 returns to the selected case message from the %s', async destination => {
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'case message ' + destination }));
    await screen.findByText('task 91');
    expect(Boolean(screen.queryByText('chat message 17'))).toBe(destination === 'chat');
    expect(window.location.pathname).toBe('/tasks/91');
    expect(window.location.search).toBe('');
    expect(Object.keys(window.history.state).sort()).toEqual(['ppOwnerId', 'ppStep']);
    fireEvent.click(screen.getByRole('button', { name: 'save task' }));
    await screen.findByText('case 164');
    expect(caseNavigationTestState.current?.navigation).toEqual({
      tab: 'conversation', conversationPosition: {
        source: 'all', messageId: 17, pageCount: 2, filters: { search: 'Сверка' },
        searchDraft: { searchInput: 'Черновик поиска', taskNumber: '', fromDate: '', toDate: '' },
      },
    });
  });

  it.each(['task', 'session'])('MSG-01 drops the message position after changing the %s', async change => {
    const session = documentCopyTestSession();
    try {
      window.history.replaceState({}, '', '/cases/164');
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'case message chat' }));
      await screen.findByText('chat message 17');
      if (change === 'task') {
        fireEvent.click(screen.getByRole('button', { name: 'open another task' }));
        await screen.findByText('task 92');
        expect(screen.queryByText('chat message 17')).toBeNull();
      } else {
        session.replace();
      }
      fireEvent.click(screen.getByRole('button', { name: 'save task' }));
      await screen.findByText('case 164');
      expect(caseNavigationTestState.current).toBeNull();
    } finally { session.restore(); }
  });

  it('MSG-01 hides the task and chat routes without task access', async () => {
    permissionsState.tasksCanView = false;
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    await screen.findByText('case 164');
    expect(screen.queryByRole('button', { name: /^case message/ })).toBeNull();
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
    fireEvent.click(openCase);

    expect(screen.queryByTestId('case-detail')).toBeNull();
    expect(window.location.search).toContain('requestId=7');
    expect(window.sessionStorage.getItem('pp.case-detail.91.view.v1')).toBeNull();
  });

  it.each([false, true])('case navigation: carries the document deep-link through authentication loading=%s', async loading => {
    window.history.replaceState({}, '', '/cases/15?ppCaseTab=documents');
    window.sessionStorage.setItem('pp.case-detail.15.view.v1', JSON.stringify({ activeTab: 'conversation' }));
    authState.loading = loading;
    const view = render(<App />);
    if (loading) {
      expect(screen.queryByTestId('case-detail')).toBeNull();
      authState.loading = false;
      view.rerender(<App />);
    }
    expect((await screen.findByTestId('case-detail')).textContent).toContain('case 15');
    expect(screen.getByTestId('case-navigation').textContent).toBe(JSON.stringify({ activeTab: 'documents' }));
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

  it.each([
    ['open unread task', 'task 101', 'save task'],
    ['open unread invoice', 'invoice 528', 'back from unread invoice'],
  ])('reopens the register and the originating tab when closing a full card via %s', async (open, detail, close) => {
    render(<App />);
    await screen.findByTestId('calendar-view');

    fireEvent.click(screen.getByRole('button', { name: open }));
    expect(await screen.findByText(detail)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: close }));

    expect(await screen.findByTestId('calendar-view')).toBeTruthy();
    expect(reopenUnreadRegister).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(detail)).toBeNull();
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

  it('BANK-05 only mounts for a current payment reader, independent of court access', async () => {
    permissionsState.casesCanView = false;
    permissionsState.loaded = false;
    const rendered = render(<App />);
    expect(screen.queryByTestId('bank-import-queue')).toBeNull();
    permissionsState.loaded = true;
    rendered.rerender(<App />);
    expect((await screen.findByTestId('bank-import-queue')).textContent).toBe('ready');
    permissionsState.paymentsCanView = false;
    rendered.rerender(<App />);
    expect(screen.queryByTestId('bank-import-queue')).toBeNull();
  });

  it('BANK-05 leaves an open invoice page in control of the screen', async () => {
    permissionsState.casesCanView = false;
    window.history.replaceState({}, '', '/invoices/528');
    render(<App />);
    expect((await screen.findByTestId('bank-import-queue')).textContent).toBe('waiting');
    expect(window.location.pathname).toBe('/invoices/528');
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

  it.each([
    ['moneyBank', 'Bank journal'], ['moneyCash', 'Cash journal'], ['moneyCards', 'Card journal'],
    ['moneyEMoney', 'EMoney journal'], ['moneyTotal', 'Total cashflow'],
  ])('BANK-12 opens the payment by its original ID and returns to %s', async (tab, label) => {
    window.history.replaceState({}, '', `/?ppTab=${tab}`);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'open journal payment' }));
    expect((await screen.findByTestId('payments-view')).textContent).toContain('payment 707');
    expect(screen.getByTestId('navigation').textContent).toBe('paymentsIncome');
    await waitFor(() => expect(window.location.pathname).toBe('/payments/707'));
    fireEvent.click(screen.getByRole('button', { name: 'finish employee payment' }));
    expect((await screen.findByTestId('money-return')).textContent).toContain(label);
    expect(screen.getByTestId('navigation').textContent).toBe(tab);
    await waitFor(() => expect(window.location.pathname).toBe('/'));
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

  it('SAL-02 restores only the applied dates for this employee and visit, without persisting them', async () => {
    window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');
    render(<App />);
    const expectPrivateDates = () => {
      const saved = JSON.stringify([window.location.href, window.history.state, window.localStorage, window.sessionStorage]);
      expect(saved).not.toContain('2026-05-01');
      expect(saved).not.toContain('2026-05-31');
    };

    fireEvent.click(await screen.findByText('open filtered payment'));
    expect((await screen.findByTestId('payments-view')).textContent).toContain('payment 2070');
    expect(screen.getByTestId('navigation').textContent).toBe('paymentsExpense');
    expectPrivateDates();

    fireEvent.click(screen.getByText('finish employee payment'));
    expect((await screen.findByTestId('user-detail')).textContent).toContain('user 10');
    expect(screen.getByTestId('user-detail-section').textContent).toBe('contractorBalance');
    expect(screen.getByTestId('employee-period').textContent).toBe(JSON.stringify({ from: '2026-05-01', to: '2026-05-31' }));
    expectPrivateDates();

    for (const id of [11, 10]) {
      fireEvent.click(screen.getByText('back to employees'));
      fireEvent.click(await screen.findByText('edit employee ' + id));
      expect((await screen.findByTestId('user-detail')).textContent).toContain('user ' + id);
      expect(screen.getByTestId('user-detail-section').textContent).toBe('main');
      expect(screen.getByTestId('employee-period').textContent).toBe('null');
    }
  });

  it.each(['login', 'actor'] as const)('SAL-02 discards the employee return after replacing the %s', async change => {
    const session = documentCopyTestSession();
    try {
      window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');
      render(<App />);
      fireEvent.click(await screen.findByText('open filtered payment'));
      const finish = await screen.findByText('finish employee payment');
      session.replace(change);
      fireEvent.click(finish);
      await waitFor(() => expect(screen.getByTestId('payments-view').textContent).toContain('payment none'));
      expect(screen.queryByTestId('user-detail')).toBeNull();
      expect(window.location.search).not.toContain('userId=');
    } finally {
      session.restore();
    }
  });

  it('SAL-02 drops restored dates on a new login by the same administrator', async () => {
    const session = documentCopyTestSession();
    try {
      window.history.replaceState({}, '', '/?ppTab=userDetail&userId=10');
      const view = render(<App />);
      fireEvent.click(await screen.findByText('open filtered payment'));
      fireEvent.click(await screen.findByText('finish employee payment'));
      expect((await screen.findByTestId('employee-period')).textContent).toContain('2026-05-31');
      session.replace();
      view.rerender(<App />);
      expect(screen.getByTestId('employee-period').textContent).toBe('null');
      expect(screen.getByTestId('user-detail-section').textContent).toBe('main');
    } finally {
      session.restore();
    }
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


  it.each(['casesCanExport', 'paymentsCanView', 'paymentsCanExport'] as const)(
    'revokes case payment export when %s is lost, even for an administrator', async (permission) => {
      window.history.replaceState({}, '', '/cases/164');
      const view = render(<App />);
      expect((await screen.findByTestId('case-payment-export')).textContent).toBe('true');
      const previous = screen.getByTestId('case-access-key').textContent;
      permissionsState[permission] = false;
      view.rerender(<App />);
      expect(screen.getByTestId('case-payment-export').textContent).toBe('false');
      expect(screen.getByTestId('case-access-key').textContent).not.toBe(previous);
    },
  );

  it('denies case payment export until current role grants are loaded, even with cached grants', async () => {
    window.history.replaceState({}, '', '/cases/164');
    const view = render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    permissionsState.refreshing = true;
    view.rerender(<App />);
    expect(screen.getByTestId('case-payment-export').textContent).toBe('false');
    expect(screen.getByTestId('case-access-key').textContent).not.toBe(previous);
    permissionsState.refreshing = false;
    view.rerender(<App />);
    expect(screen.getByTestId('case-payment-export').textContent).toBe('true');
    permissionsState.casesCanView = false;
    view.rerender(<App />);
    expect(screen.queryByTestId('case-payment-export')).toBeNull();
  });

  it('invalidates case data when company access changes but keeps the same scope on reorder', async () => {
    window.history.replaceState({}, '', '/cases/164');
    const view = render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    authState.companyIds = [2, 1];
    view.rerender(<App />);
    expect(screen.getByTestId('case-access-key').textContent).toBe(previous);
    authState.companyIds = [2];
    view.rerender(<App />);
    expect(screen.getByTestId('case-access-key').textContent).not.toBe(previous);
  });

  it.each([[false, true, false], [false, true, true], [true, false, true], [true, true, false]])(
    'SEC-01 separates case payments %s, invoice reading %s and creation %s',
    async (payments, view, create) => {
      permissionsState.paymentsCanView = payments;
      permissionsState.accountsCanView = view;
      permissionsState.accountsCanCreate = create;
      window.history.replaceState({}, '', '/cases/164');
      render(<App />);
      expect((await screen.findByTestId('case-invoice-rights')).textContent).toBe(JSON.stringify({
        canViewFinance: payments, canViewInvoices: view, canCreateInvoices: view && create,
      }));
    },
  );

  it('case reconnect: requests a fresh case without changing the semantic access identity', async () => {
    window.history.replaceState({}, '', '/cases/164');
    render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    const refreshBefore = screen.getByTestId('case-refresh-key').textContent;
    fireEvent(window, new CustomEvent(USER_NOTIFICATIONS_EVENT, { detail: { source: 'realtime', reason: 'reconnected' } }));
    await waitFor(() => expect(screen.getByTestId('case-refresh-key').textContent).not.toBe(refreshBefore));
    expect(screen.getByTestId('case-access-key').textContent).toBe(previous);
  });

  it.each(['clients', 'legalEntities', 'audit', 'yandexDisk', 'contracts', 'accounts', 'acts'] as const)('case source admission baseline: %s changes invalidate the active case context', async section => {
    window.history.replaceState({}, '', '/cases/164');
    const view = render(<App />);
    const previous = (await screen.findByTestId('case-access-key')).textContent;
    if (section === 'clients') permissionsState.clientsCanView = false;
    if (section === 'legalEntities') permissionsState.legalEntitiesCanView = false;
    if (section === 'audit') permissionsState.auditCanView = false;
    if (section === 'yandexDisk') permissionsState.yandexViewScope = 'own';
    if (section === 'contracts') permissionsState.contractsViewScope = 'own';
    if (section === 'accounts') permissionsState.accountsCanView = false;
    if (section === 'acts') permissionsState.actsCanView = false;
    view.rerender(<App />);
    expect(screen.getByTestId('case-access-key').textContent).not.toBe(previous);
  });

});
