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
import { AppThemeProvider } from './contexts/AppThemeContext';
import Navigation from './components/Navigation/Navigation';
import { Login } from './components/Auth/Login';
import { Register } from './components/Auth/Register';
import { AwaitingApproval } from './components/Auth/AwaitingApproval';
import TopBar from './components/TopBar/TopBar';
import { RouteErrorBoundary } from './components/ui/RouteErrorBoundary';
import { DoubleHorizontalScrollbars } from './components/ui/DoubleHorizontalScrollbars';
import type { Act, ActCreateInitialValues, ClientCase, Invoice, PaymentKind } from './types';
import type { Tab } from './types/tabs';
import type { ContractJournalFilters } from './utils/contracts';
import type { ContractDocumentListPosition, ContractPartiesPosition, ContractPaymentListPosition } from './components/Contracts/ContractDetailPage';
import type { ContractDocumentCasePosition } from './components/Contracts/ContractDocumentCases';
import type { ContractTaskListPosition } from './components/Contracts/ContractTasksPanel';
import type { ContractJournalPosition } from './components/Contracts/Contracts';
import type { ActsJournalPosition } from './components/Acts/Acts';
import type { AccountsJournalPosition } from './components/Accounts/Accounts';
import type { MoneyJournalPosition } from './components/Money/MoneyOperations';
import type { SalesRequestViewPosition } from './components/Requests/SalesRequestsPage';
import type { AccountingActPeriod, AccountingInvoicePeriod, AccountingMoneyPeriod, AccountingMoneyTab, AccountingOverviewView } from './components/Accounts/AccountingOverview';
import { useAuth } from './contexts/AuthContext';
import { useRolePermissions, useRolePermissionsLoaded } from './hooks/useRolePermissions';
import { useTaskAccessRevision } from './hooks/useTaskAccessRevision';
import { TabProvider } from './contexts/TabContext';
import { useActivityLogger } from './hooks/useActivityLogger';
import { useToast } from './hooks/useToast';
import { DialogProvider } from './contexts/DialogContext';
import { ToastProvider } from './contexts/ToastContext';
import { AppVersionGate } from './components/AppVersion/AppVersionGate';
import { RealtimeNotificationToasts } from './components/Notifications/RealtimeNotificationToasts';
import { ForcedTaskRevisionModal } from './components/Notifications/ForcedTaskRevisionModal';
import { DailyOverdueTaskReminder } from './components/Tasks/DailyOverdueTaskReminder';
import { TomorrowCourtHearingsDialog } from './components/Cases/TomorrowCourtHearingsDialog';
import { AppealDeadlineDialog } from './components/Cases/AppealDeadlineDialog';
import type { User as AppUser } from './services/authService';
import { apiService, type ContactScope } from './services/api';
import { extractDisplayErrorMessage } from './utils/errorUtils';
import { readTaskActivityRoute } from './utils/taskActivityRoute';
import { ExternalWorkOrderApprovalPage } from './components/Public/ExternalWorkOrderApprovalPage';
import { isExternalWorkOrderApprovalPath } from './utils/externalWorkOrderApprovalRoute';
import { ClientPortalPage } from './components/Public/ClientPortalPage';
import { isClientPortalPath } from './utils/clientPortalRoute';
import { PublicMessengerDocumentPage } from './components/Public/PublicMessengerDocumentPage';
import { isPublicMessengerDocumentPath } from './utils/publicMessengerDocumentRoute';
import type { InvoiceEditorDraftState, InvoiceTaskReview } from './utils/invoiceEditorBridge';
import type { CaseDetailNavigation } from './components/Cases/CaseDetailPage';
import type { CaseConversationPosition } from './components/Cases/CaseTaskConversation';
import {
  CASE_DOCUMENT_QUERY_PARAM,
  canAccessTab,
  getInitialActId,
  getInitialActReturnTab,
  getInitialCaseDetailTab,
  getInitialCaseDocumentId,
  getPathCaseId,
  getInitialClientId,
  getInitialLegalEntityId,
  getInitialContractId,
  getInitialContractReturnTab,
  getInitialInvoiceId,
  getInitialPaymentId,
  getInitialTab,
  getLastTabStorageKey,
  getStoredLastTab,
  getInitialTaskId,
  getInitialUserId,
  selectAccessibleFallbackTab,
} from './appRouting';

type AuthView = 'login' | 'register' | 'awaiting';
type ActListTab = 'acts' | 'actsIncome' | 'actsExpense';
type GenericActReturnTab = Exclude<
  Tab,
  'accounts' | 'accountsIncome' | 'accountsExpense' | 'actCreate' | 'actDetail' | 'clientDetail' | 'contractDetail'
>;
type GenericInvoiceReturnTab = Exclude<Tab, 'actDetail' | 'caseDetail' | 'clientDetail' | 'contractDetail'>;
type ActReturnContext =
  | { tab: GenericActReturnTab }
  | { tab: 'accounts' | 'accountsIncome' | 'accountsExpense'; invoiceId?: number | null }
  | { tab: 'clientDetail'; clientId: number; section?: 'acts' | 'accounts' }
  | { tab: 'contractDetail'; contractId: number; position?: ContractDocumentListPosition };
type InvoiceReturnContext =
  | { tab: GenericInvoiceReturnTab }
  | { tab: 'caseDetail'; caseId: number; view: CaseDetailNavigation }
  | { tab: 'clientDetail'; clientId: number; section?: 'accounts' | 'acts' }
  | { tab: 'actDetail'; actId: number }
  | { tab: 'contractDetail'; contractId: number; position?: ContractDocumentListPosition };
type CaseInvoiceCreateDraft = { key: number; draft: InvoiceEditorDraftState };
type CasePaymentCreateDraft = {
  key: number;
  type: PaymentKind;
  clientId?: number | null;
  legalEntityId?: number | null;
  clientCaseId: number;
  casesPrefetch: ClientCase[];
};
type PaymentReturnContext = { tab: 'userDetail'; userId: number }
  | { tab: 'contractDetail'; contractId: number; position: ContractPaymentListPosition }
  | { tab: 'accountingOverview' | 'accountsIncome' | 'accountsExpense' };
