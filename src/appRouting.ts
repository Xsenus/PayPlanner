import { ALL_TABS, type Tab } from './types/tabs';
import type { RolePermissions } from './types/permissions';

export const LAST_TAB_STORAGE_KEY = 'pp.last_active_tab';
export function getLastTabStorageKey(userId: number | null | undefined): string | null {
  return typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0 ? `${LAST_TAB_STORAGE_KEY}.${userId}` : null;
}

export function getStoredLastTab(userId: number | null | undefined): Tab {
  const key = getLastTabStorageKey(userId);
  if (!key) return 'calendar';
  try {
    const stored = localStorage.getItem(key);
    if (isValidTab(stored) && stored !== 'notifications') {
      if (stored === 'clientDetail') return 'clients';
      if (stored === 'caseDetail') return 'cases';
      if (stored === 'userDetail') return 'users';
      if (stored === 'contractDetail' || stored === 'contractCreate') return 'contracts';
      if (stored === 'actDetail' || stored === 'actCreate') return 'acts';
      return stored;
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 'calendar';
}
export const CASE_DETAIL_TAB_QUERY_PARAM = 'ppCaseTab';
export const CASE_DOCUMENT_QUERY_PARAM = 'ppCaseDocument';

const CASE_DETAIL_TABS = [
  'overview',
  'participants',
  'tasks',
  'court',
  'finance',
  'workOrder',
  'documents',
  'conversation',
  'history',
] as const;

export type CaseDetailRouteTab = typeof CASE_DETAIL_TABS[number];

function isValidTab(value: string | null): value is Tab {
  return value !== null && (ALL_TABS as readonly string[]).includes(value);
}

type TabAccessOptions = {
  isAdminRole?: boolean;
  canManageRoles?: boolean;
  canViewAudit?: boolean;
  canViewSettings?: boolean;
  canViewYandexDisk?: boolean;
  canViewS3Storage?: boolean;
};

type TabAccessRule = (permissions: RolePermissions, options: TabAccessOptions) => boolean;

export const ACCOUNTING_OVERVIEW_SECTIONS = ['accounts', 'acts', 'contracts', 'payments'] as const;

export const TAB_ACCESS_RULES = {
  workspace: () => true,
  notifications: () => true,
  messenger: () => true,
  profile: () => true,
  calendar: (permissions) => permissions.calendar.canView,
  tasks: (permissions) => permissions.tasks.canView,
  tasksUntriaged: (permissions) => permissions.tasks.canView,
  tasksControl: (permissions) => permissions.tasks.canView,
  tasksApprovals: (permissions) => permissions.tasks.canView,
  tasksCalendar: (permissions) => permissions.tasks.canView,
  notes: (permissions) => permissions.notes.canView,
  reports: (permissions) => permissions.reports.canView,
  calculator: (permissions) => permissions.calculator.canView,
  legalEntities: (permissions) => permissions.legalEntities.canView,
  cases: (permissions) => permissions.cases.canView,
  courtCases: (permissions) => permissions.cases.canView,
  caseDetail: (permissions) => permissions.cases.canView,
  requests: (permissions) => permissions.requests?.canView === true,
  clients: (permissions) => permissions.clients.canView,
  contacts: (permissions) => permissions.clients.canView || permissions.legalEntities.canView,
  contactsClients: (permissions) => permissions.clients.canView,
  contactsLegal: (permissions) => permissions.legalEntities.canView,
  contactsExternal: (permissions) => permissions.clients.canView,
  clientDetail: (permissions) => permissions.clients.canView,
  accountingOverview: (permissions) => ACCOUNTING_OVERVIEW_SECTIONS.some(section => permissions[section].canView),
  accounts: (permissions) => permissions.accounts.canView,
  accountsIncome: (permissions) => permissions.accounts.canView,
  accountsExpense: (permissions) => permissions.accounts.canView,
  installments: (permissions) => permissions.accounts.canView,
  acts: (permissions) => permissions.acts.canView,
  actsIncome: (permissions) => permissions.acts.canView,
  actsExpense: (permissions) => permissions.acts.canView,
  actCreate: (permissions) => permissions.acts.canView && permissions.acts.canCreate,
  actDetail: (permissions) => permissions.acts.canView,
  payments: (permissions) => permissions.payments.canView,
  paymentsIncome: (permissions) => permissions.payments.canView,
  paymentsExpense: (permissions) => permissions.payments.canView,
  moneyBank: (permissions) => permissions.payments.canView,
  moneyCash: (permissions) => permissions.payments.canView,
  moneyCards: (permissions) => permissions.payments.canView,
  moneyEMoney: (permissions) => permissions.payments.canView,
  moneyTotal: (permissions) => permissions.payments.canView,
  payroll: (_permissions, options) => options.isAdminRole === true,
  contracts: (permissions) => permissions.contracts.canView,
  contractCreate: (permissions) => permissions.contracts.canView && permissions.contracts.canCreate,
  contractDetail: (permissions) => permissions.contracts.canView,
  companyProfile: (permissions, options) => options.isAdminRole === true || permissions.companyProfile?.canView === true,
  users: (_permissions, options) => options.isAdminRole === true,
  userDetail: (_permissions, options) => options.isAdminRole === true,
  userActivity: (_permissions, options) => options.isAdminRole === true,
  roles: (_permissions, options) => options.canManageRoles === true,
  audit: (_permissions, options) => options.canViewAudit === true,
  yandexDisk: (_permissions, options) => options.canViewYandexDisk === true,
  s3Storage: (_permissions, options) => options.canViewS3Storage === true,
  settings: (_permissions, options) => options.canViewSettings === true,
  dictionaries: (permissions) => permissions.dictionaries.canView,
} satisfies Record<Tab, TabAccessRule>;

export function canAccessTab(tab: Tab, permissions: RolePermissions, options: TabAccessOptions = {}): boolean {
  return TAB_ACCESS_RULES[tab](permissions, options);
}

export function selectAccessibleFallbackTab(accessibleTabs: readonly Tab[]): Tab {
  if (accessibleTabs.includes('notifications')) {
    return 'notifications';
  }

  if (accessibleTabs.includes('profile')) {
    return 'profile';
  }

  return accessibleTabs[0] ?? 'profile';
}

export function getPathInvoiceId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/invoices\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isInvoicesListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/invoices\/?$/i.test(window.location.pathname);
}

export function getPathPaymentId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/payments\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isPaymentsListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/payments\/?$/i.test(window.location.pathname);
}

