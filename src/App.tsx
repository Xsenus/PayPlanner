import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AuthProvider } from './contexts/AuthContext';
import { SessionBoundary } from './components/Auth/SessionBoundary';
import { AppThemeProvider } from './contexts/AppThemeContext';
import Navigation from './components/Navigation/Navigation';
import { Login } from './components/Auth/Login';
import { Register } from './components/Auth/Register';
import { AwaitingApproval } from './components/Auth/AwaitingApproval';
import TopBar from './components/TopBar/TopBar';
import { RouteErrorBoundary } from './components/ui/RouteErrorBoundary';
import { DoubleHorizontalScrollbars } from './components/ui/DoubleHorizontalScrollbars';
import type { Act, ActInput, ClientCase, Invoice, PaymentKind } from './types';
import type { Tab } from './types/tabs';
import { useAuth } from './contexts/AuthContext';
import { useRolePermissions, useRolePermissionsLoaded } from './hooks/useRolePermissions';
import { useTaskAccessRevision } from './hooks/useTaskAccessRevision';
import { useDocumentDeliveryOwner, type DocumentDeliveryRead } from './hooks/useDocumentDeliveryOwner';
import { useMenuUnreadSummary } from './hooks/useMenuUnreadSummary';
import { TabProvider } from './contexts/TabContext';
import { useActivityLogger } from './hooks/useActivityLogger';
import { useToast } from './hooks/useToast';
import { DialogProvider } from './contexts/DialogContext';
import { ToastProvider } from './contexts/ToastContext';
import { AppVersionGate } from './components/AppVersion/AppVersionGate';
import { RealtimeNotificationToasts } from './components/Notifications/RealtimeNotificationToasts';
import { ForcedTaskRevisionModal } from './components/Notifications/ForcedTaskRevisionModal';
import { PendingBankImports } from './components/Money/PendingBankImports';
import { DailyOverdueTaskReminder } from './components/Tasks/DailyOverdueTaskReminder';
import { TomorrowCourtHearingsDialog } from './components/Cases/TomorrowCourtHearingsDialog';
import { AppealDeadlineDialog } from './components/Cases/AppealDeadlineDialog';
import { getAuthOperationEpoch, type ContractorBalancePeriod, type User as AppUser } from './services/authService';
import { apiService, type ContactScope, type MenuUnreadSection } from './services/api';
import { extractDisplayErrorMessage } from './utils/errorUtils';
import { ExternalWorkOrderApprovalPage } from './components/Public/ExternalWorkOrderApprovalPage';
import { isExternalWorkOrderApprovalPath } from './utils/externalWorkOrderApprovalRoute';
import { ClientPortalPage } from './components/Public/ClientPortalPage';
import { isClientPortalPath } from './utils/clientPortalRoute';
import { PublicMessengerDocumentPage } from './components/Public/PublicMessengerDocumentPage';
import { isPublicMessengerDocumentPath } from './utils/publicMessengerDocumentRoute';
import type { InvoiceEditorDraftState } from './utils/invoiceEditorBridge';
import type { CaseDetailNavigation } from './components/Cases/CaseDetailPage';
import type { CaseConversationPosition } from './components/Cases/CaseTaskConversation';
import {
  canAccessTab,
  getInitialActId,
  getInitialActReturnTab,
  getInitialCaseDetailTab,
  getPathCaseId,
  getInitialClientId,
  getInitialLegalEntityId,
  getInitialContractId,
  getInitialContractReturnTab,
  getInitialInvoiceId,
  getInitialPaymentId,
  getInitialTab,
  getTabHref,
  getLastTabStorageKey,
  getStoredLastTab,
  getInitialTaskId,
  getInitialUserId,
  selectAccessibleFallbackTab,
} from './appRouting';
import { appHistoryEntry, hasOpenRouteEditor, initialRequestId, NESTED_ROUTE_CHANGED, pushAppRoute, type AppHistoryEntry } from './appBrowserHistory';

type AuthView = 'login' | 'register' | 'awaiting';
type ActListTab = 'acts' | 'actsIncome' | 'actsExpense';
type GenericActReturnTab = Exclude<
  Tab,
  'accounts' | 'accountsIncome' | 'accountsExpense' | 'actCreate' | 'actDetail' | 'clientDetail' | 'contractDetail'
>;
type GenericInvoiceReturnTab = Exclude<Tab, 'actDetail' | 'clientDetail' | 'contractDetail'>;
type ActReturnContext =
  | { tab: GenericActReturnTab }
  | { tab: 'accounts' | 'accountsIncome' | 'accountsExpense'; invoiceId?: number | null }
  | { tab: 'clientDetail'; clientId: number; section?: 'acts' | 'accounts' }
  | { tab: 'contractDetail'; contractId: number };
type InvoiceReturnContext =
  | { tab: GenericInvoiceReturnTab }
  | { tab: 'clientDetail'; clientId: number; section?: 'accounts' | 'acts' }
  | { tab: 'actDetail'; actId: number }
  | { tab: 'contractDetail'; contractId: number };
type UnreadCardReturn = {
  section: Exclude<MenuUnreadSection, 'messages'>;
  id: number;
  returnTo: Tab;
  reopen: () => boolean;
};
type CaseInvoiceCreateDraft = { key: number; draft: InvoiceEditorDraftState };
type CasePaymentCreateDraft = {
  key: number;
  type: PaymentKind;
  clientId?: number | null;
  legalEntityId?: number | null;
  clientCaseId: number;
  casesPrefetch: ClientCase[];
};
type MoneyJournalTab = 'moneyBank' | 'moneyCash' | 'moneyCards' | 'moneyEMoney' | 'moneyTotal';
type ContractorBalanceReturn = {
  tab: 'userDetail';
  userId: number;
  owner: DocumentDeliveryRead;
  period?: ContractorBalancePeriod;
};
type PaymentReturnContext = ContractorBalanceReturn | { tab: MoneyJournalTab };

const TABS_WITH_QUERY_ROUTE = new Set<Tab>([
  'workspace',
  'calendar',
  'messenger',
  'requests',
  'accountsIncome',
  'accountsExpense',
  'tasksWithoutInvoice',
  'actsIncome',
  'actsExpense',
  'paymentsIncome',
  'paymentsExpense',
  'reports',
  'calculator',
  'legalEntities',
  'contacts',
  'contactsClients',
  'contactsLegal',
  'contactsExternal',
  'installments',
  'moneyBank',
  'moneyCash',
  'moneyCards',
  'moneyEMoney',
  'moneyTotal',
  'payroll',
  'contractCreate',
  'companyProfile',
  'profile',
  'users',
  'userDetail',
  'roles',
  'audit',
  'userActivity',
  'yandexDisk',
  's3Storage',
  'dictionaries',
  'settings',
]);
const CONTACT_DIRECTORY_TABS = new Set<Tab>([
  'contacts',
  'contactsClients',
  'contactsLegal',
  'contactsExternal',
]);

function todayInputDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function buildCaseInvoiceCreateDraft(caseItem: ClientCase, type: PaymentKind): InvoiceEditorDraftState {
  const isExpense = type === 'Expense';
  const amount = caseItem.feeAmount && caseItem.feeAmount > 0 ? caseItem.feeAmount.toFixed(2) : '';
  const ownerName = caseItem.client?.name
    || caseItem.legalEntity?.shortName
    || caseItem.legalEntity?.fullName
    || caseItem.title;
  const lineName = caseItem.title ? `Услуги по делу ${caseItem.title}` : 'Услуги по делу';

  return {
    mode: 'create',
    presentation: 'modal',
    pageViewMode: false,
    form: {
      number: '',
      date: todayInputDate(),
      dueDate: '',
      amount,
      type,
      status: 'Pending',
      workflowStatus: 'Draft',
      clientId: !isExpense && caseItem.clientId ? String(caseItem.clientId) : '',
      legalEntityId: !isExpense && caseItem.legalEntityId ? String(caseItem.legalEntityId) : '',
      expenseClientId: isExpense && caseItem.clientId ? String(caseItem.clientId) : '',
      expenseLegalEntityId: isExpense && caseItem.legalEntityId ? String(caseItem.legalEntityId) : '',
      contractId: '',
      clientCaseReference: caseItem.title ? `Дело: ${caseItem.title}` : '',
      description: ownerName ? `Счет по делу ${ownerName}` : '',
      isNotForAccounting: false,
      actReference: '',
      paidDate: '',
      responsibleIds: caseItem.responsibleUserId ? [String(caseItem.responsibleUserId)] : [],
    },
    lineItems: amount
      ? [{
          id: `case-${caseItem.id}-service`,
          name: lineName,
          quantity: '1',
          unit: 'шт',
          price: amount,
          serviceCategoryId: '',
          serviceId: '',
        }]
      : [],
    selectedActs: [],
    selectedClientCaseIds: [caseItem.id],
    installmentPlan: null,
  };
}

function buildCasePaymentCreateDraft(caseItem: ClientCase, type: PaymentKind): CasePaymentCreateDraft {
  return {
    key: Date.now(),
    type,
    clientId: caseItem.clientId ?? null,
    legalEntityId: caseItem.legalEntityId ?? null,
    clientCaseId: caseItem.id,
    casesPrefetch: [caseItem],
  };
}

const Calendar = lazy(() => import('./components/Calendar/Calendar').then((module) => ({ default: module.Calendar })));
const TaskJournal = lazy(() => import('./components/Tasks/TaskJournal').then((module) => ({ default: module.TaskJournal })));
const NotificationCenter = lazy(() => import('./components/Notifications/NotificationCenter').then((module) => ({ default: module.NotificationCenter })));
const InternalMessenger = lazy(() => import('./components/Messenger/InternalMessenger').then((module) => ({ default: module.InternalMessenger })));
const Reports = lazy(() => import('./components/Reports/Reports').then((module) => ({ default: module.Reports })));
const Calculator = lazy(() => import('./components/Calculator/Calculator').then((module) => ({ default: module.Calculator })));
const Clients = lazy(() => import('./components/Clients/Clients').then((module) => ({ default: module.Clients })));
const SalesRequestsPage = lazy(() => import('./components/Requests/SalesRequestsPage').then((module) => ({ default: module.SalesRequestsPage })));
const CasesRegistry = lazy(() => import('./components/Cases/CasesRegistry').then((module) => ({ default: module.CasesRegistry })));
const CourtCasesRegistry = lazy(() => import('./components/Cases/CourtCasesRegistry').then((module) => ({ default: module.CourtCasesRegistry })));
const CaseDetailPage = lazy(() => import('./components/Cases/CaseDetailPage').then((module) => ({ default: module.CaseDetailPage })));
const PhoneContacts = lazy(() => import('./components/Contacts/Contacts').then((module) => ({ default: module.Contacts })));
const LegalEntities = lazy(() => import('./components/LegalEntities/LegalEntities').then((module) => ({ default: module.LegalEntities })));
const ClientDetail = lazy(() => import('./components/Clients/ClientDetail').then((module) => ({ default: module.ClientDetail })));
const Accounts = lazy(() => import('./components/Accounts/Accounts').then((module) => ({ default: module.Accounts })));
const Installments = lazy(() => import('./components/Accounts/Installments').then((module) => ({ default: module.Installments })));
const Acts = lazy(() => import('./components/Acts/Acts').then((module) => ({ default: module.Acts })));
const ActCreatePage = lazy(() => import('./components/Acts/ActCreatePage').then((module) => ({ default: module.ActCreatePage })));
const ActDetailPage = lazy(() => import('./components/Acts/ActDetailPage').then((module) => ({ default: module.ActDetailPage })));
const Contracts = lazy(() => import('./components/Contracts/Contracts').then((module) => ({ default: module.Contracts })));
const ContractCreatePage = lazy(() => import('./components/Contracts/ContractCreatePage').then((module) => ({ default: module.ContractCreatePage })));
const ContractDetailPage = lazy(() => import('./components/Contracts/ContractDetailPage').then((module) => ({ default: module.ContractDetailPage })));
const Users = lazy(() => import('./components/Users/Users').then((module) => ({ default: module.Users })));
const UserDetailPage = lazy(() => import('./components/Users/UserDetailPage').then((module) => ({ default: module.UserDetailPage })));
const Roles = lazy(() => import('./components/Roles/Roles').then((module) => ({ default: module.Roles })));
const ObjectAuditPage = lazy(() => import('./components/ObjectAudit/ObjectAuditPage').then((module) => ({ default: module.ObjectAuditPage })));
const UserActivity = lazy(() => import('./components/UserActivity/UserActivity').then((module) => ({ default: module.UserActivity })));
const Dictionaries = lazy(() => import('./components/Dictionaries/Dictionaries').then((module) => ({ default: module.Dictionaries })));
const Payments = lazy(() => import('./components/Payments/Payments').then((module) => ({ default: module.Payments })));
const MoneyOperations = lazy(() => import('./components/Money/MoneyOperations').then((module) => ({ default: module.MoneyOperations })));
const CompanyProfile = lazy(() => import('./components/CompanyProfile/CompanyProfile').then((module) => ({ default: module.CompanyProfile })));
const AppSettings = lazy(() => import('./components/Settings/AppSettings').then((module) => ({ default: module.AppSettings })));
const ProfilePage = lazy(() => import('./components/Profile/ProfilePage').then((module) => ({ default: module.ProfilePage })));
const StickyNotes = lazy(() => import('./components/Notes/StickyNotes').then((module) => ({ default: module.StickyNotes })));
const WorkspaceSection = lazy(() => import('./components/PlannedSections/PlannedSections').then((module) => ({ default: module.WorkspaceSection })));
const PayrollSection = lazy(() => import('./components/PlannedSections/PlannedSections').then((module) => ({ default: module.PayrollSection })));