type ClientReturnContext = {
  tab: Tab;
  contractId?: number | null;
  actId?: number | null;
  partiesPosition?: ContractPartiesPosition;
};
type UserDetailInitialSection = 'main' | 'contractorBalance';

const TABS_WITH_QUERY_ROUTE = new Set<Tab>([
  'workspace',
  'calendar',
  'messenger',
  'requests',
  'accountingOverview',
  'accountsIncome',
  'accountsExpense',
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
const AccountingOverview = lazy(() => import('./components/Accounts/AccountingOverview'));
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
      accountingOverview: 'Бухгалтерия',
      accounts: 'Счета',
      accountsIncome: 'Доходные счета',
      accountsExpense: 'Расходные счета',
      installments: 'Рассрочка',
      acts: 'Акты',
      actsIncome: 'Доходные акты',
      actsExpense: 'Расходные акты',
      actCreate: 'Новый акт',
      actDetail: 'Акт',
      paymentsIncome: 'Доходные платежи',
      paymentsExpense: 'Расходные платежи',
      payments: 'Платежи',
      moneyBank: 'Деньги: банк',
      moneyCash: 'Деньги: касса',
      moneyCards: 'Деньги: карты',
      moneyEMoney: 'Деньги: электронные деньги',
      moneyTotal: 'Деньги: итого',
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
  const [billingReview, setBillingReview] = useState<{ actorId: number; key: number; review: InvoiceTaskReview } | null>(null);
  const billingReviewSequence = useRef(0);
  const [routeOwnerId, setRouteOwnerId] = useState<number | null>(null);
  const hasEstablishedRouteOwner = useRef(false);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(getInitialClientId);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(getInitialUserId);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<number | null>(getInitialInvoiceId);
  const [selectedPaymentId, setSelectedPaymentId] = useState<number | null>(getInitialPaymentId);
  const [paymentReturnContext, setPaymentReturnContext] = useState<PaymentReturnContext | null>(null);
  const [accountingOverviewView, setAccountingOverviewView] = useState<{ scope: string; view: AccountingOverviewView } | null>(null);
  const [overviewInvoiceJournal, setOverviewInvoiceJournal] = useState<{
    scope: string; type: 'Income' | 'Expense'; period: AccountingInvoicePeriod; position?: AccountsJournalPosition;
  } | null>(null);
  const [overviewActJournal, setOverviewActJournal] = useState<{
    scope: string; period: AccountingActPeriod; position?: ActsJournalPosition;
  } | null>(null);
  const [overviewMoneyJournal, setOverviewMoneyJournal] = useState<{
    scope: string; tab: AccountingMoneyTab; period: AccountingMoneyPeriod; position?: MoneyJournalPosition;
  } | null>(null);
  const [contractPaymentReturn, setContractPaymentReturn] = useState<Extract<PaymentReturnContext, { tab: 'contractDetail' }> | null>(null);
  const [contractPartiesReturn, setContractPartiesReturn] = useState<{ contractId: number; position: ContractPartiesPosition } | null>(null);
  const [contractDocumentReturn, setContractDocumentReturn] = useState<{ contractId: number; position: ContractDocumentListPosition } | null>(null);
  const [contractCaseDocumentReturn, setContractCaseDocumentReturn] = useState<{ contractId: number; position: ContractDocumentCasePosition } | null>(null);
  const contractCaseDocumentOrigin = useRef<{ contractId: number; position: ContractDocumentCasePosition } | null>(null);
  const [contractTaskReturn, setContractTaskReturn] = useState<{ contractId: number; position: ContractTaskListPosition } | null>(null);
  const contractTaskOrigin = useRef<{ contractId: number; position: ContractTaskListPosition } | null>(null);
  useEffect(() => {
    if (activeTab !== 'contractDetail') {
      setContractPaymentReturn(null);
      setContractDocumentReturn(null);
      setContractPartiesReturn(null);
      setContractCaseDocumentReturn(null);
      setContractTaskReturn(null);
    }
  }, [activeTab]);
  const [userDetailInitialSection, setUserDetailInitialSection] = useState<UserDetailInitialSection>('main');
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(getInitialTaskId);
  const [taskChatEntryId, setTaskChatEntryId] = useState<number | null>(null);
  const caseConversationReturn = useRef<{ caseId: number; position: CaseConversationPosition } | null>(null);
  const paymentTypeByIdRef = useRef<Map<number, PaymentKind>>(new Map());
  const [overdueTaskFilterSignal, setOverdueTaskFilterSignal] = useState(0);
  const [taskReturnTab, setTaskReturnTab] = useState<Tab | null>(null);
  const [selectedLegalEntityId, setSelectedLegalEntityId] = useState<number | null>(getInitialLegalEntityId);
  const [contractOrganization, setContractOrganization] = useState<{ scope: string; entityId: number } | null>(null);
  const [caseNavigation, setCaseNavigation] = useState<{ caseId: number; view: CaseDetailNavigation } | null>(() => {
    const caseId = getPathCaseId();
    const caseTab = getInitialCaseDetailTab();
    const documentId = getInitialCaseDocumentId();
    return caseId && caseTab ? { caseId, view: { tab: caseTab, ...(documentId && { documentId }) } } : null;
  });
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(getPathCaseId);
  const consumeCaseNavigation = useCallback((view: CaseDetailNavigation) => {
    setCaseNavigation(current => current?.view === view ? null : current);
  }, []);
  const [caseReturnTab, setCaseReturnTab] = useState<Tab>('cases');
  const requestCaseOrigin = useRef<{ userId: number; requestId: number; caseId: number; position: SalesRequestViewPosition } | null>(null);
  const requestCaseReturn = useRef<{ userId: number; requestId: number; position: SalesRequestViewPosition } | null>(null);
  const [initialCaseId, setInitialCaseId] = useState<number | 'all'>('all');
  const [initialClientSection, setInitialClientSection] = useState<'payments' | 'accounts' | 'acts' | undefined>(undefined);
  const [authView, setAuthView] = useState<AuthView>('login');
  const [selectedContractId, setSelectedContractId] = useState<number | null>(getInitialContractId);
  const contractPartiesScope = JSON.stringify([user?.id, user?.role?.id, selectedContractId, permissions.contracts, permissions.legalEntities]);
  const closeContractOrganization = useCallback(() => setContractOrganization(null), []);
  useEffect(() => {
    if (contractOrganization && (activeTab !== 'contractDetail' || contractOrganization.scope !== contractPartiesScope)) {
      closeContractOrganization();
    }
  }, [activeTab, contractOrganization, contractPartiesScope, closeContractOrganization]);
  const [selectedActId, setSelectedActId] = useState<number | null>(getInitialActId);
  const [actReturnTab, setActReturnTab] = useState<ActListTab>(getInitialActReturnTab() ?? 'acts');
  const [actReturnContext, setActReturnContext] = useState<ActReturnContext>(() => ({ tab: getInitialActReturnTab() ?? 'acts' }));
  const [actCreateInitialValues, setActCreateInitialValues] = useState<ActCreateInitialValues | null>(null);
  const [actCreateInvoiceSeed, setActCreateInvoiceSeed] = useState<Invoice | null>(null);
  const [invoiceReturnContext, setInvoiceReturnContext] = useState<InvoiceReturnContext | null>(null);
  const [caseInvoiceCreateDraft, setCaseInvoiceCreateDraft] = useState<CaseInvoiceCreateDraft | null>(null);
  const [casePaymentCreateDraft, setCasePaymentCreateDraft] = useState<CasePaymentCreateDraft | null>(null);
  const [contractReturnTab, setContractReturnTab] = useState<Tab | null>(getInitialContractReturnTab);
  const [contractJournal, setContractJournal] = useState<{ scope: string; filters: ContractJournalFilters; position?: ContractJournalPosition }>();
  const [clientReturnTab, setClientReturnTab] = useState<ClientReturnContext | null>(null);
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
        { tab: 'tasksCalendar' as Tab, allowed: permissions.tasks.canView },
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
        { tab: 'accountingOverview' as Tab, allowed: canAccessTab('accountingOverview', permissions) },
        { tab: 'accounts' as Tab, allowed: permissions.accounts.canView },
        { tab: 'accountsIncome' as Tab, allowed: permissions.accounts.canView },
        { tab: 'accountsExpense' as Tab, allowed: permissions.accounts.canView },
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
      options?: { returnTo?: ClientReturnContext; section?: 'payments' | 'accounts' | 'acts' },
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
    (): Tab => (activeTab === 'accountsIncome' && taskBillingAnalysis?.open ? 'accountsIncome'
      : activeTab === 'tasksApprovals' || activeTab === 'tasksCalendar' || activeTab === 'tasksControl' || activeTab === 'tasksUntriaged' ? activeTab : 'tasks'),
    [activeTab, taskBillingAnalysis?.open],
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

  const handleRouteInvoiceChange = useCallback((invoiceId: number | null) => {
    setSelectedInvoiceId(invoiceId);
    if (invoiceId === null) {
      setInvoiceReturnContext(null);
    }
  }, []);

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

    if (invoiceReturnContext.tab === 'caseDetail') {
      if (permissions.cases.canView) {
        setSelectedCaseId(invoiceReturnContext.caseId);
        setCaseNavigation({ caseId: invoiceReturnContext.caseId, view: invoiceReturnContext.view });
        setActiveTab('caseDetail');
      }
      return;
    }

    if (invoiceReturnContext.tab === 'contractDetail') {
      setSelectedContractId(invoiceReturnContext.contractId);
      setContractDocumentReturn(invoiceReturnContext.position
        ? { contractId: invoiceReturnContext.contractId, position: invoiceReturnContext.position } : null);
      setActiveTab('contractDetail');
      return;
    }

    setActiveTab(invoiceReturnContext.tab);
  }, [invoiceReturnContext, permissions.cases.canView]);

  const openInvoicePage = useCallback(
    (invoiceId: number, options?: {
      type?: 'Income' | 'Expense';
      returnClientId?: number | null;
      returnTo?: InvoiceReturnContext | null;
    }) => {
      if (!permissions.accounts.canView || !(invoiceId > 0)) {
        return;
      }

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

  const handlePaymentRouteExit = useCallback(() => {
    setSelectedPaymentId(null);
    if (paymentReturnContext?.tab === 'userDetail') {
      setSelectedUserId(paymentReturnContext.userId);
      setUserDetailInitialSection('contractorBalance');
      setActiveTab('userDetail');
    } else if (paymentReturnContext?.tab === 'contractDetail') {
      setSelectedContractId(paymentReturnContext.contractId);
      setContractPaymentReturn(paymentReturnContext);
      setActiveTab('contractDetail');
    } else if (paymentReturnContext) {
      setActiveTab(paymentReturnContext.tab);
    }
    setPaymentReturnContext(null);
  }, [paymentReturnContext]);

  const openRelatedCase = useCallback(
    (caseId: number, clientId?: number | null) => {
      if (caseId > 0 && permissions.cases.canView) {
        contractCaseDocumentOrigin.current = null;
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
    (caseId: number, section: 'overview' | 'tasks' | 'documents' | 'court' | 'workOrder') => {
      if (!permissions.cases.canView || !(caseId > 0)) {
        return;
      }

      contractCaseDocumentOrigin.current = null;
      requestCaseOrigin.current = null;
      requestCaseReturn.current = null;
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

  const openRequestResultCase = useCallback((caseId: number, requestId: number, position: SalesRequestViewPosition) => {
    if (!user || !permissionsLoaded || activeTab !== 'requests' || !permissions.requests.canView || !permissions.cases.canView
      || !Number.isSafeInteger(caseId) || caseId <= 0 || !Number.isSafeInteger(requestId) || requestId <= 0) return;
    window.history.replaceState({}, document.title, `/cases/${caseId}`);
    openCaseDetailSection(caseId, 'overview');
    requestCaseOrigin.current = { userId: user.id, requestId, caseId, position };
  }, [activeTab, openCaseDetailSection, permissions.cases.canView, permissions.requests.canView, permissionsLoaded, user]);

  const openTaskDetail = useCallback(
    (taskId: number, options?: {
      returnTo?: Tab | null; openChat?: boolean; caseConversation?: CaseConversationPosition; contractTasks?: ContractTaskListPosition;
    }) => {
      if (!permissions.tasks.canView || !(taskId > 0)) {
        return;
      }

      setTaskReturnTab(options?.returnTo ?? null);
      caseConversationReturn.current = options?.caseConversation && selectedCaseId
        ? { caseId: selectedCaseId, position: options.caseConversation } : null;
      contractTaskOrigin.current = options?.returnTo === 'contractDetail' && options.contractTasks && selectedContractId
        ? { contractId: selectedContractId, position: options.contractTasks } : null;
      setSelectedTaskId(taskId);
      setTaskChatEntryId(options?.openChat ? taskId : null);
      setActiveTab('tasks');
    },
    [permissions.tasks.canView, selectedCaseId, selectedContractId],
  );

  const handleRouteTaskChange = useCallback((taskId: number | null) => {
    setSelectedTaskId(taskId);
    setTaskChatEntryId(null);
    if (taskId === null && taskReturnTab) {
      const savedPosition = caseConversationReturn.current;
      caseConversationReturn.current = null;
      const contractPosition = contractTaskOrigin.current;
      contractTaskOrigin.current = null;
      if (taskReturnTab === 'caseDetail' && savedPosition && savedPosition.caseId === selectedCaseId) {
        setCaseNavigation({ caseId: savedPosition.caseId, view: { tab: 'conversation', conversationPosition: savedPosition.position } });
      }
      if (taskReturnTab === 'contractDetail' && contractPosition && permissions.contracts.canView) {
        setSelectedContractId(contractPosition.contractId);
        setContractTaskReturn(contractPosition);
      }
      setActiveTab(taskReturnTab);
      setTaskReturnTab(null);
    }
  }, [permissions.contracts.canView, selectedCaseId, taskReturnTab]);

  const openTaskBillingInvoiceDraft = useCallback((draft: InvoiceEditorDraftState) => {
    if (!permissions.accounts.canCreate) {
      toast.error('Недостаточно прав для создания доходного счёта.');
      return;
    }

    setSelectedInvoiceId(null);
    setTaskBillingAnalysis((current) => current ? { ...current, open: false } : null);
    setCaseInvoiceCreateDraft({ key: Date.now(), draft });
    setActiveTab('accountsIncome');
  }, [permissions.accounts.canCreate, toast]);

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
    initialValues?: ActCreateInitialValues;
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
      setContractDocumentReturn(actReturnContext.position
        ? { contractId: actReturnContext.contractId, position: actReturnContext.position } : null);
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
    setUserDetailInitialSection('main');
    setActiveTab('userDetail');
  }, []);

  const handleEditUser = useCallback((userId: number) => {
    setSelectedUserId(userId);
    setUserDetailInitialSection('main');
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
      setOverviewInvoiceJournal(null);
      setOverviewActJournal(null);
      setOverviewMoneyJournal(null);
      setContractOrganization(null);
      contractCaseDocumentOrigin.current = null;
      contractTaskOrigin.current = null;
      requestCaseReturn.current = null;

      if (tab !== 'userDetail') {
        setSelectedUserId(null);
      }

      if (tab !== 'legalEntities' && (!CONTACT_DIRECTORY_TABS.has(tab) || tab !== activeTab)) {
        setSelectedLegalEntityId(null);
      }

      if (tab !== 'accounts' && tab !== 'accountsIncome' && tab !== 'accountsExpense') {
        setSelectedInvoiceId(null);
      }

      if (tab !== 'payments' && tab !== 'paymentsIncome' && tab !== 'paymentsExpense') {
        setSelectedPaymentId(null);
      } else if (tab !== activeTab) {
        setSelectedPaymentId(null);
      }

      if (tab !== 'tasks' && tab !== 'tasksApprovals' && tab !== 'tasksControl' && tab !== 'tasksUntriaged') {
        setSelectedTaskId(null);
        setTaskChatEntryId(null);
        caseConversationReturn.current = null;
        setTaskReturnTab(null);
      } else if (tab !== activeTab) {
        setSelectedTaskId(null);
        setTaskChatEntryId(null);
        caseConversationReturn.current = null;
        setTaskReturnTab(null);
      }

      if (tab !== 'contractDetail') {
        setContractReturnTab(null);
      }
      setContractJournal(undefined);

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

  useEffect(() => {
    if (loading) return;
    if (!user) {
      if (routeOwnerId !== null) setRouteOwnerId(null);
      return;
    }
    if (!permissionsLoaded || routeOwnerId === user.id) return;
    const switchingOwner = hasEstablishedRouteOwner.current;
    if (switchingOwner) {
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, document.title, '/');
      }
      setSelectedClientId(null);
      setSelectedUserId(null);
      setSelectedInvoiceId(null);
      setSelectedPaymentId(null);
      setSelectedTaskId(null);
      setTaskChatEntryId(null);
      caseConversationReturn.current = null;
      contractCaseDocumentOrigin.current = null;
      contractTaskOrigin.current = null;
      requestCaseOrigin.current = null;
      requestCaseReturn.current = null;
      setSelectedLegalEntityId(null);
      setContractOrganization(null);
      setSelectedCaseId(null);
      setCaseNavigation(null);
      setSelectedContractId(null);
      setSelectedActId(null);
      paymentTypeByIdRef.current.clear();
      setInitialCaseId('all');
      setInitialClientSection(undefined);
      setUserDetailInitialSection('main');
      setCaseReturnTab('cases');
      setActReturnTab('acts');
      setActReturnContext({ tab: 'acts' });
      setPaymentReturnContext(null);
      setAccountingOverviewView(null);
      setOverviewInvoiceJournal(null);
      setOverviewActJournal(null);
      setOverviewMoneyJournal(null);
      setInvoiceReturnContext(null);
      setCaseInvoiceCreateDraft(null);
      setBillingReview(null);
      setCasePaymentCreateDraft(null);
      setActCreateInitialValues(null);
      setActCreateInvoiceSeed(null);
      setClientReturnTab(null);
      setTaskReturnTab(null);
      setContractReturnTab(null);
      setContractJournal(undefined);
    }
    setActiveTab(switchingOwner ? getStoredLastTab(user.id) : getInitialTab(user.id));
    hasEstablishedRouteOwner.current = true;
    setRouteOwnerId(user.id);
  }, [loading, permissionsLoaded, routeOwnerId, user]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (loading || !user || !permissionsLoaded || routeOwnerId !== user.id) {
      return;
    }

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
    } else if (/^\/tasks(?:\/(?:\d+|calendar|approvals|control))?\/?$/i.test(url.pathname)) {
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
    url.searchParams.delete('ppCaseTab');
    url.searchParams.delete(CASE_DOCUMENT_QUERY_PARAM);
    if (activeTab !== 'settings') {
      url.searchParams.delete('settingsSection');
      url.searchParams.delete('integrationTab');
      if (url.hash === '#completed-task-calendar' || url.hash === '#case-final-report') url.hash = '';
    }

    if (url.hash.startsWith('#task-activity-')
      && (activeTab !== 'tasks' || selectedTaskId === null || !readTaskActivityRoute(url.hash, selectedTaskId))) url.hash = '';
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }, [
    activeTab,
    actReturnTab,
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

  if (hasEstablishedRouteOwner.current && routeOwnerId !== user.id) return renderPageLoader();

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
    const overviewScope = JSON.stringify([user.id, user.role?.id, isAdminRole, permissions.payments, permissions.accounts, permissions.acts, permissions.contracts]);
    const invoiceJournal = overviewInvoiceJournal?.scope === overviewScope ? overviewInvoiceJournal : null;
    const rememberInvoiceJournalPosition = (position: AccountsJournalPosition) => {
      if (invoiceJournal) {
        setOverviewInvoiceJournal(current => current === invoiceJournal ? { ...current, position } : current);
      }
    };
    const actJournal = overviewActJournal?.scope === overviewScope ? overviewActJournal : null;
    const currentContractJournal = contractJournal?.scope === overviewScope ? contractJournal : undefined;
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
            onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: 'notifications' }) : undefined}
            onOpenCase={permissions.cases.canView ? openRelatedCase : undefined}
            onOpenCaseDocument={permissions.cases.canView ? (caseId) => openCaseDetailSection(caseId, 'documents') : undefined}
            onOpenPayment={permissions.payments.canView ? (paymentId, paymentType) => openPaymentPage(paymentId, paymentType) : undefined}
            onOpenInvoice={permissions.accounts.canView ? (invoiceId) => openInvoicePage(invoiceId, { returnTo: { tab: 'notifications' } }) : undefined}
            onOpenAct={permissions.acts.canView ? (actId) => openActDetail(actId, { tab: 'notifications' }) : undefined}
            onOpenContract={permissions.contracts.canView ? (contractId) => openContractDetail(contractId, { returnTo: 'notifications' }) : undefined}
          />
        );

      case 'messenger':
        return <InternalMessenger onOpenTask={(taskId) => openTaskDetail(taskId, { returnTo: 'messenger' })} />;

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
                openRouteTaskChat={selectedTaskId !== null && taskChatEntryId === selectedTaskId}
                routeTaskChatMessageId={selectedTaskId !== null && taskChatEntryId === selectedTaskId
                  ? caseConversationReturn.current?.position.messageId : undefined}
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
        return permissions.tasks.canView
          ? (
              <TaskJournal
                key="tasks-calendar"
                initialView="calendar"
                calendarEntry
                onRouteTaskChange={handleRouteTaskChange}
                onOpenClient={handleOpenTaskClient}
                onOpenCase={openRelatedCase}
                onOpenLegalEntity={handleOpenLegalEntity}
                onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
              />
            )
          : renderNoAccess('Журнал задач недоступен для вашей роли.');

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

      case 'requests': {
        const initialRequestId = Number(new URLSearchParams(window.location.search).get('requestId')) || null;
        const returned = requestCaseReturn.current;
        const initialPosition = returned && returned.userId === user?.id && returned.requestId === initialRequestId
          ? returned.position : undefined;
        return permissions.requests?.canView
          ? (
              <SalesRequestsPage
                allowCreate={permissions.requests?.canCreate === true}
                allowEdit={permissions.requests?.canEdit === true}
                allowAnalytics={isAdminRole || permissions.requests?.canViewAnalytics === true}
                allowConfigure={isAdminRole}
                initialRequestId={initialRequestId}
                initialPosition={initialPosition}
                currentUserId={user?.id ?? null}
                canOpenTasks={Boolean(user && permissionsLoaded && permissions.tasks.canView)}
                onOpenCaseTasks={user && permissionsLoaded && permissions.cases.canView && permissions.tasks.canView ? openRequestCaseTasks : undefined}
                onOpenResultCase={user && permissionsLoaded && permissions.cases.canView ? openRequestResultCase : undefined}
              />
            )
          : renderNoAccess('Раздел заявок недоступен для вашей роли.');
      }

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

      case 'caseDetail': {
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

        const requestOrigin = requestCaseOrigin.current;
        const requestReturnId = caseReturnTab === 'requests' && requestOrigin && requestOrigin.caseId === selectedCaseId
          && requestOrigin.userId === user?.id && permissionsLoaded && permissions.requests.canView ? requestOrigin.requestId : null;
        return (
          <CaseDetailPage
            caseId={selectedCaseId}
            navigation={caseNavigation?.caseId === selectedCaseId ? caseNavigation.view : undefined}
            onNavigationApplied={consumeCaseNavigation}
            caseAccessKey={JSON.stringify([permissions.cases, permissions.clients, permissions.legalEntities, permissions.audit,
              permissions.yandexDisk, permissions.payments, permissions.accounts, permissions.acts, permissions.contracts])}
            caseRefreshKey={taskAccessRevision}
            onOpenTask={permissions.tasks.canView ? (taskId, position) => openTaskDetail(taskId, {
              returnTo: 'caseDetail', caseConversation: position,
            }) : undefined}
            onOpenTaskChat={permissions.tasks.canView ? (taskId, position) => openTaskDetail(taskId, {
              returnTo: 'caseDetail', openChat: true, caseConversation: position,
            }) : undefined}
            canEdit={permissions.cases.canEdit}
            canDelete={permissions.cases.canDelete}
            canViewFinance={permissions.payments.canView}
            documentCreation={{
              invoice: permissions.accounts.canView && permissions.accounts.canCreate,
              act: permissions.acts.canView && permissions.acts.canCreate,
              contract: permissions.contracts.canView && permissions.contracts.canCreate,
            }}
            canViewTasks={permissions.tasks.canView}
            taskAccessKey={JSON.stringify([user?.id, user?.role?.id, user?.departmentId, user?.department, permissions.tasks.canView, permissions.tasks.viewScope, permissions.requests.canView, permissions.requests.viewScope])}
            canCreateTasks={permissions.tasks.canView && permissions.tasks.canCreate}
            canEditTasks={permissions.tasks.canEdit}
            canEditTaskBilling={isAdminRole || permissions.tasks.canEdit || permissions.tasks.canEditOthers}
            canExportTasks={permissions.tasks.canExport}
            canSendMessenger={isAdminRole}
            canSendToYandexDisk={permissions.cases.canExport && permissions.yandexDisk.canCreate}
            canConfigureCaseDiskFolder={isAdminRole}
            onBack={() => {
              const origin = contractCaseDocumentOrigin.current;
              contractCaseDocumentOrigin.current = null;
              requestCaseReturn.current = null;
              if (requestReturnId && requestOrigin && requestCaseOrigin.current === requestOrigin) {
                requestCaseReturn.current = requestOrigin;
                window.history.replaceState({}, document.title, `/?ppTab=requests&requestId=${requestReturnId}`);
              }
              requestCaseOrigin.current = null;
              if (caseReturnTab === 'contractDetail' && permissions.contracts.canView && origin && origin.position.caseId === selectedCaseId) {
                setSelectedContractId(origin.contractId);
                setContractCaseDocumentReturn(origin);
              }
              setSelectedCaseId(null);
              const returnTo = caseReturnTab === 'caseDetail' || (caseReturnTab === 'requests' && !permissions.requests.canView)
                ? 'cases' : caseReturnTab;
              setActiveTab(returnTo);
              setCaseReturnTab('cases');
            }}
            backLabel={caseReturnTab === 'contractDetail' && permissions.contracts.canView
              && contractCaseDocumentOrigin.current?.position.caseId === selectedCaseId ? 'К документам договора'
              : caseReturnTab === 'accountsIncome' && taskBillingAnalysis?.open ? 'К анализу оплаты задач'
                : requestReturnId ? 'К заявке' : undefined}
            onOpenClient={(clientId, caseId) =>
              handleOpenClient(clientId, caseId, { returnTo: { tab: 'caseDetail' } })
            }
            onOpenLegalEntity={handleOpenLegalEntity}
            onOpenWorkOrderInvoice={permissions.accounts.canView ? (paymentId) =>
              openInvoicePage(paymentId, { type: 'Income', returnTo: { tab: 'caseDetail', caseId: selectedCaseId, view: { tab: 'workOrder' } } })
              : undefined}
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
              if (!permissions.accounts.canCreate) {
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
      }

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
                setContractPartiesReturn(clientReturnTab.partiesPosition
                  ? { contractId: clientReturnTab.contractId, position: clientReturnTab.partiesPosition } : null);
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

      case 'accountsIncome':
        return permissions.accounts.canView
          ? (
              <>
              <div hidden={Boolean(permissions.tasks.canView && taskBillingAnalysis?.ownerId === user.id && taskBillingAnalysis.open)}>
              <Accounts
                key={invoiceJournal?.type === 'Income' ? 'overview-income' : 'income'}
                overviewPeriod={invoiceJournal?.type === 'Income' ? invoiceJournal.period : undefined}
                initialPosition={invoiceJournal?.type === 'Income' ? invoiceJournal.position : undefined}
                onLeaveOverviewJournal={rememberInvoiceJournalPosition}
                onBackToAccountingOverview={invoiceJournal?.type === 'Income' ? () => handleTabChange('accountingOverview') : undefined}
                routeInvoiceId={selectedInvoiceId}
                onRouteInvoiceChange={handleRouteInvoiceChange}
                onRouteInvoicePageBack={handleBackToClientFromInvoicePage}
                defaultType="Income"
                lockType
                onOpenTaskBilling={permissions.tasks.canView ? () => setTaskBillingAnalysis({ ownerId: user.id, open: true }) : undefined}
                onReviewTaskBilling={permissions.tasks.canView ? review => {
                  setBillingReview({ actorId: user.id, key: ++billingReviewSequence.current, review });
                  setTaskBillingOrganization(null);
                  setTaskBillingAnalysis({ ownerId: user.id, open: true });
                } : undefined}
                initialCreateDraft={caseInvoiceCreateDraft}
                onInitialCreateDraftHandled={(key) => {
                  setCaseInvoiceCreateDraft((current) => (current?.key === key ? null : current));
                }}
                onOpenClient={(id) => handleOpenClient(id, undefined, { returnTo: { tab: 'accountsIncome' } })}
                onOpenContract={(id) => openContractDetail(id, { returnTo: 'accountsIncome' })}
                onOpenPayment={(id, type) => openPaymentPage(id, type, invoiceJournal?.type === 'Income'
                  ? { returnTo: { tab: 'accountsIncome' } } : undefined)}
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
                key={invoiceJournal?.type === 'Expense' ? 'overview-expense' : 'expense'}
                overviewPeriod={invoiceJournal?.type === 'Expense' ? invoiceJournal.period : undefined}
                initialPosition={invoiceJournal?.type === 'Expense' ? invoiceJournal.position : undefined}
                onLeaveOverviewJournal={rememberInvoiceJournalPosition}
                onBackToAccountingOverview={invoiceJournal?.type === 'Expense' ? () => handleTabChange('accountingOverview') : undefined}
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
                onOpenPayment={(id, type) => openPaymentPage(id, type, invoiceJournal?.type === 'Expense'
                  ? { returnTo: { tab: 'accountsExpense' } } : undefined)}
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

      case 'acts': {
        const rememberPosition = (position?: ActsJournalPosition) => {
          if (actJournal && position) {
            setOverviewActJournal(current => current === actJournal ? { ...current, position } : current);
          }
        };
        return permissions.acts.canView
          ? (
              <Acts
                key={actJournal ? 'overview-acts' : 'acts'}
                overviewPeriod={actJournal?.period}
                initialPosition={actJournal?.position}
                onBackToAccountingOverview={actJournal ? () => handleTabChange('accountingOverview') : undefined}
                onOpenAct={(id, position) => {
                  rememberPosition(position);
                  openActDetail(id, { tab: 'acts' });
                }}
                onCreateActPage={(initialValues, position) => {
                  rememberPosition(position);
                  openActCreate({ initialValues, returnTo: { tab: 'acts' } });
                }}
                onOpenClient={(id, position) => {
                  rememberPosition(position);
                  handleOpenClient(id, undefined, { returnTo: { tab: 'acts' } });
                }}
                onOpenInvoiceEditor={(id, position) => {
                  rememberPosition(position);
                  openInvoicePage(id, { returnTo: { tab: 'acts' } });
                }}
              />
            )
          : renderNoAccess('Раздел актов недоступен для вашей роли.');
      }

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
      case 'moneyCash':
      case 'moneyCards':
      case 'moneyEMoney':
      case 'moneyTotal': {
        if (!permissions.payments.canView) return renderNoAccess('Раздел денег недоступен для вашей роли.');
        const tab = activeTab;
        const sources = { moneyBank: 'Bank', moneyCash: 'Cash', moneyCards: 'Card', moneyEMoney: 'EMoney', moneyTotal: 'Total' } as const;
        const journal = overviewMoneyJournal?.scope === overviewScope && overviewMoneyJournal.tab === tab
          ? overviewMoneyJournal : undefined;
        const period = journal?.period;
        return <MoneyOperations
          key={period ? JSON.stringify([tab, period]) : undefined}
          source={sources[tab]}
          overviewPeriod={period}
          initialPosition={journal?.position}
          onBackToAccountingOverview={period ? () => handleTabChange('accountingOverview') : undefined}
          onOpenInvoice={(id, type, position) => {
            if (!permissions.accounts.canView) return;
            if (journal && position) {
              setOverviewMoneyJournal(current => current === journal ? { ...current, position } : current);
            }
            openInvoicePage(id, { ...(type ? { type } : {}), returnTo: { tab } });
          }}
        />;
      }

      case 'accountingOverview': {
        return canAccessTab('accountingOverview', permissions)
          ? <AccountingOverview
              key={overviewScope}
              view={accountingOverviewView?.scope === overviewScope ? accountingOverviewView.view : undefined}
              onViewChange={view => setAccountingOverviewView({ scope: overviewScope, view })}
              canViewMoney={permissions.payments.canView}
              canViewAccounts={permissions.accounts.canView}
              canViewActs={permissions.acts.canView}
              canViewContracts={permissions.contracts.canView}
              canViewTaxRegister={isAdminRole}
              onNavigate={handleTabChange}
              onOpenMoneyJournal={(tab, period) => {
                if (!permissions.payments.canView) return;
                handleTabChange(tab);
                setOverviewMoneyJournal({ scope: overviewScope, tab, period });
              }}
              onOpenInvoiceJournal={(type, period) => {
                if (!permissions.accounts.canView) return;
                handleTabChange(type === 'Income' ? 'accountsIncome' : 'accountsExpense');
                setSelectedInvoiceId(null);
                setInvoiceReturnContext(null);
                setTaskBillingAnalysis(null);
                setOverviewInvoiceJournal({ scope: overviewScope, type, period });
              }}
              onOpenActJournal={period => {
                if (!permissions.acts.canView) return;
                handleTabChange('acts');
                setOverviewActJournal({ scope: overviewScope, period });
              }}
              onOpenInvoice={(id, type) => openInvoicePage(id, { type, returnTo: { tab: 'accountingOverview' } })}
              onOpenPayment={permissions.payments.canView ? (id, type) => {
                void openPaymentPage(id, type, { returnTo: { tab: 'accountingOverview' } });
              } : undefined}
              onOpenContracts={filters => {
                if (!permissions.contracts.canView) return;
                handleTabChange('contracts');
                setContractJournal({ scope: overviewScope, filters });
              }}
            />
          : renderNoAccess('Обзор бухгалтерии недоступен для вашей роли.');
      }

      case 'contracts':
        return permissions.contracts.canView
          ? (
              <Contracts
                key={currentContractJournal ? `overview:${overviewScope}` : 'contracts'}
                initialFilters={currentContractJournal?.filters}
                initialPosition={currentContractJournal?.position}
                onBackToAccountingOverview={currentContractJournal ? () => handleTabChange('accountingOverview') : undefined}
                onOpenContract={(id, position) => {
                  if (currentContractJournal && position) setContractJournal({ ...currentContractJournal, position });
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

      case 'contractDetail': {
        const organizationId = permissions.legalEntities.canView && contractOrganization?.scope === contractPartiesScope
          ? contractOrganization.entityId : null;
        return permissions.contracts.canView && selectedContractId
          ? (
              <>
              <div hidden={organizationId !== null}>
              <ContractDetailPage
                contractId={selectedContractId}
                initialPaymentListPosition={contractPaymentReturn?.contractId === selectedContractId ? contractPaymentReturn.position : undefined}
                initialDocumentListPosition={contractDocumentReturn?.contractId === selectedContractId ? contractDocumentReturn.position : undefined}
                initialCaseDocumentPosition={contractCaseDocumentReturn?.contractId === selectedContractId ? contractCaseDocumentReturn.position : undefined}
                initialTaskListPosition={contractTaskReturn?.contractId === selectedContractId ? contractTaskReturn.position : undefined}
                initialPartiesPosition={contractPartiesReturn?.contractId === selectedContractId ? contractPartiesReturn.position : undefined}
                onBack={() => {
                  closeContractOrganization();
                  setActiveTab(contractReturnTab ?? 'contracts');
                  setContractReturnTab(null);
                }}
                onOpenClient={(id, partiesPosition) =>
                  handleOpenClient(id, undefined, { returnTo: { tab: 'contractDetail', contractId: selectedContractId, partiesPosition } })
                }
                onOpenLegalEntity={permissions.legalEntities.canView ? (entityId) =>
                  setContractOrganization({ scope: contractPartiesScope, entityId }) : undefined}
                onOpenInvoiceEditor={(id, position) =>
                  openInvoicePage(id, { returnTo: { tab: 'contractDetail', contractId: selectedContractId, position } })
                }
                onOpenActEditor={(id, position) => openActDetail(id, { tab: 'contractDetail', contractId: selectedContractId, position })}
                onOpenMoneyEditor={permissions.payments.canView ? (id, type, position) => {
                  void openPaymentPage(id, type, { returnTo: { tab: 'contractDetail', contractId: selectedContractId, position } });
                } : undefined}
                onOpenTask={permissions.tasks.canView ? (id, position) => openTaskDetail(id, {
                  returnTo: 'contractDetail', contractTasks: position,
                }) : undefined}
                onOpenCaseDocuments={permissions.cases.canView ? (id, position) => {
                  openCaseDetailSection(id, 'documents');
                  contractCaseDocumentOrigin.current = { contractId: selectedContractId, position };
                } : undefined}
              />
              </div>
              {organizationId !== null && (
                <LegalEntities key={contractPartiesScope} initialLegalEntityId={organizationId} detailOnly
                  onDetailClose={closeContractOrganization} />
              )}
              </>
            )
          : renderNoAccess('Раздел договоров недоступен для вашей роли.');
      }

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
                initialSection={userDetailInitialSection}
                canOpenContractorPaymentLinks={permissions.payments.canView}
                onOpenContractorPayment={(paymentId) => {
                  if (!selectedUserId) {
                    return;
                  }
                  void openPaymentPage(paymentId, 'Expense', {
                    returnTo: { tab: 'userDetail', userId: selectedUserId },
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
          onOpenCalendar={() => handleTabChange(permissions.tasks.canView ? 'tasksCalendar' : 'courtCases')}
          calendarAvailable={permissions.tasks.canView}
        />
        <AppealDeadlineDialog
          userId={user.id}
          enabled={permissionsLoaded && permissions.cases.canEdit && tomorrowCourtReminderDone}
          onOpenCase={(caseId) => openCaseDetailSection(caseId, 'court')}
          onOpenTask={permissions.tasks.canView ? (taskId) => openTaskDetail(taskId, { returnTo: activeTab }) : undefined}
        />
        <DoubleHorizontalScrollbars />
        <Navigation activeTab={activeTab} onTabChange={handleTabChange} />
        <div className="flex min-h-screen flex-col">
          <TopBar
            title={tabNames[activeTab] ?? ''}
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
                {permissions.accounts.canView && permissions.tasks.canView && taskBillingAnalysis?.ownerId === user.id && (
                  activeTab === 'accountsIncome'
                  || (activeTab === 'caseDetail' && caseReturnTab === 'accountsIncome')
                  || (activeTab === 'clientDetail' && (clientReturnTab?.tab === 'accountsIncome'
                    || (clientReturnTab?.tab === 'caseDetail' && caseReturnTab === 'accountsIncome')))
                ) && (
                  <div hidden={activeTab !== 'accountsIncome' || !taskBillingAnalysis.open || Boolean(permissions.legalEntities.canView && taskBillingOrganization?.ownerId === user.id)}>
                    <div className="px-3 pt-3 lg:px-4">
                      <button type="button" onClick={() => setTaskBillingAnalysis({ ownerId: user.id, open: false })}
                        className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                        К доходным счетам
                      </button>
                    </div>
                    <TaskJournal
                      key={`accounting-billing-${user.id}`}
                      billingAnalysisMode
                      invoiceTaskReviewRequest={taskBillingAnalysis.open && billingReview?.actorId === user.id ? billingReview : undefined}
                      onInvoiceTaskReviewHandled={key => setBillingReview(current => current?.key === key ? null : current)}
                      onOpenClient={handleOpenTaskClient}
                      onOpenCase={openRelatedCase}
                      onOpenLegalEntity={handleOpenBillingOrganization}
                      onCreateInvoiceDraft={permissions.accounts.canCreate ? openTaskBillingInvoiceDraft : undefined}
                    />
                  </div>
                )}
                {activeTab === 'accountsIncome' && permissions.accounts.canView && permissions.tasks.canView && permissions.legalEntities.canView && taskBillingAnalysis?.ownerId === user.id && taskBillingAnalysis.open && taskBillingOrganization?.ownerId === user.id && (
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
      <AppThemeProvider>
        <ToastProvider>
          <DialogProvider>
            <AppContent />
          </DialogProvider>
        </ToastProvider>
      </AppThemeProvider>
    </AuthProvider>
  );
}

export default App;