export function getPathTaskId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/tasks\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isTasksListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/tasks\/?$/i.test(window.location.pathname);
}

export function isTasksCalendarPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/tasks\/calendar\/?$/i.test(window.location.pathname);
}

export function isTasksControlPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/tasks\/control\/?$/i.test(window.location.pathname);
}

export function isTasksUntriagedPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/tasks\/untriaged\/?$/i.test(window.location.pathname);
}

export function isTasksApprovalsPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/tasks\/approvals\/?$/i.test(window.location.pathname);
}

export function isNotificationsPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/notifications\/?$/i.test(window.location.pathname);
}

export function isNotesPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/notes\/?$/i.test(window.location.pathname);
}

export function getPathClientId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/clients\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isClientsListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/clients\/?$/i.test(window.location.pathname);
}

export function isCasesListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/cases\/?$/i.test(window.location.pathname);
}

export function isCourtCasesListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/court-cases\/?$/i.test(window.location.pathname);
}

export function getPathCaseId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/cases\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function getPathContractId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/contracts\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isContractsListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/contracts\/?$/i.test(window.location.pathname);
}

export function getPathActId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const match = window.location.pathname.match(/^\/acts\/(\d+)\/?$/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function isActsListPath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/acts\/?$/i.test(window.location.pathname);
}

export function isActCreatePath(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  return /^\/acts\/new\/?$/i.test(window.location.pathname);
}

function isPaymentsTab(tab: Tab): tab is 'payments' | 'paymentsIncome' | 'paymentsExpense' {
  return tab === 'payments' || tab === 'paymentsIncome' || tab === 'paymentsExpense';
}

function isAccountsTab(tab: string | null): tab is 'accounts' | 'accountsIncome' | 'accountsExpense' {
  return tab === 'accounts' || tab === 'accountsIncome' || tab === 'accountsExpense';
}

function isActsTab(tab: string | null): tab is 'acts' | 'actsIncome' | 'actsExpense' {
  return tab === 'acts' || tab === 'actsIncome' || tab === 'actsExpense';
}

function isContractReturnTab(tab: string | null): tab is 'contracts' | 'accounts' | 'accountsIncome' | 'accountsExpense' {
  return tab === 'contracts' || tab === 'accounts' || tab === 'accountsIncome' || tab === 'accountsExpense';
}

function isActReturnTab(tab: string | null): tab is 'acts' | 'actsIncome' | 'actsExpense' {
  return tab === 'acts' || tab === 'actsIncome' || tab === 'actsExpense';
}

function isCaseDetailRouteTab(tab: string | null): tab is CaseDetailRouteTab {
  return tab !== null && (CASE_DETAIL_TABS as readonly string[]).includes(tab);
}