function ActiveTabContent({ render }: { render: () => ReactNode }) {
  return <>{render()}</>;
}

function AppContent() {
  const { user, loading, signOut } = useAuth();
  const unreadSummary = useMenuUnreadSummary(user?.id, user?.role?.id, getAuthOperationEpoch());
  const permissions = useRolePermissions(user?.role?.id);
  const permissionsLoaded = useRolePermissionsLoaded(user?.role?.id);
  const taskAccessRevision = useTaskAccessRevision();
  const logActivity = useActivityLogger();
  const toast = useToast();
  const isAdminRole = (user?.role?.name ?? '').toLowerCase() === 'admin';
  const canManageRoles = isAdminRole || permissions.roles.canView;
  const canViewAudit = isAdminRole || permissions.audit.canView;
  const canViewIntegrations = isAdminRole || Boolean(permissions.integrations?.canView);
  const canViewYandexDisk = isAdminRole || Boolean(permissions.yandexDisk?.canView);
  const canViewS3Storage = isAdminRole || Boolean(permissions.s3Storage?.canView);
  const canViewSettings = canViewAudit || permissions.notifications.canView || canViewIntegrations || canViewYandexDisk || canViewS3Storage;

  const tabNames: Record<string, string> = useMemo(
    () => ({
      workspace: 'Рабочий стол',
      notifications: 'Центр уведомлений',
      messenger: 'Мессенджер',
      calendar: 'Календарь',
      tasks: 'Журнал задач',
      tasksUntriaged: 'Неразобранные задачи',
      tasksControl: 'Задачи на контроле',
      tasksApprovals: 'Согласования задач',
      tasksCalendar: 'Журнал задач: календарь',
      notes: 'Заметки',
      reports: 'Отчеты',
      calculator: 'Калькулятор',
      legalEntities: 'Юр. лица',
      cases: 'Дела',
      courtCases: 'Судебные дела',
      caseDetail: 'Карточка дела',
      clients: 'Клиенты',
      contacts: 'Контакты',
      contactsClients: 'Контакты: физические лица',
      contactsLegal: 'Контакты: юридические лица',
      contactsExternal: 'Контакты: сторонние',
      clientDetail: 'Карточка клиента',
      accounts: 'Счета',
      accountsIncome: 'Доходные счета',
      accountsExpense: 'Расходные счета',
      tasksWithoutInvoice: 'Задачи без счёта',
      installments: 'Рассрочка',
      acts: 'Акты',
      actsIncome: 'Доходные акты',
      actsExpense: 'Расходные акты',
      actCreate: 'Новый акт',
      actDetail: 'Акт',
      paymentsIncome: 'Доходные платежи',
      paymentsExpense: 'Расходные платежи',
      payments: 'Журнал платежей',
      moneyBank: 'Деньги: банк',
      moneyCash: 'Деньги: касса',
      moneyCards: 'Деньги: карты',
      moneyEMoney: 'Деньги: электронные деньги',
      moneyTotal: 'Деньги: остатки и обороты',
      payroll: 'Зарплата',
      contracts: 'Договоры',
      contractCreate: 'Новый договор',
      contractDetail: 'Договор',
      companyProfile: 'Профиль компании',
      profile: 'Ваш профиль',
      users: 'Пользователи',
      userDetail: 'Пользователь',
      roles: 'Роли',
      audit: 'Аудит объектов',
      userActivity: 'Контроль пользователей',
      yandexDisk: 'Я.Диск',
      s3Storage: 'S3-хранилища',
      dictionaries: 'Справочники',
      settings: 'Настройки',
    }),
    [],
  );

  const [activeTab, setActiveTab] = useState<Tab>(getInitialTab);
  const [taskBillingAnalysis, setTaskBillingAnalysis] = useState<{ ownerId: number; open: boolean } | null>(null);
  const [taskBillingOrganization, setTaskBillingOrganization] = useState<{ ownerId: number; id: number } | null>(null);
  const [routeOwnerId, setRouteOwnerId] = useState<number | null>(null);
  const hasEstablishedRouteOwner = useRef(false);
  const committedRoute = useRef<{ entry: AppHistoryEntry; href: string } | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<number | null>(initialRequestId);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(getInitialClientId);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(getInitialUserId);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<number | null>(getInitialInvoiceId);
  const [selectedPaymentId, setSelectedPaymentId] = useState<number | null>(getInitialPaymentId);
  const [paymentReturnContext, setPaymentReturnContext] = useState<PaymentReturnContext | null>(null);
  const [returnToCashflow, setReturnToCashflow] = useState(false);
  // The applied dates belong to this employee and this visit, never to the URL or storage.
  const { capture: captureBalanceReturn } = useDocumentDeliveryOwner(JSON.stringify([
    routeOwnerId, user?.id, user?.role?.id, isAdminRole, user?.companyIds, selectedUserId,
    loading, permissionsLoaded, permissions.payments.canView, activeTab === 'userDetail' || activeTab === 'paymentsExpense',
  ]));
  const [balanceReturn, setBalanceReturn] = useState<ContractorBalanceReturn | null>(null);
  const initialBalance = activeTab === 'userDetail' && balanceReturn && balanceReturn.userId === selectedUserId
    && balanceReturn.owner.isCurrent() ? balanceReturn : null;
  const expiredBalanceReturn = paymentReturnContext?.tab === 'userDetail' && !paymentReturnContext.owner.isCurrent();
  useEffect(() => {
    if (balanceReturn && !initialBalance) setBalanceReturn(null);
    if (expiredBalanceReturn) setPaymentReturnContext(null);
  }, [balanceReturn, initialBalance, expiredBalanceReturn]);
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(getInitialTaskId);
  const unreadCardReturn = useRef<UnreadCardReturn | null>(null);
  const [unreadMessengerRequest, setUnreadMessengerRequest] = useState<{ userId: number; threadId: number; sequence: number } | null>(null);
  const paymentTypeByIdRef = useRef<Map<number, PaymentKind>>(new Map());
  const [overdueTaskFilterSignal, setOverdueTaskFilterSignal] = useState(0);
  const [taskReturnTab, setTaskReturnTab] = useState<Tab | null>(null);
  const [selectedLegalEntityId, setSelectedLegalEntityId] = useState<number | null>(getInitialLegalEntityId);
  const [caseNavigation, setCaseNavigation] = useState<{ caseId: number; view: CaseDetailNavigation; owner?: DocumentDeliveryRead } | null>(() => {
    const caseId = getPathCaseId();
    const caseTab = getInitialCaseDetailTab();
    return caseId && caseTab ? { caseId, view: { tab: caseTab } } : null;
  });
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(getPathCaseId);
  // The message position and the unsubmitted search draft belong only to this visit.
  const { capture: captureCaseTask } = useDocumentDeliveryOwner(JSON.stringify([
    routeOwnerId, user?.id, user?.role?.id, user?.departmentId, user?.department, user?.companyIds,
    selectedCaseId, permissionsLoaded, permissions.cases, permissions.tasks, permissions.requests,
  ]));
  const [caseTaskEntry, setCaseTaskEntry] = useState<{
    owner: DocumentDeliveryRead; caseId: number; taskId: number; position: CaseConversationPosition; openChat: boolean;
  } | null>(null);
  const currentCaseTask = activeTab === 'tasks' && taskReturnTab === 'caseDetail' && caseTaskEntry
    && caseTaskEntry.caseId === selectedCaseId && caseTaskEntry.taskId === selectedTaskId && caseTaskEntry.owner.isCurrent()
    ? caseTaskEntry : null;
  useEffect(() => {
    if (caseTaskEntry && !currentCaseTask) setCaseTaskEntry(null);
  }, [caseTaskEntry, currentCaseTask]);
  const consumeCaseNavigation = useCallback((view: CaseDetailNavigation) => {
    setCaseNavigation(current => current?.view === view ? null : current);
  }, []);
  const [caseReturnTab, setCaseReturnTab] = useState<Tab>('cases');
  const [initialCaseId, setInitialCaseId] = useState<number | 'all'>('all');
  const [initialClientSection, setInitialClientSection] = useState<'payments' | 'accounts' | 'acts' | undefined>(undefined);
  const [authView, setAuthView] = useState<AuthView>('login');
  const [selectedContractId, setSelectedContractId] = useState<number | null>(getInitialContractId);
  const [selectedActId, setSelectedActId] = useState<number | null>(getInitialActId);
  const [actReturnTab, setActReturnTab] = useState<ActListTab>(getInitialActReturnTab() ?? 'acts');
  const [actReturnContext, setActReturnContext] = useState<ActReturnContext>(() => ({ tab: getInitialActReturnTab() ?? 'acts' }));
  const [actCreateInitialValues, setActCreateInitialValues] = useState<(Partial<ActInput> & { amount?: number | null }) | null>(null);
  const [actCreateInvoiceSeed, setActCreateInvoiceSeed] = useState<Invoice | null>(null);
  const [invoiceReturnContext, setInvoiceReturnContext] = useState<InvoiceReturnContext | null>(null);
  const [caseInvoiceCreateDraft, setCaseInvoiceCreateDraft] = useState<CaseInvoiceCreateDraft | null>(null);
  const [billingInvoiceDraftOwnerId, setBillingInvoiceDraftOwnerId] = useState<number | null>(null);
  const [casePaymentCreateDraft, setCasePaymentCreateDraft] = useState<CasePaymentCreateDraft | null>(null);
  const [contractReturnTab, setContractReturnTab] = useState<Tab | null>(getInitialContractReturnTab);
  const [clientReturnTab, setClientReturnTab] = useState<{
    tab: Tab;
    contractId?: number | null;
    actId?: number | null;
  } | null>(null);
  const billingReturnTab = activeTab === 'caseDetail' ? caseReturnTab
    : activeTab === 'clientDetail' ? (clientReturnTab?.tab === 'caseDetail' ? caseReturnTab : clientReturnTab?.tab)
      : activeTab;
  const returningToUnbilledFromInvoice = activeTab === 'accountsIncome' && billingInvoiceDraftOwnerId === user?.id;
  const canReturnToUnbilledRef = useRef(false);
  canReturnToUnbilledRef.current = returningToUnbilledFromInvoice && permissions.accounts.canView && permissions.tasks.canView;
  const directBillingEntry = billingReturnTab === 'tasksWithoutInvoice' || returningToUnbilledFromInvoice;
  const currentBillingTab = activeTab === 'tasksWithoutInvoice'
    || (activeTab === 'accountsIncome' && taskBillingAnalysis?.ownerId === user?.id && taskBillingAnalysis?.open === true);
  const billingOrganizationOpen = permissions.legalEntities.canView && taskBillingOrganization?.ownerId === user?.id;
  const [appVersionOpenSignal, setAppVersionOpenSignal] = useState(0);
  const [tomorrowCourtReminderDone, setTomorrowCourtReminderDone] = useState(false);
  const finishTomorrowCourtReminder = useCallback(() => setTomorrowCourtReminderDone(true), []);

  const accessibleMenuTabs = useMemo(
    () =>
      [
        { tab: 'workspace' as Tab, allowed: true },
        { tab: 'calendar' as Tab, allowed: permissions.calendar.canView },
        { tab: 'tasks' as Tab, allowed: permissions.tasks.canView },
        { tab: 'tasksControl' as Tab, allowed: permissions.tasks.canView },
        { tab: 'tasksUntriaged' as Tab, allowed: permissions.tasks.canView },
        { tab: 'tasksApprovals' as Tab, allowed: permissions.tasks.canView },
        { tab: 'tasksCalendar' as Tab, allowed: permissions.tasks.canView && permissions.calendar.canView },
        { tab: 'notes' as Tab, allowed: permissions.notes.canView },
        { tab: 'notifications' as Tab, allowed: true },
        { tab: 'reports' as Tab, allowed: permissions.reports.canView },
        { tab: 'calculator' as Tab, allowed: permissions.calculator.canView },
        { tab: 'legalEntities' as Tab, allowed: permissions.legalEntities.canView },
        { tab: 'cases' as Tab, allowed: permissions.cases.canView },
        { tab: 'requests' as Tab, allowed: permissions.requests?.canView },
        { tab: 'courtCases' as Tab, allowed: permissions.cases.canView },
        { tab: 'clients' as Tab, allowed: permissions.clients.canView },
        { tab: 'contacts' as Tab, allowed: permissions.clients.canView || permissions.legalEntities.canView },
        { tab: 'contactsClients' as Tab, allowed: permissions.clients.canView },
        { tab: 'contactsLegal' as Tab, allowed: permissions.legalEntities.canView },
        { tab: 'contactsExternal' as Tab, allowed: permissions.clients.canView },
        { tab: 'accounts' as Tab, allowed: permissions.accounts.canView },
        { tab: 'accountsIncome' as Tab, allowed: permissions.accounts.canView },
        { tab: 'accountsExpense' as Tab, allowed: permissions.accounts.canView },
        { tab: 'tasksWithoutInvoice' as Tab, allowed: permissions.accounts.canView && permissions.tasks.canView },
        { tab: 'installments' as Tab, allowed: permissions.accounts.canView },
        { tab: 'acts' as Tab, allowed: permissions.acts.canView },
        { tab: 'actsIncome' as Tab, allowed: permissions.acts.canView },
        { tab: 'actsExpense' as Tab, allowed: permissions.acts.canView },
        { tab: 'payments' as Tab, allowed: permissions.payments.canView },
        { tab: 'paymentsIncome' as Tab, allowed: permissions.payments.canView },
        { tab: 'paymentsExpense' as Tab, allowed: permissions.payments.canView },
        { tab: 'moneyBank' as Tab, allowed: permissions.payments.canView },
        { tab: 'moneyCash' as Tab, allowed: permissions.payments.canView },
        { tab: 'moneyCards' as Tab, allowed: permissions.payments.canView },
        { tab: 'moneyEMoney' as Tab, allowed: permissions.payments.canView },
        { tab: 'moneyTotal' as Tab, allowed: permissions.payments.canView },
        { tab: 'payroll' as Tab, allowed: isAdminRole },
        { tab: 'contracts' as Tab, allowed: permissions.contracts.canView },
        { tab: 'dictionaries' as Tab, allowed: permissions.dictionaries.canView },
        { tab: 'users' as Tab, allowed: isAdminRole },
        { tab: 'roles' as Tab, allowed: canManageRoles },
        { tab: 'audit' as Tab, allowed: canViewAudit },
        { tab: 'settings' as Tab, allowed: canViewSettings },
      ]
        .filter((entry) => entry.allowed)
        .map((entry) => entry.tab),
    [permissions, isAdminRole, canManageRoles, canViewAudit, canViewSettings],
  );

  const canViewTab = useCallback(
    (tab: Tab) => canAccessTab(tab, permissions, {
      isAdminRole,
      canManageRoles,
      canViewAudit,
      canViewSettings,
      canViewYandexDisk,
      canViewS3Storage,
    }),
    [permissions, isAdminRole, canManageRoles, canViewAudit, canViewSettings, canViewYandexDisk, canViewS3Storage],
  );

  const handleOpenClient = useCallback(
    (
      clientId: number,
      caseId?: number,
      options?: { returnTo?: { tab: Tab; contractId?: number | null; actId?: number | null }; section?: 'payments' | 'accounts' | 'acts' },
    ) => {
      if (!permissions.clients.canView) {
        return;
      }

      setInitialClientSection(options?.section);
      setInvoiceReturnContext(null);
      setClientReturnTab(options?.returnTo ?? { tab: 'clients' });
      setSelectedClientId(clientId);
      setInitialCaseId(typeof caseId === 'number' ? caseId : 'all');
      setActiveTab('clientDetail');

      void logActivity({
        category: 'clients',
        action: 'open_client',
        section: 'clientDetail',
        objectType: 'Client',
        objectId: String(clientId),
        description:
          typeof caseId === 'number'
            ? `Открыта карточка клиента ${clientId}, дело ${caseId}`
            : `Открыта карточка клиента ${clientId}`,
        status: 'Info',
      });
    },
    [logActivity, permissions.clients.canView],
  );

  const handleOpenCalendarClient = useCallback(
    (clientId: number, caseId?: number) => {
      handleOpenClient(clientId, caseId, { returnTo: { tab: 'calendar' } });
    },
    [handleOpenClient],
  );

  const getTaskReturnTab = useCallback(
    (): Tab => (currentBillingTab ? activeTab
      : activeTab === 'tasksApprovals' || activeTab === 'tasksCalendar' || activeTab === 'tasksControl' || activeTab === 'tasksUntriaged' ? activeTab : 'tasks'),
    [activeTab, currentBillingTab],
  );

  const handleOpenTaskClient = useCallback(
    async (clientId: number, caseId?: number | null) => {
      if (!permissions.clients.canView) {
        toast.error('Доступ к карточке клиента запрещен.');
        return;
      }

      try {
        await apiService.getClient(clientId);
        handleOpenClient(clientId, caseId ?? undefined, { returnTo: { tab: getTaskReturnTab() } });
      } catch (err) {
        toast.error(extractDisplayErrorMessage(err, 'Доступ к карточке клиента запрещен или карточка недоступна.'));
      }
    },
    [getTaskReturnTab, handleOpenClient, permissions.clients.canView, toast],
  );

  const handleOpenLegalEntity = useCallback(
    async (legalEntityId: number) => {
      if (!permissions.legalEntities.canView) {
        toast.error('Доступ к карточке юридического лица запрещен.');
        return;
      }

      if (CONTACT_DIRECTORY_TABS.has(activeTab)) {
        setSelectedLegalEntityId(legalEntityId);
        void logActivity({
          category: 'legalEntities',
          action: 'open_legal_entity',
          section: activeTab,
          objectType: 'LegalEntity',
          objectId: String(legalEntityId),
          description: `Открыта карточка юридического лица ${legalEntityId}`,
          status: 'Info',
        });
        return;
      }

      try {
        await apiService.getLegalEntity(legalEntityId);
        setSelectedLegalEntityId(legalEntityId);
        setActiveTab('legalEntities');

        void logActivity({
          category: 'legalEntities',
          action: 'open_legal_entity',
          section: 'legalEntities',
          objectType: 'LegalEntity',
          objectId: String(legalEntityId),
          description: `Открыта карточка юридического лица ${legalEntityId}`,
          status: 'Info',
        });
      } catch (err) {
        toast.error(extractDisplayErrorMessage(err, 'Доступ к карточке юридического лица запрещен или карточка недоступна.'));
      }
    },
    [activeTab, logActivity, permissions.legalEntities.canView, toast],
  );

  const handleOpenBillingOrganization = useCallback(async (legalEntityId: number) => {
    if (!permissions.legalEntities.canView || !user) {
      toast.error('Доступ к карточке юридического лица запрещен.');
      return;
    }
    try {
      await apiService.getLegalEntity(legalEntityId);
      setTaskBillingOrganization({ ownerId: user.id, id: legalEntityId });
    } catch (err) {
      toast.error(extractDisplayErrorMessage(err, 'Доступ к карточке юридического лица запрещен или карточка недоступна.'));
    }
  }, [permissions.legalEntities.canView, toast, user]);

  const closeBillingOrganization = useCallback(() => setTaskBillingOrganization(null), []);

  useEffect(() => {
    if (!user || !permissions.accounts.canView || !permissions.tasks.canView || !permissions.legalEntities.canView) {
      setTaskBillingOrganization(null);
    }
  }, [permissions.accounts.canView, permissions.legalEntities.canView, permissions.tasks.canView, user]);

  const handleContactScopeChange = useCallback((nextScope: ContactScope) => {
    setActiveTab(nextScope === 'people' || nextScope === 'clients'
      ? 'contactsClients'
      : nextScope === 'organizations'
        ? 'contactsLegal'
        : nextScope === 'external'
          ? 'contactsExternal'
          : 'contacts');
  }, []);

  const unreadCardRouteMatches = useCallback(({ section, id }: UnreadCardReturn) => section === 'tasks'
    ? activeTab === 'tasks' && selectedTaskId === id
    : activeTab === 'accounts' && selectedInvoiceId === id,
  [activeTab, selectedInvoiceId, selectedTaskId]);

  useEffect(() => {
    const route = unreadCardReturn.current;
    if (route && !unreadCardRouteMatches(route)) unreadCardReturn.current = null;
  }, [unreadCardRouteMatches]);

  const restoreUnreadRegister = useCallback((section: UnreadCardReturn['section']) => {
    const route = unreadCardReturn.current;
    if (!route || route.section !== section || !unreadCardRouteMatches(route)) return false;
    unreadCardReturn.current = null;
    if (!route.reopen()) return false;
    if (canViewTab(route.returnTo)) setActiveTab(route.returnTo);
    return true;
  }, [canViewTab, unreadCardRouteMatches]);

  const handleRouteInvoiceChange = useCallback((invoiceId: number | null) => {
    setSelectedInvoiceId(invoiceId);
    if (invoiceId === null) {
      setInvoiceReturnContext(null);
      restoreUnreadRegister('invoices');
    }
  }, [restoreUnreadRegister]);

  const handleBackToClientFromInvoicePage = useCallback(() => {
    if (!invoiceReturnContext) {
      return;
    }

    if (invoiceReturnContext.tab === 'clientDetail') {
      setInitialClientSection(invoiceReturnContext.section ?? 'accounts');
      setSelectedClientId(invoiceReturnContext.clientId);
      setActiveTab('clientDetail');
      return;
    }

    if (invoiceReturnContext.tab === 'actDetail') {
      setSelectedActId(invoiceReturnContext.actId);
      setActiveTab('actDetail');
      return;
    }

    if (invoiceReturnContext.tab === 'contractDetail') {
      setSelectedContractId(invoiceReturnContext.contractId);
      setActiveTab('contractDetail');
      return;
    }

    setActiveTab(invoiceReturnContext.tab);
  }, [invoiceReturnContext]);

  const openInvoicePage = useCallback(
    (invoiceId: number, options?: {
      type?: 'Income' | 'Expense';
      returnClientId?: number | null;
      returnTo?: InvoiceReturnContext | null;
    }) => {
      if (!permissions.accounts.canView || !(invoiceId > 0)) {
        return;
      }

      unreadCardReturn.current = null;
      setInvoiceReturnContext(
        options?.returnTo
          ?? (options?.returnClientId ? { tab: 'clientDetail', clientId: options.returnClientId, section: 'accounts' } : null),
      );
      setSelectedInvoiceId(invoiceId);
      setActiveTab(options?.type === 'Expense' ? 'accountsExpense' : options?.type === 'Income' ? 'accountsIncome' : 'accounts');
    },
    [permissions.accounts.canView],
  );

  const openContractDetail = useCallback(
    (contractId: number, options?: { returnTo?: Tab | null }) => {
      if (!permissions.contracts.canView) {
        return;
      }

      setSelectedContractId(contractId);
      setContractReturnTab(options?.returnTo ?? null);
      setActiveTab('contractDetail');
    },
    [permissions.contracts.canView],
  );

  const resolvePaymentType = useCallback(async (paymentId: number) => {
    const cached = paymentTypeByIdRef.current.get(paymentId);
    if (cached) {
      return cached;
    }

    try {
      const payment = await apiService.getPayment(paymentId);
      if (!payment?.type) {
        return undefined;
      }
      paymentTypeByIdRef.current.set(paymentId, payment.type);
      return payment.type;
    } catch {
      return undefined;
    }
  }, []);

  const openPaymentPage = useCallback(
    async (paymentId: number, type?: 'Income' | 'Expense', options?: { returnTo?: PaymentReturnContext }) => {
      if (!permissions.payments.canView || !(paymentId > 0)) {
        return;
      }

      if (type) {
        paymentTypeByIdRef.current.set(paymentId, type);
      }

      const resolvedType = type ?? await resolvePaymentType(paymentId);
      setPaymentReturnContext(options?.returnTo ?? null);
      setSelectedPaymentId(paymentId);
      setActiveTab(
        resolvedType === 'Expense'
          ? 'paymentsExpense'
          : resolvedType === 'Income'
            ? 'paymentsIncome'
            : activeTab === 'paymentsIncome' || activeTab === 'paymentsExpense'
              ? activeTab
              : 'payments',
      );
    },
    [permissions.payments.canView, activeTab, resolvePaymentType],
  );

  const openJournalPayment = (tab: MoneyJournalTab) => (id: number, type: 'Income' | 'Expense') => {
    void openPaymentPage(id, type, { returnTo: { tab } });
  };

  const handlePaymentRouteExit = useCallback(() => {
    setSelectedPaymentId(null);
    if (paymentReturnContext?.tab === 'userDetail') {
      if (paymentReturnContext.owner.isCurrent()) {
        setSelectedUserId(paymentReturnContext.userId);
        setBalanceReturn(paymentReturnContext);
        setActiveTab('userDetail');
      }
    } else if (paymentReturnContext && permissions.payments.canView) {
      setReturnToCashflow(paymentReturnContext.tab === 'moneyTotal');
      setActiveTab(paymentReturnContext.tab);
    }
    setPaymentReturnContext(null);
  }, [paymentReturnContext, permissions.payments.canView]);

  const openRelatedCase = useCallback(
    (caseId: number, clientId?: number | null) => {
      if (caseId > 0 && permissions.cases.canView) {
        setSelectedCaseId(caseId);
        setCaseReturnTab(activeTab === 'caseDetail' ? 'cases' : activeTab);
        setActiveTab('caseDetail');
        return;
      }

      if (clientId) {
        handleOpenClient(clientId, caseId);
      }
    },
    [activeTab, handleOpenClient, permissions.cases.canView],
  );

  const openCaseDetailSection = useCallback(
    (caseId: number, section: 'tasks' | 'documents' | 'court' | 'workOrder' | 'postal') => {
      if (!permissions.cases.canView || !(caseId > 0)) {
        return;
      }

      setCaseNavigation({ caseId, view: { tab: section } });
      setSelectedCaseId(caseId);
      setCaseReturnTab(activeTab === 'caseDetail' ? 'cases' : activeTab);
      setActiveTab('caseDetail');
    },
    [activeTab, permissions.cases.canView],
  );

  const openRequestCaseTasks = useCallback((caseId: number) => {
    if (!user || !permissionsLoaded || !Number.isSafeInteger(caseId) || caseId <= 0 || !permissions.cases.canView || !permissions.tasks.canView) return;
    // Start from a clean case route: a request deep-link must not travel to the task context.
    window.history.replaceState({}, document.title, `/cases/${caseId}?ppCaseTab=tasks`);
    openCaseDetailSection(caseId, 'tasks');
  }, [openCaseDetailSection, permissions.cases.canView, permissions.tasks.canView, permissionsLoaded, user]);

  const openTaskDetail = useCallback(
    (taskId: number, options?: { returnTo?: Tab | null; openChat?: boolean; caseConversation?: CaseConversationPosition }) => {
      if (!permissions.tasks.canView || !(taskId > 0)) {
        return;
      }

      const position = options?.caseConversation;
      if (position) {
        const owner = captureCaseTask();
        if (!owner || !selectedCaseId || !permissions.cases.canView || options?.returnTo !== 'caseDetail') return;
        setCaseTaskEntry({ owner, caseId: selectedCaseId, position, taskId, openChat: options.openChat === true });
      } else {
        setCaseTaskEntry(null);
      }
      unreadCardReturn.current = null;
      setTaskReturnTab(options?.returnTo ?? null);
      setSelectedTaskId(taskId);
      setActiveTab('tasks');
    },
    [captureCaseTask, permissions.cases.canView, permissions.tasks.canView, selectedCaseId],
  );

  const handleOpenUnreadRecord = useCallback((section: MenuUnreadSection, id: number, reopen?: () => boolean) => {
    if (section === 'messages') {
      if (!user?.id) return;
      const userId = user.id;
      unreadCardReturn.current = null;
      setUnreadMessengerRequest((previous) => ({ userId, threadId: id, sequence: (previous?.sequence ?? 0) + 1 }));
      setActiveTab('messenger');
      return;
    }

    if (!(id > 0)) return;
    if (section === 'tasks') {
      if (!permissions.tasks.canView) return;
      openTaskDetail(id);
    } else {
      if (!permissions.accounts.canView) return;
      openInvoicePage(id);
    }
    unreadCardReturn.current = reopen ? { section, id, returnTo: activeTab, reopen } : null;
  }, [activeTab, openTaskDetail, openInvoicePage, permissions.accounts.canView, permissions.tasks.canView, user?.id]);

  const handleRouteTaskChange = useCallback((taskId: number | null) => {
    setSelectedTaskId(taskId);
    setCaseTaskEntry(null);
    if (taskId === null) {
      if (!restoreUnreadRegister('tasks') && taskReturnTab) {
        if (currentCaseTask?.owner.isCurrent()) {
          setCaseNavigation({ caseId: currentCaseTask.caseId, owner: currentCaseTask.owner, view: {
            tab: 'conversation', conversationPosition: currentCaseTask.position,
          } });
        }
        setActiveTab(taskReturnTab);
      }
      setTaskReturnTab(null);
    }
  }, [currentCaseTask, restoreUnreadRegister, taskReturnTab]);

  const openTaskBillingInvoiceDraft = useCallback((draft: InvoiceEditorDraftState) => {
    if (!permissions.accounts.canCreate) {
      toast.error('Недостаточно прав для создания доходного счёта.');
      return;
    }

    setSelectedInvoiceId(null);
    setTaskBillingAnalysis((current) => current ? { ...current, open: false } : null);
    setBillingInvoiceDraftOwnerId(activeTab === 'tasksWithoutInvoice' ? user?.id ?? null : null);
    setCaseInvoiceCreateDraft({ key: Date.now(), draft });
    setActiveTab('accountsIncome');
  }, [activeTab, permissions.accounts.canCreate, toast, user?.id]);

  const applyActReturnContext = useCallback((context: ActReturnContext) => {
    setActReturnContext(context);
    if (context.tab === 'acts' || context.tab === 'actsIncome' || context.tab === 'actsExpense') {
      setActReturnTab(context.tab);
    } else {
      setActReturnTab('acts');
    }
  }, []);

  const openActDetail = useCallback((actId: number, context: ActReturnContext) => {
    if (!permissions.acts.canView || !(actId > 0)) {
      return;
    }

    setSelectedActId(actId);
    setActCreateInitialValues(null);
    setActCreateInvoiceSeed(null);
    applyActReturnContext(context);
    setActiveTab('actDetail');
  }, [applyActReturnContext, permissions.acts.canView]);

  const openActCreate = useCallback((options?: {
    initialValues?: Partial<ActInput> & { amount?: number | null };
    invoiceSeed?: Invoice | null;
    returnTo?: ActReturnContext;
  }) => {
    if (!permissions.acts.canCreate) {
      return;
    }

    setSelectedActId(null);
    setActCreateInitialValues(options?.initialValues ?? null);
    setActCreateInvoiceSeed(options?.invoiceSeed ?? null);
    applyActReturnContext(options?.returnTo ?? { tab: 'acts' });
    setActiveTab('actCreate');
  }, [applyActReturnContext, permissions.acts.canCreate]);

  const handleActBack = useCallback(() => {
    setActCreateInitialValues(null);
    setActCreateInvoiceSeed(null);
    setSelectedActId(null);

    if (actReturnContext.tab === 'clientDetail') {
      setSelectedClientId(actReturnContext.clientId);
      setInitialClientSection(actReturnContext.section);
      setActiveTab('clientDetail');
      return;
    }

    if (actReturnContext.tab === 'contractDetail') {
      setSelectedContractId(actReturnContext.contractId);
      setActiveTab('contractDetail');
      return;
    }

    if (
      actReturnContext.tab === 'accounts'
      || actReturnContext.tab === 'accountsIncome'
      || actReturnContext.tab === 'accountsExpense'
    ) {
      setSelectedInvoiceId(actReturnContext.invoiceId ?? null);
      setActiveTab(actReturnContext.tab);
      return;
    }

    setActiveTab(actReturnContext.tab);
  }, [actReturnContext]);

  const handleActCreated = useCallback((act: Act) => {
    openActDetail(act.id, actReturnContext);
  }, [actReturnContext, openActDetail]);

  const handleOpenProfile = useCallback(() => {
    setActiveTab('profile');
  }, []);

  const handleOpenNotifications = useCallback(() => {
    setActiveTab('notifications');
  }, []);

  const handleOpenAppVersion = useCallback(() => {
    setAppVersionOpenSignal((value) => value + 1);
  }, []);

  const handleCreateUser = useCallback(() => {
    setSelectedUserId(null);
    setBalanceReturn(null);
    setActiveTab('userDetail');
  }, []);

  const handleEditUser = useCallback((userId: number) => {
    setSelectedUserId(userId);
    setBalanceReturn(null);
    setActiveTab('userDetail');
  }, []);

  const handleUserSaved = useCallback((nextUser: AppUser) => {
    setSelectedUserId(nextUser.id);
    setActiveTab('userDetail');
  }, []);

  const handleBackToUsers = useCallback(() => {
    setSelectedUserId(null);
    setActiveTab('users');
  }, []);

  const handleTabChange = useCallback(
    (tab: Tab) => {
      if (!canViewTab(tab)) {
        return;
      }

      unreadCardReturn.current = null;
      setUnreadMessengerRequest(null);
      setReturnToCashflow(false);
      setPaymentReturnContext(null);
      if (tab !== 'userDetail') {
        setSelectedUserId(null);
      }

      if (tab !== 'legalEntities' && (!CONTACT_DIRECTORY_TABS.has(tab) || tab !== activeTab)) {
        setSelectedLegalEntityId(null);
      }

      if (tab !== 'accounts' && tab !== 'accountsIncome' && tab !== 'accountsExpense') {
        setSelectedInvoiceId(null);
      }
      if (tab !== 'accountsIncome') setBillingInvoiceDraftOwnerId(null);
      if (tab !== activeTab) setTaskBillingOrganization(null);

      if (tab !== 'payments' && tab !== 'paymentsIncome' && tab !== 'paymentsExpense') {
        setSelectedPaymentId(null);
      } else if (tab !== activeTab) {
        setSelectedPaymentId(null);
      }

      if (tab !== 'tasks' && tab !== 'tasksApprovals' && tab !== 'tasksControl' && tab !== 'tasksUntriaged') {
        setSelectedTaskId(null);
        setTaskReturnTab(null);
      } else if (tab !== activeTab) {
        setSelectedTaskId(null);
        setTaskReturnTab(null);
      }

      if (tab !== 'contractDetail') {
        setContractReturnTab(null);
      }

      if (tab !== 'actDetail') {
        setSelectedActId(null);
      }

      if (tab !== 'actCreate') {
        setActCreateInitialValues(null);
        setActCreateInvoiceSeed(null);
      }

      setActiveTab(tab);
    },
    [activeTab, canViewTab],
  );

  const restoreRoute = useCallback((tab: Tab, fromUrl: boolean) => {
    unreadCardReturn.current = null;
    setCaseTaskEntry(null);
    paymentTypeByIdRef.current.clear();
    setUnreadMessengerRequest(null);
    setSelectedClientId(fromUrl && tab === 'clientDetail' ? getInitialClientId() : null);
    setSelectedUserId(fromUrl && tab === 'userDetail' ? getInitialUserId() : null);
    setSelectedInvoiceId(fromUrl ? getInitialInvoiceId() : null);
    setSelectedPaymentId(fromUrl ? getInitialPaymentId() : null);
    setSelectedTaskId(fromUrl ? getInitialTaskId() : null);
    setSelectedLegalEntityId(fromUrl && tab === 'legalEntities' ? getInitialLegalEntityId() : null);
    setSelectedRequestId(fromUrl && tab === 'requests' ? initialRequestId() : null);
    const caseId = fromUrl ? getPathCaseId() : null;
    const caseTab = caseId ? getInitialCaseDetailTab() : null;
    setSelectedCaseId(caseId);
    setCaseNavigation(caseId && caseTab ? { caseId, view: { tab: caseTab } } : null);
    setSelectedContractId(fromUrl ? getInitialContractId() : null);
    setSelectedActId(fromUrl ? getInitialActId() : null);
    setInitialCaseId('all');
    setInitialClientSection(undefined);
    setBalanceReturn(null);
    setCaseReturnTab('cases');
    const actReturn = fromUrl ? getInitialActReturnTab() ?? 'acts' : 'acts';
    setActReturnTab(actReturn);
    setActReturnContext({ tab: actReturn });
    setPaymentReturnContext(null);
    setReturnToCashflow(false);
    setInvoiceReturnContext(null);
    setCaseInvoiceCreateDraft(null);
    setCasePaymentCreateDraft(null);
    setActCreateInitialValues(null);
    setActCreateInvoiceSeed(null);
    setClientReturnTab(null);
    setTaskReturnTab(null);
    setTaskBillingAnalysis(null);
    setTaskBillingOrganization(null);
    setBillingInvoiceDraftOwnerId(null);
    setContractReturnTab(fromUrl ? getInitialContractReturnTab() : null);
    setActiveTab(tab);
  }, []);

  const onMenuNavigation = useCallback((tab: Tab) => {
    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id || !canViewTab(tab) || tab === activeTab) return;
    if (hasOpenRouteEditor(activeTab)) {
      toast.error('Сначала сохраните изменения или закройте форму.');
      return;
    }
    pushAppRoute(getTabHref(tab), user.id);
    restoreRoute(tab, false);
  }, [activeTab, canViewTab, loading, permissionsLoaded, restoreRoute, routeOwnerId, toast, user]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      if (routeOwnerId !== null) setRouteOwnerId(null);
      return;
    }
    if (!permissionsLoaded) return;
    if (routeOwnerId === user.id) {
      // StrictMode can replay the initial effect before the owner update commits.
      hasEstablishedRouteOwner.current = true;
      return;
    }
    const entry = appHistoryEntry();
    const switchingOwner = hasEstablishedRouteOwner.current || Boolean(entry && entry.ppOwnerId !== user.id);
    if (switchingOwner) {
      // A replacement keeps its position in the browser's stack. Only the
      // position survives a change of employee, never the former URL or state.
      const ppStep = entry?.ppStep ?? committedRoute.current?.entry.ppStep ?? 0;
      window.history.replaceState({ ppOwnerId: user.id, ppStep }, document.title, '/');
      committedRoute.current = null;
      restoreRoute(getStoredLastTab(user.id), false);
    } else {
      setActiveTab(getInitialTab(user.id));
    }
    setRouteOwnerId(user.id);
  }, [loading, permissionsLoaded, restoreRoute, routeOwnerId, user]);

  useEffect(() => {
    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id) return;
    const onPopState = (event: PopStateEvent) => {
      const entry = appHistoryEntry();
      const previous = committedRoute.current;
      const sameOwner = entry?.ppOwnerId === user.id;
      const target = sameOwner ? getInitialTab(user.id) : getStoredLastTab(user.id);
      const allowed = canViewTab(target);
      const href = window.location.pathname + window.location.search + window.location.hash;
      if (sameOwner && allowed && previous?.href === href && previous.entry.ppStep === entry?.ppStep) {
        // A compensating history.go must not recreate the open card.
        window.history.replaceState(previous.entry, '', href);
        if (hasOpenRouteEditor(activeTab)) toast.error('Сначала сохраните изменения или закройте форму.');
        event.stopImmediatePropagation();
        return;
      }

      // popstate fires after the browser has moved. Undo that move without
      // unmounting an open editor or truncating the forward stack.
      if (previous && previous.entry.ppOwnerId === user.id && canViewTab(activeTab)
        && hasOpenRouteEditor(activeTab)) {
        event.stopImmediatePropagation();
        const delta = sameOwner && entry ? previous.entry.ppStep - entry.ppStep : 0;
        if (delta && Math.abs(delta) < window.history.length) {
          window.history.go(delta);
          return;
        }
        window.history.replaceState(previous.entry, '', previous.href);
        toast.error('Сначала сохраните изменения или закройте форму.');
        return;
      }

      const tab = allowed ? target : target === 'tasksCalendar' && canViewTab('tasks')
        ? 'tasks' : selectAccessibleFallbackTab(accessibleMenuTabs);
      const restoreDetails = sameOwner && allowed;
      const state = { ppOwnerId: user.id, ppStep: entry?.ppStep ?? 0 };
      const path = restoreDetails ? href : getTabHref(tab);
      if (!restoreDetails) event.stopImmediatePropagation();
      window.history.replaceState(state, '', path);
      committedRoute.current = { entry: state, href: path };
      // Settings owns the nested section, channel and integration history.
      if (restoreDetails && tab === activeTab && tab === 'settings') return;
      restoreRoute(tab, restoreDetails);
    };
    const onNestedRoute = () => {
      const entry = appHistoryEntry();
      if (entry?.ppOwnerId === user.id) {
        committedRoute.current = { entry, href: window.location.pathname + window.location.search + window.location.hash };
      }
    };
    window.addEventListener(NESTED_ROUTE_CHANGED, onNestedRoute);
    window.addEventListener('popstate', onPopState, true);
    return () => {
      window.removeEventListener(NESTED_ROUTE_CHANGED, onNestedRoute);
      window.removeEventListener('popstate', onPopState, true);
    };
  }, [accessibleMenuTabs, activeTab, canViewTab, loading, permissionsLoaded, restoreRoute, routeOwnerId, toast, user]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id) {
      return;
    }

    if (!canViewTab(activeTab)) {
      window.history.replaceState({}, document.title, '/');
      return;
    }
    const originalCaseId = getPathCaseId();
    const url = new URL(window.location.href);
    if (activeTab === 'profile' || activeTab === 'userDetail') {
      url.pathname = '/';
    } else if (activeTab === 'clients') {
      url.pathname = '/clients';
    } else if (activeTab === 'cases') {
      url.pathname = '/cases';
    } else if (activeTab === 'courtCases') {
      url.pathname = '/court-cases';
    } else if (activeTab === 'caseDetail') {
      url.pathname = selectedCaseId ? `/cases/${selectedCaseId}` : '/cases';
    } else if (activeTab === 'notifications') {
      url.pathname = '/notifications';
    } else if (activeTab === 'tasks') {
      url.pathname = selectedTaskId ? `/tasks/${selectedTaskId}` : '/tasks';
    } else if (activeTab === 'tasksControl') {
      url.pathname = '/tasks/control';
    } else if (activeTab === 'tasksUntriaged') {
      url.pathname = '/tasks/untriaged';
    } else if (activeTab === 'tasksApprovals') {
      url.pathname = '/tasks/approvals';
    } else if (activeTab === 'tasksCalendar') {
      url.pathname = '/tasks/calendar';
    } else if (activeTab === 'notes') {
      url.pathname = '/notes';
    } else if (activeTab === 'clientDetail') {
      url.pathname = selectedClientId ? `/clients/${selectedClientId}` : '/clients';
    } else if (activeTab === 'accounts' || activeTab === 'accountsIncome' || activeTab === 'accountsExpense') {
      url.pathname = selectedInvoiceId ? `/invoices/${selectedInvoiceId}` : '/invoices';
    } else if (activeTab === 'payments' || activeTab === 'paymentsIncome' || activeTab === 'paymentsExpense') {
      url.pathname = selectedPaymentId ? `/payments/${selectedPaymentId}` : '/payments';
    } else if (activeTab === 'acts' || activeTab === 'actsIncome' || activeTab === 'actsExpense') {
      url.pathname = '/acts';
    } else if (activeTab === 'actCreate') {
      url.pathname = '/acts/new';
    } else if (activeTab === 'actDetail') {
      url.pathname = selectedActId ? `/acts/${selectedActId}` : '/acts';
    } else if (activeTab === 'contracts') {
      url.pathname = '/contracts';
    } else if (activeTab === 'contractDetail') {
      url.pathname = selectedContractId ? `/contracts/${selectedContractId}` : '/contracts';
    } else if (/^\/clients(?:\/\d+)?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/cases(?:\/\d+)?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/court-cases\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/notifications\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/tasks(?:\/(?:\d+|calendar|approvals|control|untriaged))?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/notes\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/invoices(?:\/\d+)?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/payments(?:\/\d+)?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/acts(?:\/(?:new|\d+))?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    } else if (/^\/contracts(?:\/\d+)?\/?$/i.test(url.pathname)) {
      url.pathname = '/';
    }

    if (TABS_WITH_QUERY_ROUTE.has(activeTab)) {
      url.searchParams.set('ppTab', activeTab);
    } else {
      url.searchParams.delete('ppTab');
    }

    if (activeTab === 'contractDetail' && contractReturnTab) {
      url.searchParams.set('ppReturnTab', contractReturnTab);
    } else if ((activeTab === 'actDetail' || activeTab === 'actCreate') && actReturnTab !== 'acts') {
      url.searchParams.set('ppReturnTab', actReturnTab);
    } else {
      url.searchParams.delete('ppReturnTab');
    }

    if (activeTab === 'userDetail' && selectedUserId) {
      url.searchParams.set('userId', String(selectedUserId));
    } else {
      url.searchParams.delete('userId');
    }
    if (activeTab !== 'caseDetail' || originalCaseId !== selectedCaseId) url.searchParams.delete('ppCaseTab');
    if (activeTab === 'requests' && selectedRequestId) url.searchParams.set('requestId', String(selectedRequestId));
    else {
      url.searchParams.delete('requestId');
      if (selectedRequestId) setSelectedRequestId(null);
    }
    url.searchParams.delete('summary');
    if (activeTab !== 'legalEntities') url.searchParams.delete('ppLegalEntityId');
    if (activeTab !== 'settings') {
      url.searchParams.delete('settingsSection');
      url.searchParams.delete('integrationTab');
      url.searchParams.delete('notificationChannel');
      url.searchParams.delete('notificationSender');
      if (url.hash === '#completed-task-calendar' || url.hash.startsWith('#security-session=')) url.hash = '';
    }

    const current = appHistoryEntry() ?? committedRoute.current?.entry;
    const entry = current?.ppOwnerId === user.id ? current : { ppOwnerId: user.id, ppStep: 0 };
    const href = url.pathname + url.search + url.hash;
    committedRoute.current = { entry, href };
    if (href !== window.location.pathname + window.location.search + window.location.hash
      || window.history.state?.ppOwnerId !== entry.ppOwnerId || window.history.state?.ppStep !== entry.ppStep
      || Object.keys(window.history.state).length !== 2) {
      window.history.replaceState(entry, document.title, href);
    }
  }, [
    activeTab,
    actReturnTab,
    canViewTab,
    selectedRequestId,
    contractReturnTab,
    loading,
    permissionsLoaded,
    routeOwnerId,
    selectedActId,
    selectedCaseId,
    selectedClientId,
    selectedContractId,
    selectedInvoiceId,
    selectedPaymentId,
    selectedTaskId,
    selectedUserId,
    user,
  ]);

  useEffect(() => {
    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id) {
      return;
    }

    try {
      if (activeTab !== 'notifications' && canViewTab(activeTab)) {
        const key = getLastTabStorageKey(user.id);
        if (key) localStorage.setItem(key, activeTab);
      }
    } catch {
      // ignore storage issues
    }
  }, [activeTab, canViewTab, loading, permissionsLoaded, routeOwnerId, user]);

  useEffect(() => {
    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id) {
      return;
    }

    if (activeTab === 'clientDetail' && !selectedClientId) {
      setActiveTab(canViewTab('clients') ? 'clients' : selectAccessibleFallbackTab(accessibleMenuTabs));
      return;
    }

    if (activeTab === 'caseDetail' && !selectedCaseId) {
      setActiveTab(canViewTab('cases') ? 'cases' : selectAccessibleFallbackTab(accessibleMenuTabs));
      return;
    }

    if (canViewTab(activeTab)) {
      return;
    }

    if (activeTab === 'tasksCalendar' && canViewTab('tasks')) {
      setActiveTab('tasks');
      return;
    }

    if (activeTab === 'clientDetail') {
      setSelectedClientId(null);
    }

    if (activeTab === 'userDetail') {
      setSelectedUserId(null);
    }

    try {
      const key = getLastTabStorageKey(user.id);
      if (key) localStorage.removeItem(key);
    } catch {
      // ignore storage issues
    }

    const fallback = selectAccessibleFallbackTab(accessibleMenuTabs);
    setActiveTab(fallback);
  }, [activeTab, accessibleMenuTabs, canViewTab, loading, permissionsLoaded, routeOwnerId, selectedCaseId, selectedClientId, user]);

  useEffect(() => {
    if (!user || routeOwnerId !== user.id) {
      return;
    }

    void logActivity({
      category: 'navigation',
      action: 'open_tab',
      section: activeTab,
      description: `Открыт раздел: ${tabNames[activeTab] ?? activeTab}`,
      status: 'Info',
    });
  }, [activeTab, logActivity, routeOwnerId, tabNames, user]);

  useEffect(() => {
    if (!user) {
      return;
    }

    const sendHeartbeat = () => {
      void apiService.sendUserActivityHeartbeat().catch(() => {
        // Heartbeat is auxiliary and should not interrupt the user's work.
      });
    };

    sendHeartbeat();
    const intervalId = window.setInterval(sendHeartbeat, 120000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user]);

  const hardSignOut = () => {
    try {
      localStorage.removeItem('pp_token');
      localStorage.removeItem('auth_token');
      localStorage.removeItem('pp.jwt');
      sessionStorage.removeItem('auth_token');
    } catch {
      // ignore
    }

    location.reload();
  };

  const renderNoAccess = useCallback(
    (message: string) => (
      <div className="p-8">
        <div className="mx-auto max-w-4xl rounded-3xl border border-red-200 bg-red-50 p-6 text-center">
          <h2 className="mb-2 text-xl font-bold text-red-900">Доступ ограничен</h2>
          <p className="text-red-700">{message}</p>
        </div>
      </div>
    ),
    [],
  );

  const renderPageLoader = () => (
    <div className="p-8">
      <div className="mx-auto max-w-4xl rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto inline-block h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
        <p className="mt-4 text-sm text-slate-600">Загружаем раздел...</p>
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="inline-block h-12 w-12 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
          <p className="mt-4 text-slate-600">Загрузка...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    if (authView === 'register') {
      return <Register onSuccess={() => setAuthView('awaiting')} onBackToLogin={() => setAuthView('login')} />;
    }

    if (authView === 'awaiting') {
      return <AwaitingApproval onBackToLogin={() => setAuthView('login')} />;
    }

    return <Login onShowRegister={() => setAuthView('register')} onPendingApproval={() => setAuthView('awaiting')} />;
  }

  const entry = appHistoryEntry();
  if (routeOwnerId !== user.id && (hasEstablishedRouteOwner.current || (entry && entry.ppOwnerId !== user.id))) return renderPageLoader();

  if (!user.isApproved) {
    return <AwaitingApproval onBackToLogin={hardSignOut} />;
  }

  if (!user.isActive) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50 p-4">
        <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-xl">
          <h1 className="mb-2 text-2xl font-bold text-slate-900">Доступ ограничен</h1>
          <p className="mb-6 text-slate-600">
            Ваш аккаунт отключен. Обратитесь к администратору системы.
          </p>
          <button
            onClick={hardSignOut}
            className="w-full rounded-lg bg-slate-900 px-4 py-3 font-medium text-white transition-all hover:bg-slate-800"
          >
            Выйти
          </button>
        </div>
      </div>
    );
  }

  const renderContactDirectory = (initialScope: ContactScope, returnTab: Tab) => (
    selectedLegalEntityId ? (
      <LegalEntities
        initialLegalEntityId={selectedLegalEntityId}
        detailOnly
        onDetailClose={() => setSelectedLegalEntityId(null)}
      />
    ) : (
      <PhoneContacts
        initialScope={initialScope}
        onScopeChange={handleContactScopeChange}
        onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: returnTab } })}
        onOpenLegalEntity={handleOpenLegalEntity}
      />
    )
  );

  const renderContent = () => {
    switch (activeTab) {
      case 'workspace':
        return <WorkspaceSection />;

      case 'calendar':
        return permissions.calendar.canView
          ? <Calendar onOpenClient={handleOpenCalendarClient} onOpenUser={isAdminRole ? handleEditUser : undefined} />
          : renderNoAccess('Раздел календаря недоступен для вашей роли.');

      case 'notifications':
        return (
          <NotificationCenter
            onOpenChat={(threadId) => handleOpenUnreadRecord('messages', threadId)}
            onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'notifications' }) : undefined}
            onOpenCase={permissions.cases.canView ? openRelatedCase : undefined}
            onOpenCaseDocument={permissions.cases.canView ? (caseId) => openCaseDetailSection(caseId, 'documents') : undefined}
            onOpenCasePostal={permissions.cases.canView ? (caseId) => openCaseDetailSection(caseId, 'postal') : undefined}
            onOpenPayment={permissions.payments.canView ? (paymentId, paymentType) => openPaymentPage(paymentId, paymentType) : undefined}
            onOpenInvoice={permissions.accounts.canView ? (invoiceId) => openInvoicePage(invoiceId, { returnTo: { tab: 'notifications' } }) : undefined}
            onOpenAct={permissions.acts.canView ? (actId) => openActDetail(actId, { tab: 'notifications' }) : undefined}
            onOpenContract={permissions.contracts.canView ? (contractId) => openContractDetail(contractId, { returnTo: 'notifications' }) : undefined}
          />
        );

      case 'messenger': {
        const request = unreadMessengerRequest?.userId === user?.id ? unreadMessengerRequest : null;
        return <InternalMessenger key={request?.sequence ?? 'messenger'} initialThreadId={request?.threadId}
          onOpenTask={(taskId) => openTaskDetail(taskId, { returnTo: 'messenger' })} />;
      }

      case 'payroll':
        return isAdminRole
          ? <PayrollSection />
          : renderNoAccess('Раздел зарплаты доступен только администратору.');

      case 'tasks':
        return permissions.tasks.canView
          ? (
              <TaskJournal
                key="tasks-list"
                overdueFilterSignal={overdueTaskFilterSignal}
                routeTaskId={selectedTaskId}
                openRouteTaskChat={currentCaseTask?.openChat}
                routeTaskChatMessageId={currentCaseTask?.openChat ? currentCaseTask.position.messageId : undefined}
                onRouteTaskChange={handleRouteTaskChange}
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Журнал задач недоступен для вашей роли.');

      case 'tasksControl':
        return permissions.tasks.canView
          ? (
              <TaskJournal
                key="tasks-control"
                underControlOnly
                onRouteTaskChange={handleRouteTaskChange}
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Журнал задач недоступен для вашей роли.');

      case 'tasksUntriaged':
        return permissions.tasks.canView
          ? (
              <TaskJournal
                key="tasks-untriaged"
                mode="untriaged"
                onRouteTaskChange={handleRouteTaskChange}
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Журнал задач недоступен для вашей роли.');

      case 'tasksApprovals':
        return permissions.tasks.canView
          ? (
              <TaskJournal
                key="tasks-approvals"
                mode="approvals"
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Согласования задач недоступны для вашей роли.');

      case 'tasksCalendar':
        return canViewTab('tasksCalendar')
          ? (
              <TaskJournal
                key="tasks-calendar"
                initialView="calendar"
                onRouteTaskChange={handleRouteTaskChange}
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Календарь задач недоступен для вашей роли.');

      case 'notes':
        return permissions.notes.canView
          ? <StickyNotes />
          : renderNoAccess('Раздел заметок недоступен для вашей роли.');

      case 'reports':
        return permissions.reports.canView
          ? (
              <Reports
                onOpenCase={permissions.cases.canView ? (caseId) => {
                  setSelectedCaseId(caseId);
                  setCaseReturnTab('reports');
                  setActiveTab('caseDetail');
                } : undefined}
                onOpenCaseSection={permissions.cases.canView ? openCaseDetailSection : undefined}
                onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'reports' }) : undefined}
              />
            )
          : renderNoAccess('Просмотр отчетов недоступен для вашей роли.');

      case 'calculator':
        return permissions.calculator.canView
          ? <Calculator onOpenPayment={permissions.payments.canView ? (paymentId, paymentType) => { void openPaymentPage(paymentId, paymentType); } : undefined} />
          : renderNoAccess('Калькулятор недоступен для вашей роли.');

      case 'legalEntities':
        return permissions.legalEntities.canView
          ? (
              <LegalEntities
                initialLegalEntityId={selectedLegalEntityId}
                onInitialLegalEntityHandled={() => {
                  setSelectedLegalEntityId(null);
                  const url = new URL(window.location.href);
                  url.searchParams.delete('ppLegalEntityId');
                  window.history.replaceState(window.history.state, '', url);
                }}
                onOpenCase={openRelatedCase}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'legalEntities' })}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'legalEntities' } })
                }
                onOpenAct={(id) => openActDetail(id, { tab: 'legalEntities' })}
                onOpenPayment={openPaymentPage}
              />
            )
          : renderNoAccess('Раздел юридических лиц недоступен для вашей роли.');

      case 'requests':
        return user && permissionsLoaded && permissions.requests?.canView
          ? (
              <SalesRequestsPage
                requestAccessKey={JSON.stringify([user.role?.id, user.departmentId, user.department, user.companyIds,
                  permissions.requests.viewScope, permissions.accounts.canView, permissions.accounts.viewScope,
                  permissions.tasks.canView, permissions.tasks.viewScope, permissions.cases.canView, permissions.cases.viewScope])}
                allowCreate={permissions.requests?.canCreate === true}
                allowEdit={permissions.requests?.canEdit === true}
                allowAnalytics={isAdminRole || permissions.requests?.canViewAnalytics === true}
                allowConfigure={isAdminRole}
                initialRequestId={selectedRequestId}
                onDetailClose={() => setSelectedRequestId(null)}
                currentUserId={user?.id ?? null}
                canOpenTasks={Boolean(user && permissionsLoaded && permissions.tasks.canView)}
                onOpenCaseTasks={user && permissionsLoaded && permissions.cases.canView && permissions.tasks.canView ? openRequestCaseTasks : undefined}
              />
            )
          : renderNoAccess('Раздел заявок недоступен для вашей роли.');

      case 'cases':
        return permissions.cases.canView
          ? (
              <CasesRegistry
                allowCreate={permissions.cases.canCreate}
                onOpenCase={(caseId) => {
                  setSelectedCaseId(caseId);
                  setCaseReturnTab('cases');
                  setActiveTab('caseDetail');
                }}
                onOpenClient={(clientId, caseId) =>
                  handleOpenClient(clientId, caseId, { returnTo: { tab: 'cases' } })
                }
                onOpenLegalEntity={(legalEntityId) => {
                  if (!permissions.legalEntities.canView) {
                    toast.error('Доступ к карточке юридического лица запрещен.');
                    return;
                  }

                  setSelectedLegalEntityId(legalEntityId);
                  setActiveTab('legalEntities');
                }}
                onOpenCaseFinance={(caseItem) => {
                  if (caseItem.clientId) {
                    handleOpenClient(caseItem.clientId, caseItem.id, { returnTo: { tab: 'cases' }, section: 'payments' });
                    return;
                  }

                  if (caseItem.legalEntityId) {
                    if (!permissions.legalEntities.canView) {
                      toast.error('Доступ к карточке юридического лица запрещен.');
                      return;
                    }

                    setSelectedLegalEntityId(caseItem.legalEntityId);
                    setActiveTab('legalEntities');
                  }
                }}
              />
            )
          : renderNoAccess('Реестр дел недоступен для вашей роли.');

      case 'courtCases':
        return permissions.cases.canView
          ? (
              <CourtCasesRegistry
                allowCreate={permissions.cases.canCreate}
                allowAssign={permissions.cases.canEdit && permissions.cases.viewScope === 'all'}
                ownerScopes={[
                  ...(permissions.clients.canView ? ['client' as const] : []),
                  ...(permissions.legalEntities.canView ? ['legalEntity' as const] : []),
                ]}
                onOpenCaseCourt={(caseId) => {
                  setCaseNavigation({ caseId, view: { tab: 'court', courtOverview: true } });
                  setSelectedCaseId(caseId);
                  setCaseReturnTab('courtCases');
                  setActiveTab('caseDetail');
                }}
              />
            )
          : renderNoAccess('Раздел судебных дел недоступен для вашей роли.');

      case 'caseDetail':
        if (!permissions.cases.canView) {
          return renderNoAccess('Карточка дела недоступна для вашей роли.');
        }

        if (!selectedCaseId) {
          return (
            <CasesRegistry
              allowCreate={permissions.cases.canCreate}
              onOpenCase={(caseId) => {
                setSelectedCaseId(caseId);
                setCaseReturnTab('cases');
                setActiveTab('caseDetail');
              }}
            />
          );
        }

        return (
          <CaseDetailPage
            caseId={selectedCaseId}
            navigation={caseNavigation?.caseId === selectedCaseId && (!caseNavigation.owner || caseNavigation.owner.isCurrent())
              ? caseNavigation.view : undefined}
            onNavigationApplied={consumeCaseNavigation}
            caseAccessKey={JSON.stringify([
              permissionsLoaded, permissions.cases, permissions.clients, permissions.legalEntities, permissions.audit,
              permissions.yandexDisk, permissions.payments, permissions.contracts, permissions.accounts, permissions.acts,
              [...new Set(user.companyIds ?? user.companies?.map(company => company.id))].sort((a, b) => a - b),
            ])}
            caseRefreshKey={taskAccessRevision}
            canLookupContacts={permissionsLoaded && permissions.cases.canView && permissions.cases.canEdit
              && (isAdminRole || permissions.clients.canView)}
            canCreateContact={permissionsLoaded && (isAdminRole || permissions.clients.canCreate)}
            canViewContactLegalEntities={permissionsLoaded && (isAdminRole || permissions.legalEntities.canView)}
            canManageContactResponsible={permissionsLoaded && isAdminRole}
            onOpenTask={permissions.tasks.canView ? (taskId, position) => openTaskDetail(taskId, {
              returnTo: 'caseDetail', caseConversation: position,
            }) : undefined}
            onOpenTaskChat={permissions.tasks.canView ? (taskId, position) => openTaskDetail(taskId, {
              returnTo: 'caseDetail', caseConversation: position, openChat: true,
            }) : undefined}
            canEdit={permissions.cases.canEdit}
            canDelete={permissions.cases.canDelete}
            canViewFinance={permissionsLoaded && permissions.payments.canView === true}
            canExportPayments={permissionsLoaded && permissions.cases.canView === true && permissions.cases.canExport === true
              && permissions.payments.canView === true && permissions.payments.canExport === true}
            canViewInvoices={permissionsLoaded && permissions.accounts.canView}
            canCreateInvoices={permissionsLoaded && permissions.accounts.canView && permissions.accounts.canCreate}
            canExportFinance={permissionsLoaded && permissions.cases.canView && permissions.cases.canExport && permissions.payments.canView && permissions.payments.canExport}
            canViewTasks={permissions.tasks.canView}
            taskAccessKey={JSON.stringify([user?.id, user?.role?.id, user?.departmentId, user?.department, permissions.tasks.canView, permissions.tasks.viewScope, permissions.requests.canView, permissions.requests.viewScope])}
            canCreateTasks={permissions.tasks.canView && permissions.tasks.canCreate}
            canEditTasks={permissions.tasks.canEdit}
            canEditTaskBilling={isAdminRole || permissions.tasks.canEdit || permissions.tasks.canEditOthers}
            taskInvoiceAccessKey={permissions.accounts.canView ? JSON.stringify([user?.id, user?.role?.id, user?.departmentId, user?.companyIds, permissions.accounts]) : null}
            canExportTasks={permissions.tasks.canExport}
            canSendMessenger={isAdminRole}
            canSendToYandexDisk={permissions.cases.canExport && permissions.yandexDisk.canCreate}
            canBindYandexDiskFolder={permissionsLoaded && permissions.cases.canView && permissions.cases.canEdit
              && permissions.yandexDisk.canView && permissions.yandexDisk.canEdit}
            onBack={() => {
              setSelectedCaseId(null);
              setActiveTab(caseReturnTab === 'caseDetail' ? 'cases' : caseReturnTab);
              setCaseReturnTab('cases');
            }}
            backLabel={caseReturnTab === 'tasksWithoutInvoice' ? 'К задачам без счёта'
              : caseReturnTab === 'accountsIncome' && taskBillingAnalysis?.open ? 'К анализу оплаты задач' : undefined}
            onOpenClient={(clientId, caseId) =>
              handleOpenClient(clientId, caseId, { returnTo: { tab: 'caseDetail' } })
            }
            onOpenLegalEntity={handleOpenLegalEntity}
            onOpenFinance={(caseItem) => {
              if (caseItem.clientId) {
                handleOpenClient(caseItem.clientId, caseItem.id, { returnTo: { tab: 'caseDetail' }, section: 'payments' });
                return;
              }

              if (caseItem.legalEntityId) {
                void handleOpenLegalEntity(caseItem.legalEntityId);
              }
            }}
            onCreateInvoice={(caseItem) => {
              if (!permissions.accounts.canView || !permissions.accounts.canCreate) {
                toast.error('Недостаточно прав для создания счета.');
                return;
              }
              setSelectedInvoiceId(null);
              setCaseInvoiceCreateDraft({
                key: Date.now(),
                draft: buildCaseInvoiceCreateDraft(caseItem, 'Income'),
              });
              setActiveTab('accountsIncome');
            }}
            onCreatePayment={(caseItem) => {
              if (!permissions.payments.canView || !permissions.payments.canCreate) {
                toast.error('Недостаточно прав для создания платежа.');
                return;
              }
              setSelectedPaymentId(null);
              setCasePaymentCreateDraft(buildCasePaymentCreateDraft(caseItem, 'Income'));
              setActiveTab('paymentsIncome');
            }}
          />
        );

      case 'clients':
        return permissions.clients.canView
          ? (
              <Clients
                onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'clients' }) : undefined}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'clients' })}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'clients' } })
                }
                onOpenAct={(id) => openActDetail(id, { tab: 'clients' })}
                onOpenPayment={openPaymentPage}
              />
            )
          : renderNoAccess('Раздел клиентов недоступен для вашей роли.');

      case 'contacts':
        return permissions.clients.canView || permissions.legalEntities.canView
          ? renderContactDirectory('all', 'contacts')
          : renderNoAccess('Раздел контактов недоступен для вашей роли.');

      case 'contactsClients':
        return permissions.clients.canView
          ? renderContactDirectory('people', 'contactsClients')
          : renderNoAccess('Раздел контактов недоступен для вашей роли.');

      case 'contactsLegal':
        return permissions.legalEntities.canView
          ? renderContactDirectory('organizations', 'contactsLegal')
          : renderNoAccess('Раздел контактов недоступен для вашей роли.');

      case 'contactsExternal': {
        const contactScope: ContactScope = 'external';

        return permissions.clients.canView
          ? renderContactDirectory(contactScope, 'contactsExternal')
          : renderNoAccess('Раздел контактов недоступен для вашей роли.');
      }

      case 'clientDetail':
        if (!permissions.clients.canView) {
          return renderNoAccess('Просмотр карточки клиента недоступен для вашей роли.');
        }

        if (!selectedClientId) {
          return (
            <Clients
              onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'clients' }) : undefined}
              onOpenContract={(id) => openContractDetail(id, { returnTo: 'clients' })}
              onOpenInvoice={(id, type) =>
                openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'clients' } })
              }
              onOpenAct={(id) => openActDetail(id, { tab: 'clients' })}
              onOpenPayment={openPaymentPage}
            />
          );
        }

        return (
          <ClientDetail
            onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'clientDetail' }) : undefined}
            key={selectedClientId}
            clientId={selectedClientId}
            initialCaseId={initialCaseId}
            initialSection={initialClientSection}
            onOpenCasePage={(caseId) => {
              if (!permissions.cases.canView) {
                toast.error('Доступ к карточке дела запрещен.');
                return;
              }

              setSelectedCaseId(caseId);
              setCaseReturnTab('clientDetail');
              setActiveTab('caseDetail');
            }}
            onOpenInvoicePage={(invoiceId) =>
              openInvoicePage(invoiceId, {
                returnTo: { tab: 'clientDetail', clientId: selectedClientId, section: 'accounts' },
              })
            }
            onOpenActPage={(id, options) =>
              openActDetail(id, {
                tab: 'clientDetail',
                clientId: selectedClientId,
                section: options?.section ?? 'acts',
              })
            }
            onCreateActPage={(initialValues, options) =>
              openActCreate({
                initialValues: {
                  ...initialValues,
                  clientId: initialValues?.clientId ?? selectedClientId,
                  status: initialValues?.status ?? 'Created',
                },
                returnTo: {
                  tab: 'clientDetail',
                  clientId: selectedClientId,
                  section: options?.section ?? 'acts',
                },
              })
            }
            onBack={() => {
              const target = clientReturnTab?.tab ?? 'clients';
              if (target === 'contractDetail' && clientReturnTab?.contractId) {
                setSelectedContractId(clientReturnTab.contractId);
              }
              if (target === 'actDetail' && clientReturnTab?.actId) {
                setSelectedActId(clientReturnTab.actId);
              }
              setActiveTab(target);
              setSelectedClientId(null);
              setInitialClientSection(undefined);
              setClientReturnTab(null);
              void logActivity({
                category: 'clients',
                action: 'back_to_list',
                section: target,
                description: 'Возврат к предыдущему разделу',
                status: 'Info',
              });
            }}
          />
        );

      case 'accounts':
        return permissions.accounts.canView
          ? (
              <Accounts
                routeInvoiceId={selectedInvoiceId}
                onRouteInvoiceChange={handleRouteInvoiceChange}
                onRouteInvoicePageBack={handleBackToClientFromInvoicePage}
                initialCreateDraft={caseInvoiceCreateDraft}
                onInitialCreateDraftHandled={(key) => {
                  setCaseInvoiceCreateDraft((current) => (current?.key === key ? null : current));
                }}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'accounts' } })}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'accounts' })}
                onOpenPayment={openPaymentPage}
                onOpenActPage={(id, options) => openActDetail(id, { tab: 'accounts', invoiceId: options?.invoiceId ?? null })}
                onCreateActPage={(initialValues, options) =>
                  openActCreate({
                    initialValues,
                    invoiceSeed: options?.invoiceSeed ?? null,
                    returnTo: { tab: 'accounts', invoiceId: options?.invoiceId ?? null },
                  })
                }
              />
            )
          : renderNoAccess('Раздел счетов недоступен для вашей роли.');

      case 'tasksWithoutInvoice':
        return permissions.accounts.canView && permissions.tasks.canView
          ? null
          : renderNoAccess('Для просмотра задач без счёта нужен доступ к счетам и журналу задач.');

      case 'accountsIncome':
        return permissions.accounts.canView
          ? (
              <>
              <div hidden={Boolean(permissions.tasks.canView && taskBillingAnalysis?.ownerId === user.id && taskBillingAnalysis.open)}>
              <Accounts
                routeInvoiceId={selectedInvoiceId}
                onRouteInvoiceChange={handleRouteInvoiceChange}
                onRouteInvoicePageBack={handleBackToClientFromInvoicePage}
                defaultType="Income"
                lockType
                onOpenTaskBilling={permissions.tasks.canView ? () => setTaskBillingAnalysis({ ownerId: user.id, open: true }) : undefined}
                onCloseTaskBillingInvoiceDraft={returningToUnbilledFromInvoice ? () => {
                  if (!canReturnToUnbilledRef.current) return;
                  setBillingInvoiceDraftOwnerId(null);
                  setActiveTab('tasksWithoutInvoice');
                } : undefined}
                initialCreateDraft={caseInvoiceCreateDraft}
                onInitialCreateDraftHandled={(key) => {
                  setCaseInvoiceCreateDraft((current) => (current?.key === key ? null : current));
                }}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'accountsIncome' } })}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'accountsIncome' })}
                onOpenPayment={openPaymentPage}
                onOpenActPage={(id, options) =>
                  openActDetail(id, { tab: 'accountsIncome', invoiceId: options?.invoiceId ?? null })
                }
                onCreateActPage={(initialValues, options) =>
                  openActCreate({
                    initialValues,
                    invoiceSeed: options?.invoiceSeed ?? null,
                    returnTo: { tab: 'accountsIncome', invoiceId: options?.invoiceId ?? null },
                  })
                }
              />
              </div>
              </>
            )
          : renderNoAccess('Раздел счетов недоступен для вашей роли.');

      case 'accountsExpense':
        return permissions.accounts.canView
          ? (
              <Accounts
                routeInvoiceId={selectedInvoiceId}
                onRouteInvoiceChange={handleRouteInvoiceChange}
                onRouteInvoicePageBack={handleBackToClientFromInvoicePage}
                defaultType="Expense"
                lockType
                initialCreateDraft={caseInvoiceCreateDraft}
                onInitialCreateDraftHandled={(key) => {
                  setCaseInvoiceCreateDraft((current) => (current?.key === key ? null : current));
                }}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'accountsExpense' } })}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'accountsExpense' })}
                onOpenPayment={openPaymentPage}
                onOpenActPage={(id, options) =>
                  openActDetail(id, { tab: 'accountsExpense', invoiceId: options?.invoiceId ?? null })
                }
                onCreateActPage={(initialValues, options) =>
                  openActCreate({
                    initialValues,
                    invoiceSeed: options?.invoiceSeed ?? null,
                    returnTo: { tab: 'accountsExpense', invoiceId: options?.invoiceId ?? null },
                  })
                }
              />
            )
          : renderNoAccess('Раздел счетов недоступен для вашей роли.');

      case 'installments':
        return permissions.accounts.canView
          ? <Installments />
          : renderNoAccess('Раздел рассрочки недоступен для вашей роли.');

      case 'acts':
        return permissions.acts.canView
          ? (
              <Acts
                onOpenAct={(id) => openActDetail(id, { tab: 'acts' })}
                onCreateActPage={(initialValues) => openActCreate({ initialValues, returnTo: { tab: 'acts' } })}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'acts' } })}
                onOpenInvoiceEditor={(id) => openInvoicePage(id, { returnTo: { tab: 'acts' } })}
              />
            )
          : renderNoAccess('Раздел актов недоступен для вашей роли.');

      case 'actsIncome':
        return permissions.acts.canView
          ? (
              <Acts
                defaultType="Income"
                lockType
                onOpenAct={(id) => openActDetail(id, { tab: 'actsIncome' })}
                onCreateActPage={(initialValues) => openActCreate({ initialValues, returnTo: { tab: 'actsIncome' } })}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'actsIncome' } })}
                onOpenInvoiceEditor={(id) => openInvoicePage(id, { type: 'Income', returnTo: { tab: 'actsIncome' } })}
              />
            )
          : renderNoAccess('Раздел актов недоступен для вашей роли.');

      case 'actsExpense':
        return permissions.acts.canView
          ? (
              <Acts
                defaultType="Expense"
                lockType
                onOpenAct={(id) => openActDetail(id, { tab: 'actsExpense' })}
                onCreateActPage={(initialValues) => openActCreate({ initialValues, returnTo: { tab: 'actsExpense' } })}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'actsExpense' } })}
                onOpenInvoiceEditor={(id) => openInvoicePage(id, { type: 'Expense', returnTo: { tab: 'actsExpense' } })}
              />
            )
          : renderNoAccess('Раздел актов недоступен для вашей роли.');

      case 'actCreate':
        return permissions.acts.canCreate
          ? (
              <ActCreatePage
                onBack={handleActBack}
                onCreated={handleActCreated}
                initialValues={actCreateInitialValues ?? undefined}
                invoiceSeed={actCreateInvoiceSeed ?? undefined}
                defaultResponsibleId={user?.id}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'actCreate' } })
                }
              />
            )
          : renderNoAccess('Создание актов недоступно для вашей роли.');

      case 'actDetail':
        return permissions.acts.canView && selectedActId
          ? (
              <ActDetailPage
                actId={selectedActId}
                onBack={handleActBack}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, {
                    ...(type ? { type } : {}),
                    returnTo: { tab: 'actDetail', actId: selectedActId },
                  })
                }
                onOpenClient={(id) =>
                  handleOpenClient(id, undefined, { returnTo: { tab: 'actDetail', actId: selectedActId } })
                }
              />
            )
          : renderNoAccess('Раздел актов недоступен для вашей роли.');

      case 'paymentsIncome':
        return permissions.payments.canView
          ? (
              <Payments
                onOpenClient={(id) =>
                  handleOpenClient(id, undefined, { returnTo: { tab: 'contractDetail', contractId: selectedContractId } })
                }
                onOpenPayment={openPaymentPage}
                onOpenMoneyTotals={() => handleTabChange('moneyTotal')}
                routePaymentId={selectedPaymentId}
                onRoutePaymentChange={setSelectedPaymentId}
                onRoutePaymentExit={paymentReturnContext ? handlePaymentRouteExit : undefined}
                defaultType="Income"
                lockType
                initialCreatePayment={casePaymentCreateDraft}
                onInitialCreatePaymentHandled={(key) => {
                  setCasePaymentCreateDraft((current) => (current?.key === key ? null : current));
                }}
                titleKey="paymentsIncomeTitle"
                subtitleKey="paymentsIncomeSubtitle"
                lockedTypeMessageKey="paymentsTypeLockedIncome"
              />
            )
          : renderNoAccess('Журнал платежей недоступен для вашей роли.');

      case 'paymentsExpense':
        return permissions.payments.canView
          ? (
              <Payments
                onOpenClient={(id) =>
                  handleOpenClient(id, undefined, { returnTo: { tab: 'contractDetail', contractId: selectedContractId } })
                }
                onOpenPayment={openPaymentPage}
                onOpenMoneyTotals={() => handleTabChange('moneyTotal')}
                routePaymentId={selectedPaymentId}
                onRoutePaymentChange={setSelectedPaymentId}
                onRoutePaymentExit={paymentReturnContext ? handlePaymentRouteExit : undefined}
                defaultType="Expense"
                lockType
                initialCreatePayment={casePaymentCreateDraft}
                onInitialCreatePaymentHandled={(key) => {
                  setCasePaymentCreateDraft((current) => (current?.key === key ? null : current));
                }}
                titleKey="paymentsExpenseTitle"
                subtitleKey="paymentsExpenseSubtitle"
                lockedTypeMessageKey="paymentsTypeLockedExpense"
              />
            )
          : renderNoAccess('Журнал платежей недоступен для вашей роли.');

      case 'payments':
        return permissions.payments.canView
          ? (
              <Payments
                onOpenClient={handleOpenClient}
                onOpenPayment={openPaymentPage}
                onOpenMoneyTotals={() => handleTabChange('moneyTotal')}
                routePaymentId={selectedPaymentId}
                onRoutePaymentChange={setSelectedPaymentId}
                onRoutePaymentExit={paymentReturnContext ? handlePaymentRouteExit : undefined}
                initialCreatePayment={casePaymentCreateDraft}
                onInitialCreatePaymentHandled={(key) => {
                  setCasePaymentCreateDraft((current) => (current?.key === key ? null : current));
                }}
              />
            )
          : renderNoAccess('Журнал платежей недоступен для вашей роли.');

      case 'moneyBank':
        return permissions.payments.canView
          ? (
              <MoneyOperations
                source="Bank"
                onOpenPayment={openJournalPayment('moneyBank')}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'moneyBank' } })
                }
              />
            )
          : renderNoAccess('Раздел денег недоступен для вашей роли.');

      case 'moneyCash':
        return permissions.payments.canView
          ? (
              <MoneyOperations
                source="Cash"
                onOpenPayment={openJournalPayment('moneyCash')}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'moneyCash' } })
                }
              />
            )
          : renderNoAccess('Раздел денег недоступен для вашей роли.');

      case 'moneyCards':
        return permissions.payments.canView
          ? (
              <MoneyOperations
                source="Card"
                onOpenPayment={openJournalPayment('moneyCards')}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'moneyCards' } })
                }
              />
            )
          : renderNoAccess('Раздел денег недоступен для вашей роли.');

      case 'moneyEMoney':
        return permissions.payments.canView
          ? (
              <MoneyOperations
                source="EMoney"
                onOpenPayment={openJournalPayment('moneyEMoney')}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'moneyEMoney' } })
                }
              />
            )
          : renderNoAccess('Раздел денег недоступен для вашей роли.');

      case 'moneyTotal':
        return permissions.payments.canView
          ? (
              <MoneyOperations
                source="Total"
                onOpenPayment={openJournalPayment('moneyTotal')}
                initialCashflow={returnToCashflow}
                onOpenJournal={handleTabChange}
                onOpenInvoice={(id, type) =>
                  openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab: 'moneyTotal' } })
                }
              />
            )
          : renderNoAccess('Раздел денег недоступен для вашей роли.');

      case 'contracts':
        return permissions.contracts.canView
          ? (
              <Contracts
                onOpenContract={(id) => {
                  openContractDetail(id);
                }}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'contracts' } })}
              />
            )
          : renderNoAccess('Раздел договоров недоступен для вашей роли.');

      case 'contractCreate':
        return permissions.contracts.canCreate
          ? <ContractCreatePage onBack={() => setActiveTab('contracts')} onCreated={() => setActiveTab('contracts')} />
          : renderNoAccess('Создание договоров недоступно для вашей роли.');

      case 'contractDetail':
        return permissions.contracts.canView && selectedContractId
          ? (
              <ContractDetailPage
                contractId={selectedContractId}
                onBack={() => {
                  setActiveTab(contractReturnTab ?? 'contracts');
                  setContractReturnTab(null);
                }}
                onOpenClient={(id) =>
                  handleOpenClient(id, undefined, { returnTo: { tab: 'contractDetail', contractId: selectedContractId } })
                }
                onOpenInvoiceEditor={(id) =>
                  openInvoicePage(id, { returnTo: { tab: 'contractDetail', contractId: selectedContractId } })
                }
                onOpenActEditor={(id) => openActDetail(id, { tab: 'contractDetail', contractId: selectedContractId })}
              />
            )
          : renderNoAccess('Раздел договоров недоступен для вашей роли.');

      case 'companyProfile':
        return isAdminRole || permissions.companyProfile?.canView === true
          ? <CompanyProfile />
          : renderNoAccess('Нет разрешения на просмотр профиля компании.');

      case 'profile':
        return <ProfilePage />;

      case 'users':
        return isAdminRole
          ? <Users onCreateUser={handleCreateUser} onEditUser={handleEditUser} />
          : renderNoAccess('Недостаточно прав для доступа к настройкам и аудиту.');

      case 'userDetail':
        return isAdminRole
          ? (
              <UserDetailPage
                userId={selectedUserId}
                onBack={handleBackToUsers}
                onSaved={handleUserSaved}
                initialSection={initialBalance ? 'contractorBalance' : 'main'}
                initialBalancePeriod={initialBalance?.period}
                canOpenContractorPaymentLinks={permissions.payments.canView}
                onOpenContractorPayment={(paymentId, period) => {
                  const owner = captureBalanceReturn();
                  if (!selectedUserId || !owner) return;
                  void openPaymentPage(paymentId, 'Expense', {
                    returnTo: { tab: 'userDetail', userId: selectedUserId, owner, period: period && { ...period } },
                  });
                }}
              />
            )
          : renderNoAccess('Нужны права администратора.');

      case 'roles':
        return canManageRoles
          ? <Roles />
          : renderNoAccess('Недостаточно прав для управления ролями и правилами доступа.');

      case 'audit':
        return canViewAudit
          ? <ObjectAuditPage />
          : renderNoAccess('Недостаточно прав для просмотра аудита объектов.');

      case 'userActivity':
        return isAdminRole
          ? <UserActivity />
          : renderNoAccess('Нужны права администратора.');

      case 'yandexDisk':
        return canViewYandexDisk
          ? <AppSettings initialSection="yandex-disk" onOpenCase={openRelatedCase} />
          : renderNoAccess('Недостаточно прав для доступа к разделу Я.Диск.');

      case 's3Storage':
        return canViewS3Storage
          ? <AppSettings initialSection="s3-storage" onOpenCase={openRelatedCase} />
          : renderNoAccess('Недостаточно прав для доступа к разделу S3-хранилищ.');

      case 'dictionaries':
        return permissions.dictionaries.canView
          ? <Dictionaries />
          : renderNoAccess('Справочники недоступны для вашей роли.');

      case 'settings':
        return canViewSettings
          ? <AppSettings onOpenCase={openRelatedCase} />
          : renderNoAccess('Нужны права администратора.');

      default:
        return permissions.calendar.canView
          ? <Calendar onOpenClient={handleOpenCalendarClient} onOpenUser={isAdminRole ? handleEditUser : undefined} />
          : renderNoAccess('Раздел календаря недоступен для вашей роли.');
    }
  };

  return (
    <TabProvider value={{ activeTab, setActiveTab: handleTabChange }}>
      <div className="pp-app-shell min-h-screen bg-gray-50">
        <RealtimeNotificationToasts
          userId={user.id}
          ready={permissionsLoaded}
          onOpenChat={(threadId) => handleOpenUnreadRecord('messages', threadId)}
          onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: activeTab }) : undefined}
          onOpenCase={permissions.cases.canView ? openRelatedCase : undefined}
          onOpenCaseDocument={permissions.cases.canView ? (caseId) => openCaseDetailSection(caseId, 'documents') : undefined}
          onOpenPayment={permissions.payments.canView ? (paymentId, paymentType) => openPaymentPage(paymentId, paymentType) : undefined}
          onOpenInvoice={permissions.accounts.canView ? (invoiceId) => openInvoicePage(invoiceId) : undefined}
          onOpenAct={permissions.acts.canView ? (actId) => openActDetail(actId, { tab: 'notifications' }) : undefined}
          onOpenContract={permissions.contracts.canView ? (contractId) => openContractDetail(contractId, { returnTo: activeTab }) : undefined}
          onOpenCalendar={permissions.calendar.canView ? () => handleTabChange('calendar') : handleOpenNotifications}
          onOpenNotes={permissions.notes.canView ? () => handleTabChange('notes') : undefined}
          onOpenNotifications={handleOpenNotifications}
        />
        {permissionsLoaded && (
          <ForcedTaskRevisionModal
            key={user.id}
            onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: activeTab }) : undefined}
            onOpenCaseTasks={permissions.cases.canView ? (caseId) => openCaseDetailSection(caseId, 'tasks') : undefined}
          />
        )}
        {permissionsLoaded && permissions.payments.canView && (
          <PendingBankImports
            scope={JSON.stringify([user.id, user.role?.id, user.departmentId, user.department,
              user.companyIds, user.companies?.map(company => company.id), permissions.payments])}
            deferred={(permissions.cases.canView && !tomorrowCourtReminderDone)
              || ['contractCreate', 'contractDetail', 'actCreate', 'actDetail'].includes(activeTab)
              || (['accounts', 'accountsIncome', 'accountsExpense'].includes(activeTab)
                && Boolean(selectedInvoiceId || caseInvoiceCreateDraft))
              || (['payments', 'paymentsIncome', 'paymentsExpense'].includes(activeTab)
                && Boolean(selectedPaymentId || casePaymentCreateDraft))
              || (activeTab.startsWith('tasks') && Boolean(selectedTaskId))}
          />
        )}
        <DailyOverdueTaskReminder
          userId={user.id}
          enabled={permissionsLoaded && permissions.tasks.canView}
          onOpenTasks={() => {
            setSelectedTaskId(null);
            setOverdueTaskFilterSignal((value) => value + 1);
            handleTabChange('tasks');
          }}
        />
        <TomorrowCourtHearingsDialog
          userId={user.id}
          enabled={permissionsLoaded && permissions.cases.canView}
          onDone={finishTomorrowCourtReminder}
          onOpenCase={(caseId) => {
            setCaseNavigation({ caseId, view: { tab: 'court', courtOverview: true } });
            setSelectedCaseId(caseId);
            setCaseReturnTab(activeTab);
            setActiveTab('caseDetail');
          }}
          onOpenCalendar={() => handleTabChange(canViewTab('tasksCalendar') ? 'tasksCalendar' : 'courtCases')}
          calendarAvailable={canViewTab('tasksCalendar')}
        />
        <AppealDeadlineDialog
          userId={user.id}
          enabled={permissionsLoaded && permissions.cases.canEdit && tomorrowCourtReminderDone}
          onOpenCase={(caseId) => openCaseDetailSection(caseId, 'court')}
          onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: activeTab }) : undefined}
        />
        <DoubleHorizontalScrollbars />
        <Navigation activeTab={activeTab} onTabChange={onMenuNavigation} unreadSummary={unreadSummary}
          onOpenUnreadRecord={handleOpenUnreadRecord} />
        <div className="flex min-h-screen flex-col">
          <TopBar
            title={tabNames[activeTab] ?? ''}
            unreadCount={unreadSummary.notifications}
            onSignOut={signOut}
            onOpenProfile={handleOpenProfile}
            onOpenNotifications={handleOpenNotifications}
            onOpenAppVersion={handleOpenAppVersion}
          />
          <main className="min-w-0 flex-1">
            <RouteErrorBoundary
              resetKey={activeTab}
              onGoHome={() => handleTabChange('calendar')}
            >
              <Suspense fallback={renderPageLoader()}>
                <ActiveTabContent render={renderContent} />
                {permissions.accounts.canView && permissions.tasks.canView
                  && (directBillingEntry || (billingReturnTab === 'accountsIncome' && taskBillingAnalysis?.ownerId === user.id)) && (
                  <div hidden={!currentBillingTab || billingOrganizationOpen}>
                    <div className="px-3 pt-3 lg:px-4">
                      <button type="button" onClick={() => {
                        setTaskBillingAnalysis({ ownerId: user.id, open: false });
                        closeBillingOrganization();
                        handleTabChange('accountsIncome');
                      }}
                        className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                        К доходным счетам
                      </button>
                    </div>
                    <TaskJournal
                      key={`accounting-billing-${user.id}-${directBillingEntry}`}
                      billingAnalysisMode
                      initialBillingFilter={directBillingEntry ? 'unbilled' : undefined}
                      onOpenClient={handleOpenTaskClient}
                      onOpenCase={openRelatedCase}
                      onOpenLegalEntity={handleOpenBillingOrganization}
                      onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
                    />
                  </div>
                )}
                {currentBillingTab && permissions.accounts.canView && permissions.tasks.canView && billingOrganizationOpen && taskBillingOrganization && (
                  <LegalEntities initialLegalEntityId={taskBillingOrganization.id} detailOnly onDetailClose={closeBillingOrganization} />
                )}
              </Suspense>
            </RouteErrorBoundary>
          </main>
          <AppVersionGate
            userId={user.id}
            manualOpenSignal={appVersionOpenSignal}
            onManualOpenHandled={() => setAppVersionOpenSignal(0)}
          />
        </div>
      </div>
    </TabProvider>
  );
}

function App() {
  if (isExternalWorkOrderApprovalPath()) {
    return <ExternalWorkOrderApprovalPage />;
  }
  if (isClientPortalPath()) {
    return <ClientPortalPage />;
  }
  if (isPublicMessengerDocumentPath()) {
    return <PublicMessengerDocumentPage />;
  }

  return (
    <AuthProvider>
      <SessionBoundary>
        <AppThemeProvider>
          <ToastProvider>
            <DialogProvider>
              <AppContent />
            </DialogProvider>
          </ToastProvider>
        </AppThemeProvider>
      </SessionBoundary>
    </AuthProvider>
  );
}

export default App;