export function getInitialCaseDetailTab(): CaseDetailRouteTab | null {
  if (typeof window === 'undefined' || !getPathCaseId()) {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const tab = params.get(CASE_DETAIL_TAB_QUERY_PARAM);
  return isCaseDetailRouteTab(tab) ? tab : null;
}

export function getInitialCaseDocumentId(): number | undefined {
  if (getInitialCaseDetailTab() !== 'documents') return undefined;
  const value = new URLSearchParams(window.location.search).get(CASE_DOCUMENT_QUERY_PARAM);
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return id <= 2147483647 ? id : undefined;
}

export function getInitialTab(userId?: number | null): Tab {
  if (typeof window === 'undefined') {
    return 'calendar';
  }

  const params = new URLSearchParams(window.location.search);
  const urlTab = params.get('ppTab');
  const hasNotificationsPath = isNotificationsPath();
  const hasStaleNotificationsPath = hasNotificationsPath && isValidTab(urlTab) && urlTab !== 'notifications';

  if (getPathClientId()) {
    return 'clientDetail';
  }

  if (isClientsListPath()) {
    return 'clients';
  }

  if (getPathCaseId()) {
    return 'caseDetail';
  }

  if (isCasesListPath()) {
    return 'cases';
  }

  if (isCourtCasesListPath()) {
    return 'courtCases';
  }

  if (hasNotificationsPath && !hasStaleNotificationsPath) {
    return 'notifications';
  }

  if (isNotesPath()) {
    return 'notes';
  }

  if (getPathInvoiceId() || isInvoicesListPath()) {
    return isAccountsTab(urlTab) ? urlTab : 'accounts';
  }

  if (getPathPaymentId() || isPaymentsListPath()) {
    return isPaymentsTab(urlTab as Tab) ? (urlTab as Tab) : 'payments';
  }

  if (getPathTaskId() || isTasksListPath()) {
    return 'tasks';
  }

  if (isTasksControlPath()) {
    return 'tasksControl';
  }

  if (isTasksUntriagedPath()) {
    return 'tasksUntriaged';
  }

  if (isTasksApprovalsPath()) {
    return 'tasksApprovals';
  }

  if (isTasksCalendarPath()) {
    return 'tasksCalendar';
  }

  if (getPathContractId()) {
    return 'contractDetail';
  }

  if (isContractsListPath()) {
    return 'contracts';
  }

  if (isActCreatePath()) {
    return 'actCreate';
  }

  if (getPathActId()) {
    return 'actDetail';
  }

  if (isActsListPath()) {
    return isActsTab(urlTab) ? urlTab : 'acts';
  }

  if (isValidTab(urlTab)) {
    if (urlTab === 'clientDetail') {
      return 'clients';
    }

    return urlTab;
  }

  return getStoredLastTab(userId);
}

export function getTabHref(tab: Tab): string {
  if (tab === 'tasks') {
    return '/tasks';
  }

  if (tab === 'notifications') {
    return '/notifications';
  }

  if (tab === 'notes') {
    return '/notes';
  }

  if (tab === 'tasksApprovals') {
    return '/tasks/approvals';
  }

  if (tab === 'tasksControl') {
    return '/tasks/control';
  }

  if (tab === 'tasksUntriaged') {
    return '/tasks/untriaged';
  }

  if (tab === 'tasksCalendar') {
    return '/tasks/calendar';
  }

  if (tab === 'clients') {
    return '/clients';
  }

  if (tab === 'cases') {
    return '/cases';
  }

  if (tab === 'courtCases') {
    return '/court-cases';
  }

  if (isAccountsTab(tab)) {
    return tab === 'accounts' ? '/invoices' : `/invoices?ppTab=${tab}`;
  }

  if (isPaymentsTab(tab)) {
    return tab === 'payments' ? '/payments' : `/payments?ppTab=${tab}`;
  }

  if (isActsTab(tab)) {
    return tab === 'acts' ? '/acts' : `/acts?ppTab=${tab}`;
  }

  if (tab === 'contracts') {
    return '/contracts';
  }

  return `/?ppTab=${tab}`;
}

export function getInitialUserId(): number | null {
  if (typeof window === 'undefined') {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const rawValue = params.get('userId');
  if (!rawValue) {
    return null;
  }

  const nextValue = Number(rawValue);
  return Number.isInteger(nextValue) && nextValue > 0 ? nextValue : null;
}

export function getInitialInvoiceId(): number | null {
  return getPathInvoiceId();
}

export function getInitialPaymentId(): number | null {
  return getPathPaymentId();
}

export function getInitialTaskId(): number | null {
  return getPathTaskId();
}

export function getInitialClientId(): number | null {
  return getPathClientId();
}

export function getInitialLegalEntityId(): number | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const value = params.get('ppLegalEntityId');
  if (params.get('ppTab') !== 'legalEntities' || !value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function getInitialContractId(): number | null {
  return getPathContractId();
}

export function getInitialContractReturnTab(): 'contracts' | 'accounts' | 'accountsIncome' | 'accountsExpense' | null {
  if (typeof window === 'undefined' || !getPathContractId()) {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const rawValue = params.get('ppReturnTab');
  return isContractReturnTab(rawValue) ? rawValue : null;
}

export function getInitialActId(): number | null {
  return getPathActId();
}

export function getInitialActReturnTab(): 'acts' | 'actsIncome' | 'actsExpense' | null {
  if (typeof window === 'undefined' || (!getPathActId() && !isActCreatePath())) {
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const rawValue = params.get('ppReturnTab');
  return isActReturnTab(rawValue) ? rawValue : null;
}
