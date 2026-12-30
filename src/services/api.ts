import { acknowledgePaymentCreate, assertPaymentCreateOwner, fencePaymentCreateAdoption, createPaymentGuarded, inspectPaymentCreate, openCommittedPaymentCreate, paymentCreateTokenMatches,
  type PaymentCreateContext, type PaymentCreateOwner, type PaymentCreatePorts, type PendingPaymentCreate } from './paymentCreateAttempts';
import { createClientRequestId } from '../utils/clientRequestId';
import { awaitAbortableRequest } from '../utils/awaitAbortableRequest';
import { createActGuarded, type ActCreateOptions } from './actCreateAttempts';
import { balanceApplicationInspectionPath, parseBalanceApplicationInspection, parseManagedBalanceApplicationResult, prepareBalanceApplicationCommand, type BalanceApplicationOwnerKind } from './balanceApplicationInspection';
import { API_BASE_URL } from './apiBaseUrl';
import { createSecurityCenterService } from './securityCenter';
import { parseCompanyBankBindingReceipt, parseCompanyBankMatchReport } from './companyBankBindings';
import { acknowledgeBalanceApplication, applyBalanceGuarded, balanceApplicationInFlight, cancelBalanceApplication,
  canContinueBalanceApplication, inspectBalanceApplication, openAcknowledgedBalanceApplication, pendingBalanceApplication, pendingBalanceApplications,
  type BalanceApplicationPorts, type PendingBalanceApplication, type ReadyBalanceApplication } from './balanceApplicationAttempts';
import type { DocumentImagePrintOptions } from '../types/documentImagePrint';
import type { CourtMonitoringStatus, CourtSchedulerOverview } from '../types/courtMonitoring';
import { apiFetch as fetch } from './apiTransport';
import { authService, assertAuthSessionIdentity, captureAuthSessionIdentity, AuthSessionChangedError, type AuthSessionIdentity } from './authService';
import { TaskFileUploadAcceptedError } from './taskFileUploadReceipt';
import { beginCaseDocumentUpload, beginCaseDocumentGeneration, confirmCaseDocumentUpload, confirmPublishedCaseDocumentUploads,
  confirmRetiredCaseDocumentUpload, confirmCompletedCaseDocumentUpload, isCaseDocumentUploadActorCurrent,
  getUnconfirmedCaseDocumentUploadKeys, isCaseFolderBindingVersion } from './caseDocumentUploadAttempts';
import type { TaskStickerStyles } from '../utils/taskStickerStyles';
import type { PostalTrackingStatus } from '../utils/postalTracking';

export const AUTH_SESSION_EXPIRED_EVENT = 'payplanner:auth-session-expired';
const CASE_DOCUMENT_UPLOAD_TIMEOUT_MS = 300_000;
const CASE_DOCUMENT_UPLOAD_TIMEOUT_MESSAGE = 'Сервер не подтвердил загрузку за пять минут. Проверьте состояние загрузок.';
type CaseDocumentUploadProof = { documentKey: string | null; documentType: string; status: string; caseFolderBindingVersion?: string };
export type LegalEntityDirectoryItem = Pick<LegalEntitySummary, 'id' | 'shortName' | 'fullName' | 'inn' | 'phone' | 'email'>;

export interface SalesRequestInvoiceCandidate {
  invoiceId: number;
  number: string;
  date: string;
  sellerCompanyId: number;
  sellerBranchId: number | null;
}
export interface TaskFileUploadState {
  uploadKey: string;
  fileName: string;
  status: 'uploaded' | 'waiting' | 'retrying' | 'paused' | 'failed' | 'manualRetry';
  fileId: number | null;
  message: string;
}
export interface TaskFileUploadPage {
  items: TaskFileUploadState[];
  nextCursor: string | null;
}
export interface CaseDocumentGenerationState {
  kind: string;
  requestSha256: string;
  templateKey: string | null;
  documentType: string | null;
  status: string | null;
  sourceVerified: boolean;
  financialKind?: 'invoice' | 'act' | 'contract' | null;
}
export interface CaseDocumentUploadState {
  uploadKey: string;
  fileName: string | null;
  status: 'uploaded' | 'waiting' | 'retrying' | 'manualRetry' | 'paused' | 'failed' | 'unknown' | 'retired';
  documentId: number | null;
  version: number | null;
  sha256: string | null;
  contentType: string | null;
  requestedDocumentKey: string | null;
  documentKey: string | null;
  documentType: string | null;
  requestedStatus: string | null;
  message: string;
  generation?: CaseDocumentGenerationState | null;
  caseFolderBindingVersion?: string;
}
export interface CaseDocumentUploadPage {
  items: CaseDocumentUploadState[];
  nextCursor: string | null;
}
export type StorageOperationStatus = 'pending' | 'running' | 'unknown' | 'succeeded' | 'failed' | 'deadLetter';
export interface StorageCasePublicationOperationDto {
  id: string;
  storageObjectId: string;
  fileName: string;
  status: StorageOperationStatus;
  attemptCount: number;
  nextAttemptAt?: string | null;
  leaseExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  canRetry: boolean;
  isRetired?: boolean;
}
export interface StorageCasePublicationPageDto {
  items: StorageCasePublicationOperationDto[];
  nextCursor: string | null;
}
export class ApiHttpFailure extends Error {
  public readonly code?: string;
  public readonly details?: unknown;

  constructor(public readonly status: number, message: string, info?: string | { code: string; scheduleConfirmationToken?: string }) {
    super(message);
    if (typeof info === 'string') this.code = info;
    else this.details = info;
  }
}
const AUTH_SESSION_EXPIRED_MESSAGE = 'Сессия истекла. Войдите снова.';
const AUTH_TOKEN_STORAGE_KEYS = ['pp_token', 'auth_token', 'pp.jwt'];

type ApiRequestOptions = RequestInit & {
  suppressAuthSessionExpired?: boolean;
  expectedStatus?: number;
  caseGenerationKey?: string;
  actCreateKey?: string;
  caseUploadActorToken?: string | null;
  paymentCreateActor?: PaymentCreateOwner;
  taskUploadReceipt?: { taskId: number; uploadKey: string; actorToken: string | null };
};

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function getAuthToken(): string | null {
  return (
    AUTH_TOKEN_STORAGE_KEYS.map((key) => localStorage.getItem(key)).find(Boolean) ||
    sessionStorage.getItem('auth_token') ||
    null
  );
}

function notifyAuthSessionExpired() {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(new CustomEvent(AUTH_SESSION_EXPIRED_EVENT));
}

export type DictKind =
  | 'deal-types'
  | 'income-types'
  | 'payment-sources'
  | 'departments'
  | 'services'
  | 'service-categories'
  | 'client-statuses'
  | 'payment-statuses'
  | 'document-statuses'
  | 'countries'
  | 'base-currencies'
  | 'service-languages'
  | 'organization-forms'
  | 'timezones'
  | 'tax-systems'
  | 'tax-system-modes'
  | 'invoice-units'
  | 'invoice-item-names';

export type DictItemByKind<K extends DictKind> = K extends 'deal-types'
  ? DealType
  : K extends 'income-types'
  ? IncomeType
  : K extends 'payment-sources'
  ? PaymentSource
  : K extends 'departments'
  ? BaseDictItem
  : K extends 'services'
  ? ServiceDictionaryItem
  : K extends 'service-categories'
  ? ServiceCategoryDictionaryItem
  : K extends 'client-statuses'
  ? ClientStatus
  : K extends 'document-statuses'
  ? DocumentStatusEntity
  : K extends 'countries'
  ? BaseDictItem
  : K extends 'base-currencies'
  ? BaseDictItem
  : K extends 'service-languages'
  ? BaseDictItem
  : K extends 'organization-forms'
  ? BaseDictItem
  : K extends 'timezones'
  ? BaseDictItem
  : K extends 'tax-systems'
  ? BaseDictItem
  : K extends 'tax-system-modes'
  ? BaseDictItem
  : K extends 'invoice-units'
  ? BaseDictItem
  : K extends 'invoice-item-names'
  ? BaseDictItem
  : PaymentStatusEntity;

function pathForKind(kind: DictKind): string {
  return `/dictionaries/${kind}`;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface CaseJournalFields {
  postal: {
    direction: 'incoming' | 'outgoing' | 'unspecified';
    itemType: 'letter' | 'packet' | 'unspecified';
    correspondent: string;
    trackingNumber?: string | null;
    trackingPaused?: boolean;
    subject: string;
    status: 'registered' | 'sent' | 'received' | 'error' | PostalTrackingStatus;
  };
  enforcement: {
    proceedingNumber: string;
    department: string;
    debtor: string;
    officer?: string | null;
    amount: number;
    balance: number;
    action: string;
    status: 'opened' | 'active' | 'partial' | 'terminated' | 'completed';
  };
}

export type CaseJournalKind = keyof CaseJournalFields;
type JournalData<K extends CaseJournalKind> = CaseJournalFields[K] & {
  occurredAt: string;
  documentId?: number | null;
  note?: string | null;
};

export type CaseJournalDraft<K extends CaseJournalKind> = JournalData<K> & {
  entryId?: number;
  expectedVersion?: number;
};

export type CaseJournalRow<K extends CaseJournalKind> = JournalData<K> & {
  id: number;
  entryId: number;
  version: number;
  createdAt: string;
  documentName?: string | null;
  authorName?: string | null;
};

export type CaseJournalPage<T> = PagedResult<T> & { allEvents?: boolean; trackingAvailable?: boolean };

export interface CaseJournalQuery {
  page: number;
  pageSize: number;
  allEvents?: boolean;
  search?: string;
  status?: string;
  direction?: string;
  entryId?: number;
  order?: 'asc' | 'desc';
}

// Keep read-only revision metadata out of the strict append contract.
function journalCommand(kind: CaseJournalKind, draft: CaseJournalDraft<CaseJournalKind> & { operationId: string }) {
  const { operationId, entryId, expectedVersion, occurredAt, status, documentId, note } = draft;
  const common = { operationId, entryId, expectedVersion, occurredAt, status, documentId, note };
  if (kind === 'postal' && 'direction' in draft) {
    const { direction, itemType, correspondent, trackingNumber, trackingPaused, subject } = draft;
    return { ...common, direction, itemType, correspondent, trackingNumber, trackingPaused, subject };
  }
  if (kind === 'enforcement' && 'proceedingNumber' in draft) {
    const { proceedingNumber, department, debtor, officer, amount, balance, action } = draft;
    return { ...common, proceedingNumber, department, debtor, officer, amount, balance, action };
  }
  throw new Error('Проверьте тип записи журнала.');
}

export interface InvoiceReferenceDictionaries {
  invoiceUnits: BaseDictItem[];
  services: ServiceDictionaryItem[];
  serviceCategories: ServiceCategoryDictionaryItem[];
}

export interface UserSettingDto {
  key: string;
  value: string;
  updatedAt?: string;
}

export interface NavigationSettingsDto {
  order: string[];
  labels: Record<string, string>;
  groups: NavigationGroupDto[];
  updatedAt?: string | null;
}

export interface NavigationGroupDto {
  id: string;
  name: string;
  itemIds: string[];
}

export interface AppearanceSettingsDto {
  themeKey: string;
  updatedAt?: string | null;
}

export interface DadataIntegrationSettingsDto {
  apiKeyConfigured: boolean;
  secretConfigured: boolean;
  apiKeyMasked: string;
  secretMasked: string;
  canEdit: boolean;
  updatedAt?: string | null;
}

export interface UpdateDadataIntegrationSettingsRequest {
  apiKey?: string | null;
  secret?: string | null;
}

export interface AppFeatureFlagsDto {
  legal: {
    externalCourtSync: boolean;
    externalCalendarSync: boolean;
    courtEvents: boolean;
    documentTemplateLibrary: boolean;
    externalWorkOrderApproval: boolean;
    clientPortal: boolean;
    offlineCalendarReadOnly: boolean;
  };
}

export interface ClientPortalLoginPreview { displayName: string; emailHint: string; expiresAt: string }
export interface ClientPortalLoginInvitation { loginUrl: string; code: string; expiresAt: string }
export interface ClientPortalCaseListItem { publicId: string; title: string; caseNumber: string; caseType: string; status: string; stage: string; dueDate?: string | null }
export interface ClientPortalHome {
  displayName: string; items: ClientPortalCaseListItem[]; total: number; page: number; pageSize: number;
  upcomingActions?: Array<{ casePublicId: string; caseTitle: string; title: string; dueAt: string; status: string }>;
}
export interface ClientPortalCase {
  publicId: string; title: string; caseNumber: string; caseType: string; status: string; stage: string; startDate?: string | null; dueDate?: string | null;
  deadlines: Array<{ title: string; dueAt: string; status: string }>;
  events?: Array<{ title: string; occurredAt: string; eventType: string; status: string }>;
  documents: Array<{ publicId: string; name: string; documentType: string; status: string; version: number; sizeBytes: number; uploadedAt: string }>;
  invoices: Array<{ number: string; date: string; amount: number; status: string; workflowStatus: string }>;
  acts?: Array<{ number: string; date: string; amount: number; status: string; workflowStatus: string }>;
  contracts?: Array<{ number: string; date: string; amount?: number | null; status: string; validUntil?: string | null }>;
  approvals: Array<{ version: number; status: string; createdAt: string; expiresAt: string; decisionAt?: string | null }>;
}
export interface ClientPortalProfile { displayName: string; email: string; accountType: string; securityNotificationsEnabled: boolean; activeSessionCount: number; activeCaseCount: number }
export interface ClientPortalCaseAccess {
  accountId: number; displayName: string; email: string; accountType: 'client' | 'representative'; isActive: boolean;
  canViewCaseSummary: boolean; canViewDeadlines: boolean; canViewDocuments: boolean; canViewFinance: boolean;
  canViewApprovals: boolean; canViewMessages: boolean; documentIds: number[];
}
export interface ClientPortalAudit { eventType: string; targetType: string; targetKey: string; occurredAt: string; displayName: string; email: string }
export interface ClientPortalAccessRequest {
  email: string; displayName: string; accountType: 'client' | 'representative'; clientId?: number | null;
  legalEntityId?: number | null; clientCaseId: number; canViewCaseSummary: boolean; canViewDeadlines: boolean;
  canViewDocuments: boolean; canViewFinance: boolean; canViewApprovals: boolean; canViewMessages: boolean; documentIds: number[];
}
export type ClientPortalCasePreviewRequest = { accountId: number } | Pick<
  ClientPortalAccessRequest, 'email' | 'canViewDeadlines' | 'canViewDocuments' | 'canViewFinance' | 'canViewApprovals' | 'documentIds'
>;

export type AppReleaseItemType = 'new' | 'improved' | 'fixed' | 'important';

export interface AppReleaseItemDto {
  type: AppReleaseItemType | string;
  text: string;
}

export interface AppReleaseDto {
  id: number;
  releaseId: string;
  version: string;
  releasedAt: string;
  title: string;
  summary: string;
  items: AppReleaseItemDto[];
}

export interface AppReleaseAdminDto extends AppReleaseDto {
  isActive: boolean;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface SaveAppReleaseRequest {
  releaseId: string;
  version: string;
  releasedAt: string;
  title: string;
  summary: string;
  isActive: boolean;
  items: AppReleaseItemDto[];
}

export interface AppVersionLatestDto {
  currentVersion: string;
  latestRelease?: AppReleaseDto | null;
  seenByCurrentUser: boolean;
}

export interface CasePositionTemplateDto {
  id: number;
  title: string;
  text: string;
  scope: 'shared' | 'personal';
  updatedAt: string;
  canManage: boolean;
}

export interface CasePositionTemplateListDto {
  items: CasePositionTemplateDto[];
  canManageShared: boolean;
}

export interface LegalIntegrationDiagnosticsDto {
  generatedAt: string;
  hasEnabledExternalLegalFlags: boolean;
  items: LegalIntegrationDiagnosticItemDto[];
}

export interface LegalIntegrationDiagnosticItemDto {
  key: string;
  label: string;
  featureFlagPath: string;
  enabled: boolean;
  status: string;
  safeToRun: boolean;
  message: string;
}

export interface CalendarSyncProviderDto {
  key: string;
  label: string;
  kind: string;
  status: string;
  isAvailable: boolean;
  featureFlagEnabled: boolean;
  requiresOAuth: boolean;
  supportsManualExport: boolean;
  supportsBackgroundSync: boolean;
  supportsTwoWaySync: boolean;
  supportedTargets: string[];
  message: string;
}

export interface CalendarSyncReadinessDto {
  generatedAt: string;
  externalCalendarSyncEnabled: boolean;
  googleCalendarSyncEnabled?: boolean | null;
  yandexCalendarSyncEnabled?: boolean | null;
  readyToConnect: boolean;
  items: CalendarSyncReadinessItemDto[];
}

export interface CalendarSyncReadinessItemDto {
  key: string;
  label: string;
  status: string;
  isReady: boolean;
  isRequired: boolean;
  severity: string;
  message: string;
}

export interface CalendarSyncSettingsDto {
  externalCalendarSyncEnabled?: boolean | null;
  googleCalendarSyncEnabled?: boolean | null;
  yandexCalendarSyncEnabled?: boolean | null;
  googleSyncIntervalMinutes: number;
  yandexSyncIntervalMinutes: number;
  manualFullSyncCooldownMinutes: number;
  completedTaskCalendarAction: string;
  completedTaskGoogleColorId: string;
  syncMode: string;
  conflictResolutionMode: string;
  userControlMode: string;
  defaultSyncFromDate?: string | null;
  inactiveUserAction: string;
  requireManualConfirmation: boolean;
  dryRunConfirmed: boolean;
  notes: string;
  updatedAt?: string | null;
}

export interface UpdateCalendarSyncSettingsRequest {
  externalCalendarSyncEnabled?: boolean | null;
  googleCalendarSyncEnabled?: boolean | null;
  yandexCalendarSyncEnabled?: boolean | null;
  googleSyncIntervalMinutes?: number;
  yandexSyncIntervalMinutes?: number;
  manualFullSyncCooldownMinutes?: number;
  completedTaskCalendarAction?: string;
  completedTaskGoogleColorId?: string;
  syncMode?: string;
  conflictResolutionMode?: string;
  userControlMode?: string;
  defaultSyncFromDate?: string | null;
  inactiveUserAction?: string;
  requireManualConfirmation?: boolean;
  dryRunConfirmed?: boolean;
  notes?: string;
}

export interface CalendarSyncLogEntryDto {
  provider: string;
  providerLabel: string;
  id: number;
  connectionId?: number | null;
  userId?: number | null;
  userName: string;
  userEmail: string;
  taskJournalItemId?: number | null;
  calendarOwnerUserId?: number | null;
  taskAssigneeUserId?: number | null;
  taskTitle: string;
  taskObjectName: string;
  taskAssigneeName: string;
  calendarName: string;
  calendarOwnerName: string;
  calendarOwnerEmail: string;
  targetType: string;
  targetLabel: string;
  direction: string;
  directionLabel: string;
  operation: string;
  operationLabel: string;
  status: string;
  statusLabel: string;
  message: string;
  details: string;
  changeSummary: string;
  actorLabel: string;
  calendarRoleLabel: string;
  createdAt: string;
}

export interface CalendarSyncQueueEntryDto {
  id: string;
  taskId: number;
  provider: 'google-calendar' | 'yandex-calendar' | null;
  status: 'failed' | 'unknown-outcome';
  attemptCount: number;
  updatedAt: string;
  canRetry: boolean;
  message: string;
}

export interface CalendarSyncQueuePageDto {
  items: CalendarSyncQueueEntryDto[];
  nextBeforeId: string | null;
  pending: number;
}

export interface CalendarSyncLogPageDto {
  items: CalendarSyncLogEntryDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface GoogleCalendarStartAuthResponseDto {
  state: string;
  authUrl: string;
  pollIntervalMs: number;
}

export interface GoogleCalendarAuthStatusDto {
  state: string;
  status: string;
  completed: boolean;
  detail?: string | null;
  returnUrl?: string | null;
}

export interface GoogleCalendarCalendarDto {
  id: number;
  ownerUserId?: number | null;
  ownerName?: string | null;
  googleCalendarId: string;
  name: string;
  lastSyncedAt?: string | null;
  watchExpiresAt?: string | null;
  lastError?: string | null;
}

export interface GoogleCalendarConnectionDto {
  id: number;
  googleEmail?: string | null;
  displayName?: string | null;
  isEnabled: boolean;
  syncEnabled: boolean;
  calendarMode: string;
  conflictResolutionMode: string;
  defaultCalendarId?: string | null;
  defaultCalendarName?: string | null;
  accessTokenExpiresAt?: string | null;
  lastFullSyncAt?: string | null;
  lastIncrementalSyncAt?: string | null;
  manualFullSyncCooldownMinutes: number;
  manualFullSyncAvailableAt?: string | null;
  syncFromDate?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  calendars: GoogleCalendarCalendarDto[];
}

export interface GoogleCalendarSyncLogDto {
  id: number;
  taskJournalItemId?: number | null;
  direction: string;
  operation: string;
  status: string;
  message: string;
  createdAt: string;
}

export interface GoogleCalendarStatusDto {
  isAvailable: boolean;
  googleOAuthReady: boolean;
  callbackUrl: string;
  connection?: GoogleCalendarConnectionDto | null;
  recentLogs: GoogleCalendarSyncLogDto[];
  pendingChanges?: GoogleCalendarPendingChangeDto[];
}

export interface UpdateGoogleCalendarSettingsRequest {
  isEnabled?: boolean;
  syncEnabled?: boolean;
  calendarMode?: string;
  conflictResolutionMode?: string;
  syncFromDate?: string | null;
}

export interface GoogleCalendarSyncNowResultDto {
  processedTasks: number;
  importedEvents: number;
  errorCount: number;
  message: string;
  status: GoogleCalendarStatusDto;
}

export interface YandexCalendarStartAuthResponseDto {
  state: string;
  authUrl: string;
  pollIntervalMs: number;
}

export interface YandexCalendarAuthStatusDto {
  state: string;
  status: string;
  completed: boolean;
  detail?: string | null;
  returnUrl?: string | null;
}

export interface YandexCalendarCalendarDto {
  id: number;
  ownerUserId?: number | null;
  ownerName?: string | null;
  yandexCalendarId: string;
  name: string;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

export interface YandexCalendarConnectionDto {
  id: number;
  yandexEmail?: string | null;
  displayName?: string | null;
  isEnabled: boolean;
  syncEnabled: boolean;
  calendarMode: string;
  conflictResolutionMode: string;
  defaultCalendarId?: string | null;
  defaultCalendarName?: string | null;
  accessTokenExpiresAt?: string | null;
  lastFullSyncAt?: string | null;
  lastIncrementalSyncAt?: string | null;
  manualFullSyncCooldownMinutes: number;
  manualFullSyncAvailableAt?: string | null;
  syncFromDate?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  calendars: YandexCalendarCalendarDto[];
}

export interface YandexCalendarSyncLogDto {
  id: number;
  taskJournalItemId?: number | null;
  direction: string;
  operation: string;
  status: string;
  message: string;
  createdAt: string;
}

export interface CalendarPendingChangeDto {
  id: number;
  taskId: number;
  crmTitle: string;
  crmVersion: string;
  calendarName?: string | null;
  deleted: boolean;
  title?: string | null;
  descriptionChanged: boolean;
  crmDescription?: string | null;
  description?: string | null;
  crmStartAt: string;
  startAt?: string | null;
  crmDurationMinutes: number;
  durationMinutes?: number | null;
}

export type YandexCalendarPendingChangeDto = CalendarPendingChangeDto;

export interface GoogleCalendarPendingChangeDto extends CalendarPendingChangeDto {
  crmStatus: string;
  status: string | null;
}

export interface YandexCalendarStatusDto {
  isAvailable: boolean;
  yandexOAuthReady: boolean;
  callbackUrl: string;
  connection?: YandexCalendarConnectionDto | null;
  recentLogs: YandexCalendarSyncLogDto[];
  pendingChanges?: YandexCalendarPendingChangeDto[];
}

export interface UpdateYandexCalendarSettingsRequest {
  isEnabled?: boolean;
  syncEnabled?: boolean;
  calendarMode?: string;
  conflictResolutionMode?: string;
  syncFromDate?: string | null;
}

export interface YandexCalendarSyncNowResultDto {
  processedTasks: number;
  importedEvents: number;
  errorCount: number;
  message: string;
  status: YandexCalendarStatusDto;
}

export interface YandexDiskSettingsDto {
  isConfigured: boolean;
  requiresReconnect: boolean;
  rootPath: string;
  tokenPreview?: string | null;
  updatedAt?: string | null;
}

export interface YandexDiskConnectionDto {
  id: string;
  name: string;
  isEnabled: boolean;
  isReadOnly?: boolean;
  isConfigured: boolean;
  requiresReconnect: boolean;
  rootPath: string;
  tokenPreview?: string | null;
  updatedAt?: string | null;
}

export interface YandexDiskConnectionsOverviewDto {
  connections: YandexDiskConnectionDto[];
  oAuthCallbackUrl?: string | null;
}

export interface YandexDiskCapacityDto {
  totalBytes: number;
  availableBytes: number;
  checkedAt: string;
}

export interface StartYandexDiskAuthRequest {
  connectionId?: string | null;
  name?: string | null;
  rootPath?: string | null;
  isEnabled?: boolean;
  isReadOnly?: boolean;
  returnUrl?: string | null;
}

export interface YandexDiskStartAuthResponseDto {
  state: string;
  authUrl: string;
  pollIntervalMs: number;
}

export interface YandexDiskAuthStatusDto {
  state: string;
  status: string;
  completed: boolean;
  detail?: string | null;
  connectionId?: string | null;
  returnUrl?: string | null;
}

export interface UpdateYandexDiskSettingsRequest {
  oAuthToken?: string;
  clearToken?: boolean;
  rootPath?: string;
}

export interface UpsertYandexDiskConnectionRequest extends UpdateYandexDiskSettingsRequest {
  id?: string | null;
  name?: string | null;
  isEnabled?: boolean;
  isReadOnly?: boolean;
}

export interface YandexDiskResourceDto {
  name: string;
  path: string;
  fullPath: string;
  type: string;
  mimeType?: string | null;
  size?: number | null;
  created?: string | null;
  modified?: string | null;
  publicUrl?: string | null;
}

export interface YandexDiskListResponseDto {
  current: YandexDiskResourceDto;
  items: YandexDiskResourceDto[];
  limit: number;
  offset: number;
  total: number;
}

export interface CaseYandexDiskResourceDto {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number | null;
  modified?: string | null;
}

export interface CaseYandexDiskBindingOptionsDto {
  version: string | null;
  connections: { id: string; name: string; rootPath: string }[];
}

export interface CaseYandexDiskListingDto {
  bindingVersion: string;
  checkedAt?: string;
  page: {
    path: string;
    items: CaseYandexDiskResourceDto[];
    isReadOnly?: boolean;
    limit: number;
    offset: number;
    total: number;
  };
}

export interface YandexDiskOperationResultDto {
  success: boolean;
  path: string;
}

export interface YandexDiskConnectionTestStepDto {
  key: string;
  name: string;
  success: boolean;
  message: string;
}

export interface YandexDiskConnectionTestDto {
  success: boolean;
  rootPath: string;
  testFolderPath: string;
  testFilePath: string;
  checkedAt: string;
  steps: YandexDiskConnectionTestStepDto[];
}

export interface YandexDiskTextFileDto {
  path: string;
  content: string;
}

export interface YandexDiskCrmSyncSettingsDto {
  enabled: boolean;
  syncInvoices: boolean;
  syncActs: boolean;
  syncContracts: boolean;
  syncCaseDocuments: boolean;
  syncTaskFiles: boolean;
  overwriteExisting: boolean;
  conflictResolutionMode: string;
  conflictResolutionModeText: string;
  folderTemplate: string;
  fileNameTemplate: string;
  availableTokens: string[];
  updatedAt?: string | null;
}

export interface YandexDiskCrmSyncPreviewItemDto {
  documentKind: string;
  documentType: string;
  enabled: boolean;
  originalFileName: string;
  targetPath: string;
  fullPath: string;
  operation: string;
  operationText: string;
}

export interface YandexDiskCrmSyncPreviewDto {
  syncEnabled: boolean;
  overwriteExisting: boolean;
  conflictResolutionMode: string;
  conflictResolutionModeText: string;
  rootPath: string;
  folderTemplate: string;
  fileNameTemplate: string;
  items: YandexDiskCrmSyncPreviewItemDto[];
}

export interface YandexDiskCrmSyncStatusItemDto {
  documentKind: string;
  objectType: string;
  objectId: number;
  parentObjectId?: number | null;
  fileName?: string | null;
  yandexDiskPath?: string | null;
  status: string;
  statusText: string;
  lastError?: string | null;
  attemptCount: number;
  lastSyncedAt?: string | null;
  updatedAt: string;
}

export interface YandexDiskCrmSyncStatusReportDto {
  pendingCount: number;
  failedCount: number;
  successCount: number;
  lastSuccessfulSyncAt?: string | null;
  recentItems: YandexDiskCrmSyncStatusItemDto[];
}

export interface UpdateYandexDiskCrmSyncSettingsRequest {
  enabled: boolean;
  syncInvoices: boolean;
  syncActs: boolean;
  syncContracts: boolean;
  syncCaseDocuments: boolean;
  syncTaskFiles: boolean;
  overwriteExisting: boolean;
  conflictResolutionMode?: string;
  folderTemplate?: string;
  fileNameTemplate?: string;
}

export interface S3StorageProviderPresetDto {
  key: string;
  name: string;
  endpoint: string;
  region: string;
  forcePathStyle: boolean;
}

export interface S3StorageConnectionDto {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  endpoint: string;
  region: string;
  bucket: string;
  rootPrefix: string;
  isEnabled: boolean;
  isConfigured: boolean;
  accessKeyPreview?: string | null;
  secretKeyPreview?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface S3StorageConnectionsOverviewDto {
  providerPresets: S3StorageProviderPresetDto[];
  connections: S3StorageConnectionDto[];
}

export interface UpsertS3StorageConnectionRequest {
  id?: string | null;
  name: string;
  provider: string;
  endpoint: string;
  region: string;
  bucket: string;
  rootPrefix: string;
  accessKeyId: string;
  secretAccessKey: string;
  clearSecret: boolean;
  isEnabled: boolean;
}

export interface S3StorageConnectionTestStepDto {
  key: string;
  name: string;
  success: boolean;
  message: string;
}

export interface S3StorageConnectionTestDto {
  success: boolean;
  connectionId: string;
  endpoint: string;
  region: string;
  bucket: string;
  testKey: string;
  checkedAt: string;
  steps: S3StorageConnectionTestStepDto[];
}

export interface S3StorageObjectDto {
  name: string;
  path: string;
  key: string;
  type: string;
  contentType?: string | null;
  size?: number | null;
  lastModified?: string | null;
}

export interface S3StorageListResponseDto {
  current: S3StorageObjectDto;
  items: S3StorageObjectDto[];
  limit: number;
  offset: number;
  total: number;
}

export interface S3StorageOperationResultDto {
  success: boolean;
  path: string;
  key: string;
}

export interface S3StorageTextFileDto {
  path: string;
  content: string;
}

export interface RolePermissionAuditRoleDto {
  roleId: number;
  roleName: string;
  isSystemRole: boolean;
  assignedUsersCount: number;
  configuredSectionsCount: number;
  totalSectionsCount: number;
  hasIssues: boolean;
  missingSections: string[];
  unknownSections: string[];
  duplicateSections: string[];
  invalidViewScopeSections: string[];
  capabilityWithoutViewSections: string[];
  restrictedCapabilitySections: string[];
  broadDataScopeSections: string[];
}

export interface RolePermissionAuditReportDto {
  generatedAtUtc: string;
  totalRoles: number;
  readyRoles: number;
  rolesWithIssues: number;
  rolesWithBroadDataScope: number;
  catalogSections: string[];
  dataScopedSections: string[];
  roles: RolePermissionAuditRoleDto[];
}

export interface RoleCalendarVisibleUserOptionDto {
  id: number;
  name: string;
  email: string;
  departmentId?: number | null;
  department?: string | null;
  roleName: string;
}

export type StickyNoteColor = 'yellow' | 'orange' | 'red' | 'pink' | 'lime' | 'green' | 'teal' | 'cyan' | 'blue' | 'indigo' | 'purple' | 'white';
export type StickyNoteBoardVisibility = 'personal' | 'shared';
export type StickyNoteBoardBackground = 'cork' | 'gray';

export interface StickyNoteBoard {
  id: number;
  title: string;
  description?: string | null;
  visibility: StickyNoteBoardVisibility;
  ownerUserId?: number | null;
  ownerUserName: string;
  background: StickyNoteBoardBackground;
  sortOrder: number;
  notesCount: number;
  canEdit: boolean;
  canCreateNotes: boolean;
  canUpdateSettings: boolean;
  canDelete: boolean;
  canDeleteNotes: boolean;
  canManageMembers: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export type StickyNoteBoardMemberRole = 'owner' | 'editor' | 'viewer';

export interface StickyNoteBoardMember {
  id: number;
  boardId: number;
  userId: number;
  displayName: string;
  email: string;
  role: StickyNoteBoardMemberRole;
}

export interface StickyNoteBoardMemberCandidate {
  userId: number;
  displayName: string;
  email: string;
}

export interface StickyNoteItem {
  id: number;
  boardId: number;
  text: string;
  color: StickyNoteColor;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize?: number;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  opacity?: number;
  zIndex: number;
  version: number;
  isPinned: boolean;
  assignedUserId?: number | null;
  assignedUserName: string;
  reminderAt?: string | null;
  reminderSentAt?: string | null;
  authorUserId?: number | null;
  authorUserName: string;
  lastUpdatedByUserId?: number | null;
  lastUpdatedByUserName: string;
  createdAt: string;
  updatedAt?: string | null;
}

export const STICKY_NOTE_REALTIME_EVENT_TYPES = [
  'noteCreated',
  'noteUpdated',
  'noteDeleted',
  'noteRestored',
  'boardDeleted',
  'boardUpdated',
  'boardMembersChanged',
] as const;

export type StickyNoteRealtimeEventType = typeof STICKY_NOTE_REALTIME_EVENT_TYPES[number];

export interface StickyNoteRealtimeEvent {
  type: StickyNoteRealtimeEventType;
  boardId: number;
  note?: StickyNoteItem | null;
  noteId?: number | null;
  actorUserId: number;
  actorUserName: string;
  createdAt: string;
}

export class StickyNoteConflictError extends Error {
  constructor(public readonly serverNote: StickyNoteItem) {
    super('Sticky note version conflict');
    this.name = 'StickyNoteConflictError';
  }
}

export interface CreateStickyNoteBoardPayload {
  title: string;
  description?: string | null;
  visibility?: StickyNoteBoardVisibility;
  background?: StickyNoteBoardBackground;
}

export interface UpdateStickyNoteBoardPayload {
  title: string;
  description?: string | null;
  background?: StickyNoteBoardBackground;
}

export interface CreateStickyNotePayload {
  text?: string | null;
  color?: StickyNoteColor;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontSize?: number;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  opacity?: number;
  assignedUserId?: number | null;
  reminderAt?: string | null;
}

export interface UpdateStickyNotePayload {
  text: string;
  color: StickyNoteColor;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize?: number;
  isBold?: boolean;
  isItalic?: boolean;
  isUnderline?: boolean;
  opacity?: number;
  zIndex: number;
  isPinned: boolean;
  assignedUserId?: number | null;
  reminderAt?: string | null;
  version?: number;
}

export interface UpdateStickyNoteLayoutPayload {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  version?: number;
}

export type NotificationChannel = 'email' | 'telegram' | 'sms';
export type UserNotificationDeliveryChannel = 'inApp' | 'toast' | 'forcedModal' | 'webPush' | 'email' | 'telegram' | 'sms' | 'max';

export interface NotificationChannelDto {
  key: string;
  label: string;
  description: string;
  status: string;
  isEnabled: boolean;
  isSendable: boolean;
  supportsUserPreferences: boolean;
  supportsDeliveryLog: boolean;
  requiresProvider: boolean;
  isFuture: boolean;
}

export interface NotificationPurposeDto {
  key: string;
  label: string;
  description: string;
  channels?: NotificationChannel[];
}

export interface NotificationTemplateVariableDto {
  key: string;
  label: string;
}

export interface NotificationTemplateDto {
  key: string;
  label: string;
  description: string;
  isEnabled: boolean;
  subject: string;
  body: string;
  defaultSubject: string;
  defaultBody: string;
  variables: NotificationTemplateVariableDto[];
}

export interface EmailNotificationSettingsDto {
  enabled: boolean;
  ready: boolean;
  contractTerminationClientEmailsEnabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPasswordSet: boolean;
  fromEmail: string;
  fromName: string;
  enableSsl: boolean;
}

export interface TelegramNotificationSettingsDto {
  enabled: boolean;
  ready: boolean;
  botTokenSet: boolean;
  botUsername: string;
  linkedUsersCount: number;
}

export interface SmsNotificationSettingsDto {
  enabled: boolean;
  ready: boolean;
  providerConfigured: boolean;
  adapterConfigured: boolean;
  apiTokenSet: boolean;
  providerKey: string;
  providerAccount: string;
  senderName: string;
  providers: SmsProviderOptionDto[];
  dailyLimit?: number;
  recipientDailyLimit: number;
  burstLimitPerMinute: number;
  maxMessageLength: number;
  lowBalanceThreshold: number;
  emergencyStop: boolean;
  eventTypes: SmsEventTypeSettingDto[];
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  quietHoursTimeZone: string;
  notes: string;
  statusText: string;
  diagnostics: SmsNotificationDiagnosticsDto;
}

export interface SmsProviderOptionDto {
  key: string;
  label: string;
  requiresAccount: boolean;
}

export interface SmsEventTypeSettingDto {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
}

export interface SmsNotificationDiagnosticsDto {
  lastCheckedAt?: string | null;
  providerHealthy?: boolean | null;
  balance?: number | null;
  balanceCurrency: string;
  issueCode?: string | null;
  summary?: string | null;
  lastSuccessfulDeliveryAt?: string | null;
  lastFailedDeliveryAt?: string | null;
  lastDeliveryError?: string | null;
  pendingCount: number;
  queuedCount?: number;
  acceptedCount?: number;
  failedCount: number;
  deliveredCount: number;
  deliverySampleSize: number;
  deliveredRatePercent?: number | null;
}

export interface MaxEmployeeLinkStatus {
  linkId: string | null;
  status: 'unlinked' | 'pending' | 'expired' | 'verified' | 'opted-out' | 'blocked';
  channelReady: boolean;
  expiresAt: string | null;
  verifiedAt: string | null;
}

export interface MaxEmployeeLink {
  linkId: string;
  deepLinkUrl: string | null;
  expiresAt: string;
}

export interface MaxNotificationDiagnosticsDto {
  enabled: boolean;
  ready: boolean;
  apiConfirmed: boolean;
  botConfigured: boolean;
  botTokenSet: boolean;
  webhookSecretSet: boolean;
  scenariosConfirmed: boolean;
  emergencyStop: boolean;
  notificationsEnabled: boolean;
  documentsEnabled: boolean;
  correspondenceEnabled: boolean;
  confirmationsEnabled: boolean;
  closedTaskChangesEnabled?: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  quietHoursTimeZone: string;
  dailyLimitPerRecipient: number;
  technicalPayloadRetentionDays: number;
  scenarios: MaxScenarioDto[];
  allowedEventTypes: string[];
  lastSuccessfulDeliveryAt?: string | null;
  lastFailedDeliveryAt?: string | null;
  lastDeliveryError?: string | null;
  statusText: string;
}

export interface MaxScenarioDto {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  requiresVerifiedLink: boolean;
}

export interface WebPushPublicKeyDto {
  enabled: boolean;
  ready: boolean;
  publicKey: string;
}

export interface UserPushSubscriptionDto {
  id: number;
  endpoint: string;
  browser: string;
  platform: string;
  deviceName: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastSeenAt?: string | null;
  revokedAt?: string | null;
  lastErrorAt?: string | null;
  lastError?: string | null;
}

export interface WebPushDiagnosticsDto {
  enabled: boolean;
  ready: boolean;
  publicKeyConfigured: boolean;
  privateKeyConfigured: boolean;
  subjectConfigured: boolean;
  totalSubscriptionsCount: number;
  activeSubscriptionsCount: number;
  revokedSubscriptionsCount: number;
  failedSubscriptionsCount: number;
  usersWithActiveSubscriptionsCount: number;
  lastSuccessfulDeliveryAt?: string | null;
  lastFailedDeliveryAt?: string | null;
  lastDeliveryError?: string | null;
}

export interface UpsertPushSubscriptionRequest {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  browser?: string | null;
  platform?: string | null;
  deviceName?: string | null;
  userAgent?: string | null;
}

export interface EmailNotificationSenderDto {
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  smtpPasswordSet: boolean;
  fromEmail: string;
  fromName: string;
  enableSsl: boolean;
}

export interface TelegramNotificationSenderDto {
  botTokenSet: boolean;
  botUsername: string;
  updateMode: 'disabled' | 'webhook' | 'polling' | string;
  webhookSecretSet: boolean;
  webhookUrl: string;
  webhookSyncedAt?: string | null;
  lastPollingAt?: string | null;
  subscriptionsCount: number;
  proxyUrl: string;
  proxyUsername: string;
  proxyPasswordSet: boolean;
  botId?: number | null;
  botFirstName: string;
  profileName: string;
  profileDescription: string;
  profileShortDescription: string;
  profileCommands: TelegramBotCommandDto[];
  hasProfilePhoto: boolean;
  profileSyncedAt?: string | null;
  canJoinGroups: boolean;
  canReadAllGroupMessages: boolean;
  supportsInlineQueries: boolean;
}

export interface TelegramBotCommandDto {
  command: string;
  description: string;
}

export interface NotificationSenderDto {
  id: number;
  channel: NotificationChannel;
  name: string;
  isEnabled: boolean;
  ready: boolean;
  purposes: string[];
  sortOrder: number;
  email?: EmailNotificationSenderDto | null;
  telegram?: TelegramNotificationSenderDto | null;
  createdAt: string;
  updatedAt?: string | null;
}

export type ContractExpirationRecipientOptionKind = 'roles' | 'users' | 'departments';

export interface ContractExpirationRecipientOptionDto {
  id: number;
  name: string;
  isAvailable: boolean;
  departmentId?: number | null;
  departmentName?: string | null;
  roleId?: number | null;
  roleName?: string | null;
}

export interface UpdateContractExpirationRecipientSettingsRequest {
  departmentManagersEnabled: boolean;
  roleIds: number[];
  userIds: number[];
  departmentManagers: Array<{ departmentId: number; managerUserId: number }>;
}

export interface ContractExpirationRecipientSettingsDto extends UpdateContractExpirationRecipientSettingsRequest {
  selectedRoles: ContractExpirationRecipientOptionDto[];
  selectedUsers: ContractExpirationRecipientOptionDto[];
  selectedDepartments: ContractExpirationRecipientOptionDto[];
}

export interface ContractExpirationRecipientOptionsDto {
  items: ContractExpirationRecipientOptionDto[];
  page: number;
  pageSize: number;
  totalCount: number;
}

export interface NotificationSettingsDto {
  email: EmailNotificationSettingsDto;
  telegram: TelegramNotificationSettingsDto;
  sms: SmsNotificationSettingsDto;
  max: MaxNotificationDiagnosticsDto;
  senders: NotificationSenderDto[];
  purposes: NotificationPurposeDto[];
  templates: NotificationTemplateDto[];
}

export interface UpdateEmailNotificationSettingsRequest {
  enabled: boolean;
  contractTerminationClientEmailsEnabled: boolean;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpUsername?: string | null;
  smtpPassword?: string | null;
  keepExistingPassword?: boolean;
  fromEmail?: string | null;
  fromName?: string | null;
  enableSsl: boolean;
}

export interface UpdateSmsNotificationSettingsRequest {
  enabled: boolean;
  providerKey?: string | null;
  providerAccount?: string | null;
  senderName?: string | null;
  apiToken?: string | null;
  keepExistingApiToken?: boolean;
  dailyLimit?: number | null;
  recipientDailyLimit?: number | null;
  burstLimitPerMinute?: number | null;
  maxMessageLength?: number | null;
  lowBalanceThreshold?: number | null;
  emergencyStop?: boolean | null;
  disabledEventTypes?: string[] | null;
  quietHoursEnabled: boolean;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
  quietHoursTimeZone?: string | null;
  notes?: string | null;
}

export interface UpdateMaxNotificationSettingsRequest {
  enabled: boolean;
  botToken?: string | null;
  keepExistingBotToken?: boolean;
  webhookSecret?: string | null;
  keepExistingWebhookSecret?: boolean;
  notificationsEnabled: boolean;
  documentsEnabled: boolean;
  correspondenceEnabled: boolean;
  confirmationsEnabled: boolean;
  closedTaskChangesEnabled?: boolean;
  emergencyStop: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
  quietHoursTimeZone?: string | null;
  dailyLimitPerRecipient?: number | null;
  technicalPayloadRetentionDays?: number | null;
}

export interface MaxOutboxMessageDto {
  publicId: string;
  eventKey: string;
  scenario: string;
  recipientUserId?: number | null;
  bodyPreview: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  sentAt?: string | null;
}

export interface UpdateNotificationTemplateRequest {
  isEnabled: boolean;
  subject?: string | null;
  body?: string | null;
}

export interface UserNotificationDto {
  id: number;
  type: string;
  typeLabel: string;
  eventKey: string;
  title: string;
  bodyPreview: string;
  tone: 'rose' | 'amber' | 'blue' | 'emerald' | string;
  toastEnabled: boolean;
  forcedModalEnabled?: boolean;
  objectType: string;
  objectId?: number | null;
  taskId?: number | null;
  metadataJson?: string | null;
  requiresAction?: boolean;
  isRead: boolean;
  readAt?: string | null;
  isArchived: boolean;
  archivedAt?: string | null;
  snoozedUntil?: string | null;
  createdAt: string;
}

export interface UserNotificationTypeDto {
  key: string;
  label: string;
  description: string;
  tone: string;
  priority: string;
  domain: string;
  domainLabel: string;
  channels: UserNotificationDeliveryChannel[];
  deduplicate: boolean;
  digestible: boolean;
  showToastByDefault: boolean;
  toastPriority: string;
  pushEligible: boolean;
  pushPriority: string;
  groupingWindowSeconds: number;
  requiresAction: boolean;
}

export interface MenuUnreadSummaryDto {
  notifications: number;
  newTasks: number;
  unreadMessages: number;
  newInvoices?: number;
}

export type MenuUnreadSection = 'tasks' | 'invoices' | 'messages';

export interface MenuUnreadRegisterDto {
  items: { id: number; title: string; unreadCount: number }[];
  cutoff: number;
  nextBefore: number | null;
  invoiceMode: 'unreadCreation' | 'unopened' | null;
  invoiceCreatedThrough?: string | null;
}

export interface UserNotificationBulkActionResultDto {
  updatedCount: number;
}

export interface UserNotificationPreferenceDto {
  disabledTypes: string[];
  disabledChannels: Record<string, string[]>;
  useDefault?: boolean;
}

export interface NotificationRolePreferenceDto {
  roleId: number;
  roleName: string;
  isSystemRole: boolean;
  hasCustomPreferences: boolean;
  defaultProfileKey: string;
  defaultProfileLabel: string;
  defaultProfileDescription: string;
  preferences: UserNotificationPreferenceDto;
}

export interface NotificationRolePreferencesDto {
  roles: NotificationRolePreferenceDto[];
}

export interface UserNotificationsQuery {
  status?: 'active' | 'unread' | 'read' | 'archived' | 'all' | string;
  type?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  employeeId?: number;
  clientId?: number;
  taskRole?: 'assignee' | 'author' | 'observer' | 'approver' | string;
  domain?: 'task' | 'calendar' | 'note' | 'finance' | 'case' | 'system' | string;
  requiresAction?: boolean;
  page?: number;
  pageSize?: number;
}

export interface UpsertNotificationSenderRequest {
  channel: NotificationChannel;
  name: string;
  isEnabled: boolean;
  purposes: string[];
  sortOrder: number;
  email?: {
    smtpHost?: string | null;
    smtpPort?: number | null;
    smtpUsername?: string | null;
    smtpPassword?: string | null;
    keepExistingPassword?: boolean;
    fromEmail?: string | null;
    fromName?: string | null;
    enableSsl?: boolean;
  } | null;
  telegram?: {
    botToken?: string | null;
    keepExistingToken?: boolean;
    botUsername?: string | null;
    updateMode?: string | null;
    webhookSecret?: string | null;
    keepExistingWebhookSecret?: boolean;
    proxyUrl?: string | null;
    proxyUsername?: string | null;
    proxyPassword?: string | null;
    keepExistingProxyPassword?: boolean;
    profileName?: string | null;
    profileDescription?: string | null;
    profileShortDescription?: string | null;
    profileCommands?: TelegramBotCommandDto[] | null;
  } | null;
}

export interface SendNotificationTestResponseDto {
  success: boolean;
  channel: string;
  recipient: string;
  status: string;
  error?: string | null;
}

export interface NotificationDeliveryDto {
  id: number;
  eventKey: string;
  channel: string;
  senderId?: number | null;
  senderName: string;
  recipientUserId?: number | null;
  recipientAddress: string;
  subject: string;
  status: string;
  error?: string | null;
  providerKey?: string | null;
  providerStatus?: string | null;
  providerStatusCheckedAt?: string | null;
  createdAt: string;
  sentAt?: string | null;
}

export interface TelegramWebhookSyncResultDto {
  success: boolean;
  message: string;
  webhookUrl: string;
  botUsername: string;
}

export interface TelegramBotProfileSyncResultDto {
  success: boolean;
  message: string;
  profile?: {
    botId?: number | null;
    botUsername: string;
    botFirstName: string;
    name: string;
    description: string;
    shortDescription: string;
    commands: TelegramBotCommandDto[];
    hasProfilePhoto: boolean;
    syncedAt?: string | null;
    canJoinGroups: boolean;
    canReadAllGroupMessages: boolean;
    supportsInlineQueries: boolean;
  } | null;
}

export interface DatabaseStatusDto {
  provider: string;
  displayName: string;
  supportsSqliteMaintenance: boolean;
  supportsSqliteFileImport: boolean;
}

export interface StorageCapacityHealthDto {
  status: 'healthy' | 'degraded';
  pendingCapacityReservations: number;
  oldestCapacityReservationAt?: string | null;
  pendingStageCapacityReservations: number;
  oldestStageCapacityReservationAt?: string | null;
}

export interface StorageStageRecoveryItemDto {
  key: string;
  status: 'eligible' | 'settled' | 'incompleteFile' | 'unavailableFile'
    | 'invalidAuthority' | 'changedVolume' | 'unsafeFile'
    | 'writerNotProvenStopped' | 'eligibleMissingStage' | 'releasedMissingStage'
    | 'eligibleReleasedMarker' | 'releasedMarkerRemoved' | 'markerRetained'
    | 'markerAlreadyAbsent' | 'markerNotProvenStopped' | 'changedAuthority';
  relativePath?: string | null;
  expectedBytes: number;
  observedBytes?: number | null;
  updatedAt: string;
}

export interface StorageStageRecoveryReportDto {
  inspected: number;
  eligible: number;
  settled: number;
  retained: number;
  hasMore: boolean;
  nextAfterKey?: string | null;
  items: StorageStageRecoveryItemDto[];
}

export interface StorageStageWriterMarkerRecoveryReportDto {
  inspected: number;
  eligible: number;
  removed: number;
  hasMore: boolean;
  nextAfterKey?: string | null;
  items: StorageStageRecoveryItemDto[];
}

export interface DatabaseBackupFileDto {
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  createdAt: string;
  trigger: string;
}

export interface DatabaseBackupVerificationResultDto {
  status: string;
  verified: boolean;
  backupRelativePath: string;
  backupId?: string | null;
  actualSizeBytes: number;
  expectedSizeBytes?: number | null;
  actualSha256?: string | null;
  expectedSha256?: string | null;
  error?: string | null;
}

export interface DatabaseRestoreDrillReportDto {
  drillId: string;
  status: string;
  backupId: string;
  backupRelativePath: string;
  databaseProvider: string;
  backupFormat: string;
  target: string;
  tableCount: number;
  foreignKeyViolationCount: number;
  integrityStatus: string;
  startedAtUtc: string;
  completedAtUtc: string;
  durationMilliseconds: number;
  reportPath: string;
  error?: string | null;
  recoveryKeyStatus: 'notDeclared' | 'externalNotVerified';
}

export interface DatabaseBackupFormatOptionDto {
  key: string;
  label: string;
  description: string;
  fileExtension: string;
  isDefault: boolean;
}

export interface DatabaseBackupS3UploadSettingsDto {
  enabled: boolean;
  connectionIds: string[];
  prefixTemplate: string;
}

export interface DatabaseBackupS3UploadResultDto {
  id: string;
  backupRelativePath: string;
  backupFileName: string;
  connectionId: string;
  status: string;
  targetPath: string;
  targetKey?: string | null;
  sizeBytes: number;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseBackupYandexDiskUploadSettingsDto {
  enabled: boolean;
  prefixTemplate: string;
}

export interface DatabaseBackupYandexDiskUploadResultDto {
  id: string;
  backupRelativePath: string;
  backupFileName: string;
  status: string;
  targetPath: string;
  sizeBytes: number;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseBackupAttemptDto {
  id: string;
  trigger: string;
  scheduleSlot: string | null;
  status: string;
  stage: string;
  backupSetId: string | null;
  error: string | null;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DatabaseBackupAttemptPageDto {
  items: DatabaseBackupAttemptDto[];
  nextCursor: string | null;
}

export interface DatabaseBackupCatalogCopyDto {
  providerKey: string;
  connectionId: string;
  locator: string;
  status: string;
  attemptCount: number;
  lastError?: string | null;
  lastVerifiedAt?: string | null;
  updatedAt: string;
}

export interface DatabaseBackupCatalogItemDto {
  id: string;
  backupRelativePath: string;
  databaseProvider: string;
  backupFormat: string;
  status: string;
  createdAt: string;
  copies: DatabaseBackupCatalogCopyDto[];
}

export interface DatabaseBackupCatalogPageDto {
  items: DatabaseBackupCatalogItemDto[];
  nextCursor?: string | null;
}

export interface DatabaseBackupCatalogImportResult {
  dryRun: boolean;
  items: Array<{ relativePath: string; status: 'ready' | 'imported' | 'alreadyRegistered' | 'failed'; error?: string | null }>;
}

export interface DatabaseBackupDiscoveryPage {
  items: Array<{ relativePath: string; hasManifest: boolean; alreadyRegistered: boolean }>;
  issues: Array<{ relativePath: string; error: string }>;
  nextCursor?: string | null;
}

export interface DatabaseBackupOverviewDto {
  provider: string;
  providerDisplayName: string;
  backupFormat: string;
  fileExtension: string;
  selectedFormat: string;
  availableFormats: DatabaseBackupFormatOptionDto[];
  automaticEnabled: boolean;
  scheduleLocal: string;
  retentionDays: number;
  rootDirectory: string;
  timeZone: string;
  toolCommand?: string | null;
  s3Upload?: DatabaseBackupS3UploadSettingsDto;
  s3UploadResults?: DatabaseBackupS3UploadResultDto[];
  yandexDiskUpload?: DatabaseBackupYandexDiskUploadSettingsDto;
  yandexDiskUploadResults?: DatabaseBackupYandexDiskUploadResultDto[];
  items: DatabaseBackupFileDto[];
}

export interface SystemJobDiagnosticsItemDto {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  status: string;
  statusText: string;
  intervalText: string;
  pendingCount?: number | null;
  lastProcessedCount?: number | null;
  lastActivityAt?: string | null;
  lastActivityDescription?: string | null;
  nextRunHint?: string | null;
  lastRunStatus?: string | null;
  lastRunStatusText?: string | null;
  lastRunStartedAt?: string | null;
  lastRunFinishedAt?: string | null;
  lastSuccessAt?: string | null;
  lastRunDurationMs?: number | null;
  lastRunError?: string | null;
  manualRunEnabled?: boolean;
  manualRunHint?: string | null;
  courtSyncMetrics?: CourtSyncMetricsDto | null;
}

export interface CourtSyncMetricsDto {
  startedAt: string;
  requestCount: number;
  failedRequestCount: number;
  averageLatencyMs: number;
  maxLatencyMs: number;
  duplicateSkipCount: number;
  documentCount: number;
  documentBytes: number;
  retained?: CourtSyncRetainedMetricsDto | null;
}

export interface CourtSyncRetainedMetricsDto {
  retentionDays: number;
  periodStartedOn?: string | null;
  periodEndedOn?: string | null;
  requestCount: number;
  failedRequestCount: number;
  averageLatencyMs: number;
  maxLatencyMs: number;
  duplicateSkipCount: number;
  documentCount: number;
  documentBytes: number;
}

export interface SystemJobDiagnosticsDto {
  generatedAt: string;
  items: SystemJobDiagnosticsItemDto[];
}

export interface SystemJobManualRunResultDto {
  jobKey: string;
  startedAt: string;
  finishedAt: string;
  processedCount?: number | null;
  skippedCount?: number | null;
  summary: string;
  diagnostics: SystemJobDiagnosticsDto;
}

export interface DatabaseBackupCreateResultDto {
  backup: DatabaseBackupFileDto;
  downloadPath: string;
  s3UploadResults?: DatabaseBackupS3UploadResultDto[];
  yandexDiskUploadResults?: DatabaseBackupYandexDiskUploadResultDto[];
}

export interface DatabaseBackupDeleteResultDto {
  deletedCount: number;
  deletedAll: boolean;
  overview: DatabaseBackupOverviewDto;
}

export interface DatabaseImportTableResultDto {
  table: string;
  displayName: string;
  sourceRows: number;
  inserted: number;
  updated: number;
  skipped: number;
  conflicts: number;
  errors: number;
  completed: boolean;
  message?: string | null;
}

export interface DatabaseImportResultDto {
  sourceProvider: string;
  targetProvider: string;
  targetProviderDisplayName: string;
  startedAt: string;
  finishedAt: string;
  success: boolean;
  sourceTablesProcessed: number;
  tablesWithErrors: number;
  tables: DatabaseImportTableResultDto[];
}

export interface SpreadsheetImportPreviewCellDto {
  key: string;
  label: string;
  value?: string | null;
}

export interface SpreadsheetImportPreviewChangeDto {
  fieldKey: string;
  fieldLabel: string;
  kind: string;
  currentValue?: string | null;
  incomingValue?: string | null;
}

export interface SpreadsheetImportPreviewRowDto {
  previewId: string;
  sourceFileName: string;
  sourceFileHash: string;
  sourceRowNumber: number;
  action: string;
  isSelectable: boolean;
  isDerived: boolean;
  title: string;
  subtitle?: string | null;
  message?: string | null;
  dependencyPreviewIds: string[];
  dependencyTitles: string[];
  issues: string[];
  counterpartyImportMode?: string | null;
  counterpartyImportModeHint?: string | null;
  availableCounterpartyImportModes: string[];
  changes: SpreadsheetImportPreviewChangeDto[];
  cells: SpreadsheetImportPreviewCellDto[];
}

export interface SpreadsheetImportPreviewSectionDto {
  key: string;
  label: string;
  totalRows: number;
  createRows: number;
  updateRows: number;
  skipRows: number;
  errorRows: number;
  selectableRows: number;
  rows: SpreadsheetImportPreviewRowDto[];
}

export interface SpreadsheetImportPreviewFileDto {
  fileName: string;
  fileHash: string;
  detectedKind: string;
  detectedLabel: string;
  sheetName?: string | null;
  rowCount: number;
  message?: string | null;
}

export interface SpreadsheetImportPreviewDto {
  startedAt: string;
  totalSelectableRows: number;
  files: SpreadsheetImportPreviewFileDto[];
  sections: SpreadsheetImportPreviewSectionDto[];
  messages: string[];
}

export interface SpreadsheetImportBatchFileDto {
  fileName: string;
  fileHash: string;
  detectedKind: string;
  sheetName?: string | null;
  rowCount: number;
  createdAt: string;
}

export interface SpreadsheetImportBatchOperationDto {
  id: number;
  sectionKey: string;
  sourceFileName: string;
  sourceFileHash: string;
  sourceRowId: string;
  sourceRowNumber: number;
  sourceKey: string;
  sourceTitle: string;
  action: string;
  entityType: string;
  entityId?: number | null;
  message?: string | null;
  metadataJson?: string | null;
  rollbackAction?: string | null;
  rollbackMessage?: string | null;
  createdAt: string;
  rolledBackAt?: string | null;
}

export interface SpreadsheetImportBatchSummaryDto {
  id: number;
  title: string;
  status: string;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  skippedRows: number;
  errorRows: number;
  rollbackRows: number;
  createdAt: string;
  appliedAt?: string | null;
  rolledBackAt?: string | null;
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  files: SpreadsheetImportBatchFileDto[];
}

export interface SpreadsheetImportBatchDetailDto extends SpreadsheetImportBatchSummaryDto {
  operations: SpreadsheetImportBatchOperationDto[];
  operationsTotal?: number;
  operationsPage?: number;
  operationsPageSize?: number;
}

export interface ObjectAuditEventDto {
  id: number;
  sessionId?: string | null;
  objectType: string;
  objectId: number;
  action: string;
  description?: string | null;
  actorUserId?: number | null;
  actorUserName?: string | null;
  metadataJson?: string | null;
  createdAt: string;
}

export interface ObjectAuditFeedQuery {
  search?: string;
  searchAliases?: string[];
  objectType?: string;
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
  fromUtc?: string;
  toUtcExclusive?: string;
  page?: number;
  pageSize?: number;
}

export interface DeletedObjectAuditItemDto {
  objectType: string;
  objectId: number;
  displayName: string;
  subtitle?: string | null;
  createdAt?: string | null;
  createdByUserName?: string | null;
  updatedAt?: string | null;
  updatedByUserName?: string | null;
  deletedAt?: string | null;
  deletedByUserName?: string | null;
}

export interface SqliteStorageStatsDto {
  databaseFileSizeBytes: number;
  walFileSizeBytes: number;
  shmFileSizeBytes: number;
  totalSizeBytes: number;
  estimatedReclaimableBytes: number;
}

export interface UserActivityMaintenanceDto {
  isEnabled: boolean;
  retentionDays?: number | null;
  updatedAt?: string | null;
  logEntries: number;
  oldestLogAt?: string | null;
  newestLogAt?: string | null;
  storage: SqliteStorageStatsDto;
}

export interface UserActivityCleanupResultDto {
  deletedLogs: number;
  maintenance: UserActivityMaintenanceDto;
}

export interface UserActivityCompactionResultDto {
  before: SqliteStorageStatsDto;
  after: SqliteStorageStatsDto;
  maintenance: UserActivityMaintenanceDto;
}

export interface InvoiceNumberingSettingsDto {
  startNumber: number;
  allocationStrategy: 'max-plus-one' | 'first-free';
}

export type InvoiceMenuCounterMode = 'unreadCreation' | 'unopened';
export interface InvoiceMenuCounterSettingsDto {
  mode: InvoiceMenuCounterMode;
  trackingStartedAt: string | null;
}

export interface PaymentContractRequest {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  fromNumber: string | null;
  toNumber: string;
  reason: string;
  requestedAt: string;
  decidedAt: string | null;
  decisionComment: string | null;
  canReview: boolean;
  canWithdraw: boolean;
  waitingForReviewer: boolean;
  outdated: boolean;
}

export interface InvoiceServiceChangeDto {
  invoicePaymentId: number;
  lineId: number;
  sourceVersion: string;
  name: string;
  serviceId: number | null;
  quantity: number;
  unit: string;
  price: number;
  vatRate: string | null;
  eligible: boolean;
  allocations: { actId: number; number: string; quantity: number }[];
  request: {
    id: string;
    status: 'pending' | 'rejected' | 'approved' | 'withdrawn';
    sourceName: string;
    targetName: string;
    targetServiceId: number | null;
    reason: string;
    decisionComment: string | null;
    canReview: boolean;
    canWithdraw: boolean;
    waitingForReviewer: boolean;
    outdated: boolean;
  } | null;
}

export interface PaymentContractReviewDto {
  sourceVersion: string;
  fromNumber: string | null;
  paidAmount: number;
  options: { id: number; number: string; date: string; version: string }[];
  moreOptions: boolean;
  latest: PaymentContractRequest | null;
}

export interface ProposePaymentContract {
  requestId: string;
  targetContractId: number;
  sourceVersion: string;
  targetVersion: string;
  reason: string;
}

export interface PaymentContractPrint {
  invoicePaymentId: number;
  invoiceNumber: string | null;
  paymentId: number;
  paymentNumber: string | null;
  paidAmount: number;
  fromNumber: string | null;
  toNumber: string;
  decidedAt: string;
}

export interface PaymentServiceRequest {
  id: string;
  revision: number;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  fromName: string;
  targetServiceId: number;
  targetName: string;
  reason: string;
  requestedAt: string;
  decidedAt: string | null;
  decisionComment: string | null;
  canReview: boolean;
  canWithdraw: boolean;
  waitingForReviewer: boolean;
  outdated: boolean;
}

export interface PaymentServiceReviewDto {
  paymentId: number;
  version: string;
  originalId: number | null;
  originalName: string;
  applied: NonNullable<Payment['serviceCorrection']> | null;
  history: PaymentServiceRequest[];
  options: { id: number; name: string; unit: string }[];
  moreOptions: boolean;
  moreHistory: boolean;
}

export interface PaymentServicePrint {
  paymentId: number;
  paymentNumber: string | null;
  paymentDate: string;
  paidAmount: number;
  account: string | null;
  applied: NonNullable<Payment['serviceCorrection']>;
}

export interface InvoiceDocumentLink {
  canReviewService?: boolean;
  canPrintService?: boolean;
  serviceCorrection?: Payment['serviceCorrection'];
  canRequestPaymentReview?: boolean;
  canPrintPaymentCorrection?: boolean;
  approvedContractChange?: { fromNumber: string | null; toNumber: string; decidedAt: string; outdated?: boolean } | null;
  id: number;
  kind: 'invoice' | 'act' | 'payment' | 'accrual';
  number: string | null;
  handling: 'draft' | 'correction' | 'review';
  contractIds: number[];
}

export interface InvoiceDocumentLinksDto {
  invoice: InvoiceDocumentLink;
  acts: InvoiceDocumentLink[];
  payments: InvoiceDocumentLink[];
  contracts: Record<number, string>;
  truncated: boolean;
}

export interface InvoiceRulesSettingsDto {
  correctionReviewerUserId?: number;
  correctionManagerUserId?: number;
  installmentCaseMode?: 'FromInvoice' | 'WhenInvoiceEmpty' | 'PerInstallment';
  fillEmptyProcessingInstallmentService?: boolean;
  closePaymentAfterSave?: boolean;
  maxClientCasesPerInvoice: number;
  maxActsPerInvoice: number;
}

export interface InvoiceDocumentTemplateDto {
  key: string;
  name: string;
  description?: string | null;
  html: string;
}

export interface InvoiceDocumentTemplateTokenDto {
  key: string;
  category: string;
  description: string;
  isRepeating: boolean;
}

export interface InvoiceDocumentTemplateSettingsDto {
  activeTemplateKey: string;
  printWithSignatureAndSealByDefault: boolean;
  useSellerVatWhenUnspecified?: boolean;
  printNotForAccountingMark?: boolean;
  includeWorkOrderReference?: boolean;
  templates: InvoiceDocumentTemplateDto[];
  tokens: InvoiceDocumentTemplateTokenDto[];
  defaultTemplateHtml: string;
}

export interface DocumentTemplateVersionDto {
  id: number;
  revision: number;
  documentType: 'invoice' | 'contract' | 'act' | string;
  activeTemplateKey: string;
  templateNames: string[];
  createdByUserId?: number | null;
  createdByUserName?: string | null;
  createdAt: string;
  restoredFromVersionId?: number | null;
}

export type ContractTaskBillingMode = 'retainContractTasks' | 'allowFutureClassification';

interface CaseTaskBillingSettings {
  courtHearingBillingClassification?: 'billable' | 'internal';
  courtAttendanceBillingClassification?: 'billable' | 'internal';
  caseFinalReportBillingClassification?: 'billable' | 'internal';
  cancelledTaskBillingClassification?: 'billable' | 'internal';
}

// An omitted setting leaves the stored rule untouched on older or newer servers.
function knownCaseTaskBillingSettings<T extends CaseTaskBillingSettings>(settings: T): T {
  const result = { ...settings };
  for (const key of ['courtHearingBillingClassification', 'courtAttendanceBillingClassification', 'caseFinalReportBillingClassification', 'cancelledTaskBillingClassification'] as const) {
    if (result[key] !== 'billable' && result[key] !== 'internal') delete result[key];
  }
  return result;
}

export interface TaskOverdueEscalationSettings {
  enabled: boolean;
  recipientMode: 'employee' | 'department';
  recipientUserId?: number | null;
  departmentId?: number | null;
}

export interface TaskObserverCandidate {
  id: number;
  name: string;
  departmentId?: number | null;
  isLeader: boolean;
}

export interface TaskObserverPreview {
  candidates: TaskObserverCandidate[];
  departments: Array<{ id: number; name: string }>;
  skipped: number;
}

export interface TaskObserverQuery {
  taskId?: number;
  departmentId?: number;
  search?: string;
  leadersOnly?: boolean;
  draft: Partial<TaskJournalUpsertPayload>;
}

export interface TaskCompletionRoute {
  required: boolean;
  reviewerName: string | null;
  source: 'author' | 'manager' | 'backup' | 'manual' | null;
  active?: boolean;
  reviewerUserId?: number | null;
  blockedParticipantId?: number | null;
  canReturnForCorrection?: boolean;
  canCompleteWithoutApproval: boolean;
  message: string | null;
}

export interface TaskJournalSettingsDto extends CaseTaskBillingSettings {
  restrictExecutorEditing: boolean;
  allowExecutorDeadlineChangeRequests: boolean;
  restrictExecutorDeadlineChanges?: boolean;
  deadlineChangeRestrictionMode?: 'all' | 'selected' | null;
  deadlineChangeRestrictedUserIds?: number[] | null;
  executorDeadlineRestrictionApplies?: boolean;
  deadlineChangeReviewerUserId?: number | null;
  deadlineChangeAdminExceptionRoleIds?: number[] | null;
  deadlineChangeAdminOtherAuthorRoleIds?: number[] | null;
  canDirectlyMoveSelfAssignedDeadline?: boolean;
  canDirectlyMoveOtherAuthorDeadline?: boolean;
  executorCompletionAllowedUserIds: number[];
  requireCompletionApproval?: boolean;
  completionApprovalMode?: 'all' | 'selected' | 'off';
  completionApprovalRequiredForCurrentUser?: boolean;
  canCompleteWithoutApproval?: boolean;
  completionApprovalRequiredUserIds?: number[];
  completionApprovalReviewerUserId?: number | null;
  completionApprovalBackupUserId?: number | null;
  completionApprovalOrder?: 'authorFirst' | 'managerFirst' | 'managerOnly';
  completionApprovalStageOrder?: 'keepOrder' | 'requiredFirst';
  completionApprovalOnRevision?: 'resume' | 'restart';
  requireCompletionResult: boolean;
  dailyOverdueReminderEnabled: boolean;
  overdueEscalation?: TaskOverdueEscalationSettings | null;
  observerManagerRoleIds?: number[] | null;
  birthdayTaskAutomationEnabled: boolean;
  employeeBirthdayTaskAutomationEnabled: boolean;
  birthdayTaskLeadDays: number;
  birthdayClientUseSelectedAssignee: boolean;
  birthdayTaskAssigneeUserId?: number | null;
  birthdayTaskAssigneeUserName?: string;
  caseFinalReportAssigneeUserId?: number | null;
  caseFinalReportAssigneeUserName?: string;
  courtEventLeaderUserId?: number | null;
  courtEventLeaderUserName?: string;
  allowAdminCompleteAnyTask: boolean;
  financialDocumentsResponsibleUserId?: number | null;
  financialDocumentsResponsibleUserName?: string;
  approvalDueDays: number;
  taskCardWindowMode: 'legacy' | 'modern';
  approvalQuickActionMode: 'completionButton' | 'separateButton';
  contractTaskBillingMode?: ContractTaskBillingMode;
  allowActualInvoicesWithoutCase?: boolean;
  requireContractOnTaskCreation?: boolean;
  caseInactivityAutomationEnabled: boolean;
  caseInactivityDays: number;
  caseInactivityLimit: number;
  caseInactivityDefaultAssigneeUserId?: number | null;
  caseInactivityEscalationDays: number;
  caseInactivityEscalationUserId?: number | null;
  caseInactivityFirstRepeatAfterDays: number;
  caseInactivityCriticalRepeatAfterDays: number;
  caseInactivityRunLocalTime?: string;
  caseInactivityScheduleTimeZone?: string;
  stickerStyles: TaskStickerStyles;
}

export function normalizeTaskJournalSettings(settings: TaskJournalSettingsDto): TaskJournalSettingsDto {
  return {
    ...knownCaseTaskBillingSettings(settings),
    contractTaskBillingMode: settings.contractTaskBillingMode === 'allowFutureClassification'
      ? 'allowFutureClassification'
      : 'retainContractTasks',
  };
}

/** Параметры серверного списка журнала задач. Все фильтры применяются до пагинации. */
export interface TaskJournalListParams {
  search?: string;
  status?: string;
  type?: string;
  priority?: string;
  underControl?: boolean;
  assigneeUserId?: number;
  assigneeUserIds?: number[];
  authorUserId?: number;
  participantRole?: 'observer' | 'approver';
  approvalScope?: boolean;
  metric?: 'active' | 'overdue' | 'today' | 'highPriority';
  billingStatus?: 'unbilled' | 'fixed' | 'invoiced' | 'internal' | 'legacy';
  untriaged?: boolean;
  clientCaseId?: number;
  clientId?: number;
  legalEntityId?: number;
  from?: string;
  to?: string;
  todayFrom?: string;
  todayTo?: string;
  calendarView?: boolean;
  includeOngoing?: boolean;
  includeDeadlineChangeRequests?: boolean;
  page?: number;
  pageSize?: number;
  sortBy?: TaskJournalSortKey;
  sortDir?: SortDir;
}

type TaskJournalExportParams = Pick<TaskJournalListParams,
  'search' | 'status' | 'type' | 'priority' | 'underControl' | 'assigneeUserId' | 'assigneeUserIds' | 'authorUserId'
  | 'participantRole' | 'approvalScope' | 'metric' | 'billingStatus' | 'untriaged'
  | 'from' | 'to' | 'todayFrom' | 'todayTo' | 'clientCaseId' | 'clientId' | 'legalEntityId' | 'calendarView'
>;

/** Компактные счётчики журнала, рассчитанные сервером без выгрузки карточек. */
export interface TaskJournalListSummary {
  total?: number;
  completed?: number;
  cancelled?: number;
  active: number;
  overdue: number;
  today: number;
  highPriority: number;
  unbilled: number;
  invoicesToPrepare?: number;
  fixed?: number;
  invoiced?: number;
  nonBillable?: number;
  unclassified?: number;
}

export interface TaskJournalAutomationDiagnosticsDto {
  enabled: boolean;
  inactivityDays: number;
  escalationDays: number;
  limit: number;
  defaultAssigneeUserId?: number | null;
  defaultAssigneeName: string;
  defaultAssigneeAvailable?: boolean;
  escalationUserId?: number | null;
  escalationUserName: string;
  visibleCandidateCount: number;
  nextRunCandidateCount?: number;
  deferredByLimitCount?: number;
  visibleUnassignedCount?: number;
  visibleEscalationCandidateCount: number;
  createdTaskCountLast7Days: number;
  scheduleDueNow?: boolean;
  nextScheduledRunAt?: string | null;
  lastCreatedAt?: string | null;
  lastCreatedDescription?: string | null;
}

export interface TaskJournalAutomationPreviewDto {
  inactivityDays: number;
  escalationDays: number;
  dailyLimit: number;
  trackedCaseCount: number;
  candidateCount: number;
  nextRunCandidateCount?: number;
  deferredByLimitCount?: number;
  escalationCandidateCount: number;
  excludedByStatusCount: number;
  pausedByVacationCount: number;
  disabledCount: number;
  activeTaskCount: number;
  unassignedCount: number;
  recentlyActiveCount: number;
}

export type TaskJournalAutomationPreviewCategory =
  | 'candidate'
  | 'criticalCandidate'
  | 'activeTask'
  | 'unassigned'
  | 'recentActivity'
  | 'excludedStatus'
  | 'disabled'
  | 'vacation';

export interface TaskJournalAutomationPreviewCaseDto {
  clientCaseId: number;
  clientCaseTitle: string;
  clientId?: number | null;
  clientName: string;
  legalEntityId?: number | null;
  legalEntityName: string;
  responsibleName: string;
  explanation: string;
  lastActivityAt?: string | null;
  lastActivitySource?: string | null;
  firstControlDueAt?: string | null;
  criticalControlDueAt?: string | null;
}

export interface TaskJournalAutomationPreviewDetailsDto {
  category: TaskJournalAutomationPreviewCategory;
  inactivityDays: number;
  escalationDays: number;
  totalCount: number;
  offset: number;
  limit: number;
  items: TaskJournalAutomationPreviewCaseDto[];
}

export interface UpdateTaskJournalSettingsRequest extends CaseTaskBillingSettings {
  restrictExecutorEditing: boolean;
  allowExecutorDeadlineChangeRequests: boolean;
  restrictExecutorDeadlineChanges?: boolean;
  deadlineChangeRestrictionMode?: 'all' | 'selected' | null;
  deadlineChangeRestrictedUserIds?: number[] | null;
  deadlineChangeReviewerUserId?: number | null;
  deadlineChangeAdminExceptionRoleIds?: number[] | null;
  deadlineChangeAdminOtherAuthorRoleIds?: number[] | null;
  executorCompletionAllowedUserIds: number[];
  requireCompletionApproval?: boolean;
  completionApprovalMode?: 'all' | 'selected' | 'off';
  completionApprovalRequiredUserIds?: number[];
  completionApprovalReviewerUserId?: number | null;
  completionApprovalBackupUserId?: number | null;
  completionApprovalOrder?: 'authorFirst' | 'managerFirst' | 'managerOnly';
  completionApprovalStageOrder?: 'keepOrder' | 'requiredFirst';
  completionApprovalOnRevision?: 'resume' | 'restart';
  requireCompletionResult: boolean;
  dailyOverdueReminderEnabled: boolean;
  overdueEscalation?: TaskOverdueEscalationSettings | null;
  observerManagerRoleIds?: number[] | null;
  birthdayTaskAutomationEnabled: boolean;
  employeeBirthdayTaskAutomationEnabled: boolean;
  birthdayTaskLeadDays: number;
  birthdayClientUseSelectedAssignee: boolean;
  birthdayTaskAssigneeUserId?: number | null;
  caseFinalReportAssigneeUserId?: number | null;
  courtEventLeaderUserId?: number | null;
  allowAdminCompleteAnyTask: boolean;
  financialDocumentsResponsibleUserId?: number | null;
  approvalDueDays: number;
  taskCardWindowMode: 'legacy' | 'modern';
  approvalQuickActionMode: 'completionButton' | 'separateButton';
  contractTaskBillingMode?: ContractTaskBillingMode;
  allowActualInvoicesWithoutCase?: boolean;
  requireContractOnTaskCreation?: boolean;
  caseInactivityAutomationEnabled: boolean;
  caseInactivityDays: number;
  caseInactivityLimit: number;
  caseInactivityDefaultAssigneeUserId?: number | null;
  caseInactivityEscalationDays: number;
  caseInactivityEscalationUserId?: number | null;
  caseInactivityRunLocalTime?: string;
  caseInactivityScheduleTimeZone?: string;
  stickerStyles: TaskStickerStyles;
}

export type DocumentSellerSnapshotTiming = 'first-file' | 'on-create';

export interface MainCompanySettingsDto {
  settingsVersion?: string | null;
  defaultCompanyId?: number | null;
  companies: LegalEntitySummary[];
  sellerSnapshotTiming?: DocumentSellerSnapshotTiming;
}

export type ReconciliationCompanyParty = Pick<LegalEntitySummary,
  'id' | 'shortName' | 'fullName' | 'inn' | 'kpp' | 'ogrn' | 'address' | 'director'
  | 'organizationForm' | 'treasuryBankName' | 'treasuryBankBik' | 'treasuryAccountNumber'
  | 'directorSignatureDataUrl' | 'sealDataUrl'>;

export interface UpdateMainCompanySettingsRequest {
  expectedVersion: string;
  companyIds: number[];
  defaultCompanyId?: number | null;
  sellerSnapshotTiming?: DocumentSellerSnapshotTiming;
}

export interface BankDto {
  id: number;
  name: string;
  bik?: string | null;
  correspondentAccount?: string | null;
  city?: string | null;
  isForeign: boolean;
  createdAt: string;
  updatedAt?: string | null;
}

export interface BankUpsertRequest {
  name: string;
  bik?: string | null;
  correspondentAccount?: string | null;
  city?: string | null;
  isForeign: boolean;
}

export interface NextInvoiceNumberDto extends InvoiceNumberingSettingsDto {
  year: number;
  nextNumber: string;
}

export interface ContractNumberingSettingsDto {
  startNumber: number;
  allocationStrategy: 'max-plus-one' | 'first-free';
  template: string;
}

export interface ContractRulesSettingsDto {
  autoGenerateWhenEmpty: boolean;
  allowManualNumberEdit: boolean;
  requireSignedServiceActsOnTermination?: boolean;
}

export interface NextContractNumberDto extends ContractNumberingSettingsDto {
  number: string;
  autoGenerateWhenEmpty: boolean;
  allowManualNumberEdit: boolean;
}

export interface FormFieldRequirementDto {
  section: string;
  fieldKey: string;
  isRequired: boolean;
  updatedAt: string;
}

export interface FormRequirementFieldMetadataDto {
  key: string;
  label: string;
  category?: string;
}

export interface FormRequirementSectionMetadataDto {
  key: string;
  title: string;
  fields: FormRequirementFieldMetadataDto[];
}

export type ContactSourceType = 'client' | 'legal' | 'external';
export type ContactScope = 'all' | 'people' | 'organizations' | 'clients' | 'external';
export type ContactType = 'Person' | 'Organization';
export type ContactRole = 'Contact' | 'Client' | 'Supplier' | 'Agent';

export interface MessengerDocumentDeliveryConfiguration {
  enabled: boolean;
  linkLifetimeHours: number;
  providers: Array<{ channel: string; enabled: boolean }>;
}

export interface MessengerRecipientBindingDto {
  id: number;
  clientId: number;
  clientPortalAccountId?: number | null;
  channel: string;
  provider: string;
  displayName: string;
  maskedAddress: string;
  verificationStatus: string;
  verificationMethod: string;
  verifiedAt?: string | null;
}

export interface MessengerDocumentDeliveryDto {
  id: number;
  publicId: string;
  clientId: number;
  clientCaseId?: number | null;
  documentType: string;
  documentId: number;
  documentVersion: number;
  originalFileName: string;
  checksumSha256: string;
  sizeBytes: number;
  channel: string;
  provider: string;
  status: string;
  attemptCount: number;
  linkExpiresAt: string;
  firstOpenedAt?: string | null;
  downloadCount: number;
  createdAt: string;
  recipient: string;
}

export interface PreparedMessengerDocumentDeliveryDto {
  id: number;
  recipientBindingId: number;
  publicId: string;
  documentType: string;
  documentId: number;
  documentVersion: number;
  originalFileName: string;
  checksumSha256: string;
  sizeBytes: number;
  channel: string;
  provider: string;
  status: string;
  linkExpiresAt: string;
}

export interface ElectronicSignatureConfigurationDto {
  enabled: boolean;
  preparationEnabled: boolean;
  defaultSignatureType: string;
  defaultSigningOrder: string;
  defaultArchiveRetentionYears: number;
  providers: Array<{ name: string; enabled: boolean }>;
}

export interface ElectronicSignatureRecipientDto {
  id: number;
  displayName: string;
  accountType: string;
  email: string;
  isRepresentative: boolean;
}

export interface ElectronicSignatureEnvelopeDto {
  id: number;
  publicId: string;
  documentType: string;
  documentId: number;
  documentVersion: number;
  signatureType: string;
  signingOrder: string;
  provider: string;
  status: string;
  originalFileName: string;
  sizeBytes: number;
  checksumSha256: string;
  archiveRetentionYears: number;
  requiresMachineReadablePowerOfAttorney: boolean;
  createdAt: string;
  sentAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  signers: Array<{
    id: number;
    order: number;
    displayName: string;
    maskedContact: string;
    partyType: string;
    status: string;
    requiresMachineReadablePowerOfAttorney: boolean;
    powerOfAttorneyReference?: string | null;
  }>;
  events: Array<{ eventType: string; status: string; message: string; occurredAt: string }>;
}

export interface ContactDirectoryItemDto {
  sourceType: ContactSourceType;
  category: ContactScope;
  sourceId: number;
  contactType: ContactType;
  inn?: string | null;
  roles: ContactRole[];
  fullName: string;
  organizationName?: string | null;
  legalEntityId?: number | null;
  parentContactId?: number | null;
  parentContactName?: string | null;
  linkedClientId?: number | null;
  linkedLegalEntityId?: number | null;
  hasFullProfile: boolean;
  position?: string | null;
  powerOfAttorney?: string | null;
  notes?: string | null;
  phone?: string | null;
  email?: string | null;
  phones: string[];
  emails: string[];
  isActive: boolean;
  syncToPhonebook: boolean;
  responsibleUserId?: number | null;
  responsibleUserName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  auditCreatedByUserId?: number | null;
  auditCreatedByUserName?: string | null;
  auditUpdatedAt?: string | null;
  auditUpdatedByUserId?: number | null;
  auditUpdatedByUserName?: string | null;
  auditIsDeleted?: boolean;
  auditDeletedAt?: string | null;
  auditDeletedByUserId?: number | null;
  auditDeletedByUserName?: string | null;
}

export interface ContactMergeRequestDto {
  primarySourceType: ContactSourceType;
  primarySourceId: number;
  duplicateSourceType: ContactSourceType;
  duplicateSourceId: number;
}

export interface ContactMergePreviewDto {
  canMerge: boolean;
  conflicts: string[];
  affectedLinks: number;
  primaryName: string;
  duplicateName: string;
  phones: string[];
  emails: string[];
}

export interface UpdateClientContactRequestDto {
  fullName: string;
  phone?: string | null;
  email?: string | null;
  phones: string[];
  emails: string[];
  position?: string | null;
  powerOfAttorney?: string | null;
  notes?: string | null;
  legalEntityId?: number | null;
  syncToPhonebook: boolean;
}

export interface UpsertExternalContactRequestDto extends UpdateClientContactRequestDto {
  contactType: ContactType;
  inn?: string | null;
  roles: ContactRole[];
  parentContactId?: number | null;
  responsibleUserId?: number | null;
  isActive: boolean;
}

export interface YealinkContactImportDetailDto {
  rowId: number;
  name: string;
  group?: string | null;
  phones: string[];
  action: string;
  matchedSourceType?: ContactSourceType | string | null;
  matchedSourceId?: number | null;
  matchedName?: string | null;
  matchedPhones: string[];
  message?: string | null;
}

export interface YealinkContactImportResultDto {
  dryRun: boolean;
  scanned: number;
  withPhones: number;
  created: number;
  updated: number;
  skippedExisting: number;
  skippedNoPhone: number;
  skippedDuplicateInFile: number;
  skippedByUser: number;
  skippedInvalid: number;
  details: YealinkContactImportDetailDto[];
}

export type YealinkContactImportDecisionAction = 'skip' | 'createExternal' | 'createClient' | 'updateExisting';

export type YealinkContactImportDecisionDto =
  | { rowId: number; action: Exclude<YealinkContactImportDecisionAction, 'updateExisting'> }
  | { rowId: number; action: 'updateExisting'; expectedSourceType: 'client' | 'external'; expectedSourceId: number };

export interface LegacyAddressMigrationDetail {
  ownerType?: 'legal' | 'client' | string;
  ownerId?: number;
  ownerName?: string;
  legalEntityId?: number | null;
  legalEntityName?: string | null;
  clientId?: number | null;
  clientName?: string | null;
  legacyAddress?: string | null;
  normalizedAddress?: string | null;
  action: 'Added' | 'Updated' | 'DuplicateSkipped' | 'SkippedEmpty' | 'Failed' | string;
  addressRecordId?: number | null;
  dadataMatched?: boolean | null;
  message?: string | null;
}

export interface LegacyAddressMigrationResult {
  scanned: number;
  scannedLegalEntities?: number;
  scannedClients?: number;
  added: number;
  updated: number;
  duplicateSkipped: number;
  emptySkipped: number;
  failed: number;
  dadataMatched: number;
  dadataNotMatched: number;
  validateWithDadata: boolean;
  details: LegacyAddressMigrationDetail[];
}

export interface InvoiceLegacyMigrationSummaryDto {
  scannedPayments: number;
  invoicePayments: number;
  convertedToInvoiceKind: number;
  alreadyLinked: number;
  missingNumberSkipped: number;
  missingClientSkipped: number;
  linkedToExistingInvoice: number;
  createdInvoices: number;
  linkedPayments: number;
  relinkedPayments: number;
  distinctLegacyInvoiceKeys: number;
  distinctLegacyGroups: number;
  groupsWithCase: number;
  groupsWithoutCase: number;
  existingDuplicateInvoiceKeys: number;
  sharedInvoiceEntities: number;
  splitSharedInvoiceGroups: number;
  representativePaymentsUpdated: number;
}

export interface InvoiceCounterpartyCleanupResultDto {
  cleared: number;
  removedRequirements: number;
}

export interface InvoiceOrphanCleanupItemDto {
  id: number;
  number: string;
  date: string;
}

export interface InvoiceOrphanCleanupResultDto {
  deleted: number;
  items: InvoiceOrphanCleanupItemDto[];
}

export interface SimpleDictionaryDuplicateItem {
  id: number;
  name: string;
  description: string;
  colorHex: string;
  isActive: boolean;
}

export interface SimpleDictionaryDuplicateGroup {
  canonical: string;
  items: SimpleDictionaryDuplicateItem[];
}

export interface MergeSimpleDictionaryDuplicatesPayload {
  sourceIds: number[];
  preferredId?: number;
  name?: string;
  description?: string;
  colorHex?: string;
  isActive?: boolean;
}

export interface SimpleDictionaryMergeResult {
  kind: string;
  createdId: number;
  name: string;
  replacedInLegalEntities: number;
  removedIds: number[];
}

export type SortDir = 'asc' | 'desc';
type PaymentSortKey =
  | 'date'
  | 'plannedDate'
  | 'client'
  | 'description'
  | 'type'
  | 'status'
  | 'category'
  | 'amount'
  | 'paidDate'
  | 'createdAt';
export type TaskJournalSortKey =
  | 'counterparty'
  | 'title'
  | 'assignee'
  | 'author'
  | 'dueAt'
  | 'type'
  | 'result'
  | 'status';
type PaymentsExportParams = {
  from?: string;
  to?: string;
  clientId?: number;
  legalEntityId?: number;
  caseId?: number;
  contractId?: number;
  invoiceId?: number;
  actId?: number;
  clientIds?: string;
  clientRole?: ClientRole;
  excludeInvoiceDocuments?: boolean;
  categoryTokens?: string;
  type?: PaymentKind;
  status?: PaymentStatus;
  advanceReviewStatus?: PaymentAdvanceReviewStatus;
  minAmount?: number;
  maxAmount?: number;
  search?: string;
  sortBy?: PaymentSortKey;
  sortDir?: SortDir;
};
type CasesRegistryQueryParams = {
  clientId?: number;
  legalEntityId?: number;
  status?: string;
  search?: string;
  responsibleUserId?: number;
  responsibleUserIds?: readonly number[];
  caseType?: string;
  stage?: string;
  priority?: string;
  from?: string;
  to?: string;
  dueFrom?: string;
  dueTo?: string;
  createdFrom?: string;
  createdTo?: string;
  updatedFrom?: string;
  updatedTo?: string;
  minFee?: number;
  maxFee?: number;
  minIncomeTotal?: number;
  maxIncomeTotal?: number;
  minPaid?: number;
  maxPaid?: number;
  minDebt?: number;
  maxDebt?: number;
  scope?: 'all' | 'active' | 'archive' | 'mine' | string;
  activity?: 'all' | 'active' | 'inactive' | string;
  inactiveDays?: number;
  caseNumber?: string;
  caseTitle?: string;
  clientName?: string;
  courtName?: string;
  courtCaseNumber?: string;
  contractNumber?: string;
  hearingFrom?: string;
  hearingTo?: string;
  sortBy?:
    | 'createdAt'
    | 'updatedAt'
    | 'title'
    | 'status'
    | 'caseNumber'
    | 'client'
    | 'caseType'
    | 'stage'
    | 'responsible'
    | 'startDate'
    | 'dueDate'
    | 'feeAmount'
    | 'incomeTotal'
    | 'incomePaid'
    | 'incomeOutstanding'
    | 'priority'
    | 'court'
    | 'courtCaseNumber'
    | 'contractNumber'
    | 'nextHearingAt'
    | 'lastViewedAt';
  sortDir?: SortDir;
};
type ActsSortKey =
  | 'date'
  | 'number'
  | 'amount'
  | 'invoiceNumber'
  | 'counterpartyInn'
  | 'status'
  | 'client'
  | 'responsible'
  | 'createdAt';

export type ActsSummaryParams = {
  from?: string;
  to?: string;
  status?: ActStatus;
  workflowStatus?: ActWorkflowStatus;
  type?: PaymentKind;
  clientId?: number;
  clientIds?: string;
  legalEntityId?: number;
  caseId?: number;
  contractId?: number;
  invoiceId?: number;
  paymentId?: number;
  responsibleId?: number;
  search?: string;
};
export type ActsQueryParams = ActsSummaryParams & {
  sortBy?: ActsSortKey;
  sortDir?: SortDir;
  includeLineItems?: boolean;
  page?: number;
  pageSize?: number;
};
export type ActsExportParams = ActsQueryParams & { scope: 'page' | 'filtered'; pageIds?: string };

function actsSelection({
  from, to, status, workflowStatus, type, clientId, clientIds, legalEntityId, caseId,
  contractId, invoiceId, paymentId, responsibleId, search,
}: ActsSummaryParams) {
  return {
    from, to, status, workflowStatus, type, clientId, clientIds, legalEntityId, caseId,
    contractId, invoiceId, paymentId, responsibleId, search,
  };
}

type InvoicesSortKey =
  | 'date'
  | 'number'
  | 'amount'
  | 'dueDate'
  | 'status'
  | 'client'
  | 'counterparty'
  | 'responsible'
  | 'createdAt';

type ContractsSortKey = 'date' | 'number' | 'amount' | 'createdAt';

function buildQuery(params: Record<string, string | number | boolean | ReadonlyArray<string | number | boolean> | undefined | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      v.forEach((item) => {
        if (item !== undefined && item !== null && item !== '') {
          q.append(k, String(item));
        }
      });
      continue;
    }
    q.append(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

function caseFinanceQuery({ dateFrom, dateTo, dateField, search, section, order }: CaseFinanceFilters = {}) {
  return buildQuery({ dateFrom, dateTo, dateField, search, section, order });
}

function taskJournalExportFilters(params?: TaskJournalExportParams) {
  return {
    search: params?.search,
    status: params?.status,
    type: params?.type,
    priority: params?.priority,
    underControl: params?.underControl,
    assigneeUserId: params?.assigneeUserId,
    assigneeUserIds: params?.assigneeUserIds,
    authorUserId: params?.authorUserId,
    participantRole: params?.participantRole,
    approvalScope: params?.approvalScope,
    metric: params?.metric,
    billingStatus: params?.billingStatus,
    untriaged: params?.untriaged,
    from: params?.from,
    to: params?.to,
    todayFrom: params?.todayFrom,
    todayTo: params?.todayTo,
    clientCaseId: params?.clientCaseId,
    clientId: params?.clientId,
    legalEntityId: params?.legalEntityId,
    calendarView: params?.calendarView,
  };
}

function parseContentDispositionFileName(header: string | null): string | null {
  if (!header) {
    return null;
  }

  const utfMatch = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {
      return utfMatch[1].trim();
    }
  }

  const plainMatch = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plainMatch?.[1]?.trim() || null;
}

export async function extractResponseErrorMessage(response: Response): Promise<string> {
  return (await extractResponseError(response)).message;
}

async function extractResponseError(response: Response): Promise<{ message: string; code?: string }> {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('application/json') || contentType.includes('application/problem+json')) {
    try {
      const payload = await response.json() as
        | {
            code?: string;
            detail?: string;
            title?: string;
            message?: string;
            missingFields?: string[];
            errors?: Record<string, string[] | string>;
          }
        | string
        | null;

      if (typeof payload === 'string') return { message: payload.trim() };

      const code = typeof payload?.code === 'string' ? payload.code : undefined;
      const detail = payload?.detail?.trim();
      if (detail) {
        return { message: detail, code };
      }

      const message = payload?.message?.trim();
      const missingFields = Array.isArray(payload?.missingFields)
        ? payload.missingFields.map((field) => `${field}`.trim()).filter(Boolean)
        : [];
      if (message && missingFields.length > 0) {
        return { message: JSON.stringify({ message, missingFields }), code };
      }
      if (message) {
        return { message, code };
      }

      const firstError = payload?.errors
        ? Object.values(payload.errors)
            .flatMap((value) => Array.isArray(value) ? value : [value])
            .map((value) => `${value}`.trim())
            .find(Boolean)
        : '';

      if (firstError) {
        return { message: firstError, code };
      }

      const title = payload?.title?.trim();
      return { message: title ?? '', code };
    } catch {
      // no-op, fall back to text
    }
  }

  const text = await response.text().catch(() => '');
  return { message: text.trim() };
}

export interface TaskTimerState {
  id: string;
  taskId: number | null;
  startedAtUtc: string;
  stoppedAtUtc: string | null;
  correctedSeconds: number | null;
  revision: number;
}

export interface TaskTimerCursor { beforeStartedAtUtc: string; beforeId: string }
export interface TaskTimerHistory { items: TaskTimerState[]; hasMore: boolean; nextCursor: TaskTimerCursor | null }
export interface TaskTimerCorrection { id: string; previousSeconds: number | null; newSeconds: number; reason: string; createdAtUtc: string }
export interface TaskTimerCorrections { items: TaskTimerCorrection[]; nextBeforeId: string | null }

export class ApiService {
  readonly securityCenter = createSecurityCenterService(<T>(path: string, options?: RequestInit) => this.request<T>(path, options));
  private readonly taskUploadKeys = new WeakMap<File, Map<string, string>>();
  private taskJournalSettingsRequest: Promise<TaskJournalSettingsDto> | null = null;

  private async fetchWithSessionRefresh(
    url: string,
    options: RequestInit,
    suppressAuthSessionExpired = false,
    caseUploadActorToken?: string | null,
    paymentCreateActor?: PaymentCreateOwner,
  ): Promise<{ response: Response; sessionRefreshed: boolean }> {
    const session = captureAuthSessionIdentity();
    let token = await authService.ensureFreshSession().catch((error) => {
      assertAuthSessionIdentity(session);
      if (!suppressAuthSessionExpired && error?.status === 401) {
        notifyAuthSessionExpired();
        throw new ApiHttpFailure(401, AUTH_SESSION_EXPIRED_MESSAGE);
      }
      throw error;
    });
    assertAuthSessionIdentity(session);

    const assertPaymentActor = (authToken: string | null) => {
      if (paymentCreateActor && (paymentCreateActor.apiScope !== API_BASE_URL || !paymentCreateTokenMatches(paymentCreateActor, authToken)
        || !paymentCreateTokenMatches(paymentCreateActor, getAuthToken())))
        throw new ApiHttpFailure(403, 'Пользователь изменился. Проверьте сохранение в своей учётной записи.');
    };
    const execute = (authToken: string | null) => {
      if (options.signal?.aborted) throw new DOMException('Запрос отменён.', 'AbortError');
      assertAuthSessionIdentity(session);
      assertPaymentActor(authToken);
      if (caseUploadActorToken !== undefined) {
        if (options.signal?.aborted) throw new DOMException('Запрос отменён.', 'AbortError');
        if (!isCaseDocumentUploadActorCurrent(caseUploadActorToken, authToken)
          || !isCaseDocumentUploadActorCurrent(caseUploadActorToken, getAuthToken()))
          throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
      }
      const headers: Record<string, string> = {
        ...(options.headers as Record<string, string> | undefined),
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      return fetch(url, { ...options, headers });
    };

    let response = await execute(token);
    assertAuthSessionIdentity(session);
    assertPaymentActor(getAuthToken());
    if (caseUploadActorToken !== undefined && !isCaseDocumentUploadActorCurrent(caseUploadActorToken, getAuthToken()))
      throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
    let sessionRefreshed = false;

    if (response.status === 401 && token && !suppressAuthSessionExpired) {
      try {
        token = await authService.ensureFreshSession(true);
        if (token) {
          sessionRefreshed = true;
          response = await execute(token);
        }
      } catch (error) {
        assertAuthSessionIdentity(session);
        if (error instanceof AuthSessionChangedError) throw error;
        // A same-session transport failure follows the existing error path.
      }
    }

    if (caseUploadActorToken !== undefined && !isCaseDocumentUploadActorCurrent(caseUploadActorToken, getAuthToken()))
      throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
    assertAuthSessionIdentity(session);
    assertPaymentActor(getAuthToken());
    return { response, sessionRefreshed };
  }

  private async request<T>(endpoint: string, options?: ApiRequestOptions): Promise<T> {
    const session = captureAuthSessionIdentity();
    const { suppressAuthSessionExpired = false, expectedStatus, caseGenerationKey, actCreateKey, caseUploadActorToken, paymentCreateActor, taskUploadReceipt, ...fetchOptions } = options ?? {};
    const url = `${API_BASE_URL}${endpoint}`;
    const isFormData = typeof FormData !== 'undefined' && fetchOptions.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(!isFormData && fetchOptions.body ? { 'Content-Type': 'application/json' } : {}),
      ...(fetchOptions.headers as Record<string, string> | undefined),
    };

    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(url, {
      ...fetchOptions,
      headers,
    }, suppressAuthSessionExpired, caseUploadActorToken, paymentCreateActor);

    assertAuthSessionIdentity(session);
    if (!response.ok) {
      if (response.status === 503 && taskUploadReceipt
        && response.headers.get('content-type')?.includes('application/json')
        && isCaseDocumentUploadActorCurrent(taskUploadReceipt.actorToken, getAuthToken())) {
        let receipt: unknown;
        try { receipt = await response.clone().json(); }
        catch { /* An unreadable error response is not an acknowledgement. */ }
        assertAuthSessionIdentity(session);
        if (receipt && typeof receipt === 'object' && !Array.isArray(receipt)) {
          const value = receipt as Record<string, unknown>;
          if (value.code === 'task_file_copies_pending' && value.taskId === taskUploadReceipt.taskId
            && typeof value.uploadKey === 'string' && value.uploadKey.toLowerCase() === taskUploadReceipt.uploadKey.toLowerCase()
            && (value.fileId === null || value.fileId === undefined)
            && isCaseDocumentUploadActorCurrent(taskUploadReceipt.actorToken, getAuthToken()))
            throw new TaskFileUploadAcceptedError(taskUploadReceipt.taskId, taskUploadReceipt.uploadKey);
        }
      }
      if (response.status === 401 && !suppressAuthSessionExpired && !sessionRefreshed) {
        notifyAuthSessionExpired();
        throw new ApiHttpFailure(401, `HTTP 401 Unauthorized at ${url} - ${AUTH_SESSION_EXPIRED_MESSAGE}`);
      }

      if (response.status === 409 && fetchOptions.method === 'POST'
          && /^\/(google|yandex)-calendar\/changes\/\d+\/decision$/.test(endpoint)) {
        const problem = await response.clone().json().catch(() => null);
        assertAuthSessionIdentity(session);
        if (problem?.title === 'TaskDeadlineRequestUnavailable') {
          throw new ApiHttpFailure(409, 'Проверьте срок и статус в карточке задачи.', { code: 'calendarTaskPolicy' });
        }
      }
      if (response.status === 409 && ((fetchOptions.method === 'POST' && endpoint === '/acts')
          || (fetchOptions.method === 'PUT' && /^\/acts\/\d+$/.test(endpoint)))) {
        const conflict = await response.clone().json().catch(() => null);
        assertAuthSessionIdentity(session);
        if (conflict?.code === 'actInvoiceRemainderChanged') {
          throw new ApiHttpFailure(409, 'Остаток по счёту изменился. Акт не сохранён.', { code: conflict.code });
        }
      }
      if (response.status === 409 && fetchOptions.method === 'PUT' && /^\/tasks\/\d+$/.test(endpoint)) {
        const conflict = await response.clone().json().catch(() => null);
        assertAuthSessionIdentity(session);
        if (conflict?.code === 'scheduleConflict' && typeof conflict.scheduleConfirmationToken === 'string'
          && conflict.scheduleConfirmationToken.trim() && conflict.scheduleConfirmationToken.length <= 1024) {
          throw new ApiHttpFailure(409, 'В это время исполнитель занят. Подтвердите пересечение расписания.', {
            code: 'scheduleConflict', scheduleConfirmationToken: conflict.scheduleConfirmationToken,
          });
        }
      }
      const { message: text, code } = await extractResponseError(response);
      assertAuthSessionIdentity(session);
      throw new ApiHttpFailure(response.status,
        `HTTP ${response.status} ${response.statusText} at ${url} ${text ? `- ${text}` : ''}`,
        code,
      );
    }

    if (expectedStatus !== undefined && response.status !== expectedStatus) {
      throw new ApiHttpFailure(response.status, `HTTP ${response.status}: результат операции ещё не подтверждён.`);
    }
    const acknowledgedGeneration = response.headers.get("X-Upload-Key");
    if (actCreateKey && acknowledgedGeneration?.toLowerCase() !== actCreateKey.toLowerCase())
      throw new ApiHttpFailure(409, 'Ответ не подтверждает исходную попытку создания акта. Проверьте результат сохранения.');
    if (caseGenerationKey && acknowledgedGeneration !== null && acknowledgedGeneration.toLowerCase() !== caseGenerationKey.toLowerCase())
      throw new ApiHttpFailure(409, "Ответ относится к другой попытке формирования документа. Повторите исходный запрос.");
    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await response.text();
      assertAuthSessionIdentity(session);
      return text as unknown as T;
    }

    const result = (await response.json()) as T;
    assertAuthSessionIdentity(session);
    return result;
  }

  private async requestStickyNote<T>(endpoint: string, options?: RequestInit): Promise<T> {
    const session = captureAuthSessionIdentity();
    const url = `${API_BASE_URL}${endpoint}`;
    const headers: Record<string, string> = {
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options?.headers as Record<string, string> | undefined),
    };

    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(url, {
      ...options,
      headers,
    });

    assertAuthSessionIdentity(session);
    if (response.status === 409) {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          const conflict = await response.json() as StickyNoteItem;
          assertAuthSessionIdentity(session);
          throw new StickyNoteConflictError(conflict);
        } catch (error) {
          if (error instanceof AuthSessionChangedError || error instanceof StickyNoteConflictError) {
            throw error;
          }
        }
      }
    }

    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) {
        notifyAuthSessionExpired();
        throw new Error(`HTTP 401 Unauthorized at ${url} - ${AUTH_SESSION_EXPIRED_MESSAGE}`);
      }

      const text = await extractResponseErrorMessage(response);
      assertAuthSessionIdentity(session);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${url} ${text ? `- ${text}` : ''}`,
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await response.text();
      assertAuthSessionIdentity(session);
      return text as unknown as T;
    }

    const result = await response.json() as T;
    assertAuthSessionIdentity(session);
    return result;
  }

  async getFeatureFlags(options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<AppFeatureFlagsDto>('/features', { signal: options?.signal, cache: 'no-store' });
  }

  async getLatestAppVersion() {
    return this.request<AppVersionLatestDto>('/app-version/latest');
  }

  async getAppVersionHistory() {
    return this.request<AppReleaseDto[]>('/app-version/history');
  }

  async getAdminAppReleases() {
    return this.request<AppReleaseAdminDto[]>('/app-version/admin/releases');
  }

  async getAdminAppReleasesPaged(params?: { page?: number; pageSize?: number; search?: string }) {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    if (params?.search?.trim()) query.set('search', params.search.trim());
    const suffix = query.toString();
    return this.request<PagedResult<AppReleaseAdminDto>>(
      `/app-version/admin/releases/paged${suffix ? `?${suffix}` : ''}`,
    );
  }

  async createAdminAppRelease(payload: SaveAppReleaseRequest) {
    return this.request<AppReleaseAdminDto>('/app-version/admin/releases', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateAdminAppRelease(id: number, payload: SaveAppReleaseRequest) {
    return this.request<AppReleaseAdminDto>(`/app-version/admin/releases/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteAdminAppRelease(id: number) {
    return this.request<void>(`/app-version/admin/releases/${id}`, {
      method: 'DELETE',
    });
  }

  async markAppVersionSeen(releaseId: string) {
    return this.request<void>('/app-version/mark-seen', {
      method: 'POST',
      body: JSON.stringify({ releaseId }),
    });
  }

  async getLegalIntegrationDiagnostics() {
    return this.request<LegalIntegrationDiagnosticsDto>('/features/legal-integrations/diagnostics');
  }

  async getCalendarSyncProviders() {
    return this.request<CalendarSyncProviderDto[]>('/calendar-sync/providers');
  }

  async getCalendarSyncReadiness() {
    return this.request<CalendarSyncReadinessDto>('/calendar-sync/readiness');
  }

  async getCalendarSyncSettings() {
    return this.request<CalendarSyncSettingsDto>('/calendar-sync/settings');
  }

  async updateCalendarSyncSettings(payload: UpdateCalendarSyncSettingsRequest) {
    return this.request<CalendarSyncSettingsDto>('/calendar-sync/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCalendarSyncQueue(beforeId?: string) {
    const query = beforeId ? `?beforeId=${encodeURIComponent(beforeId)}` : '';
    return this.request<CalendarSyncQueuePageDto>(`/calendar-sync/queue${query}`, { cache: 'no-store' });
  }

  async retryCalendarSyncRequest(id: string) {
    return this.request<void>(`/calendar-sync/queue/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  }

  async getCalendarSyncLogs(params?: {
    provider?: string;
    status?: string;
    operation?: string;
    userId?: number;
    createdFrom?: string;
    createdTo?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }) {
    const searchParams = new URLSearchParams();
    if (params?.provider) searchParams.set('provider', params.provider);
    if (params?.status) searchParams.set('status', params.status);
    if (params?.operation) searchParams.set('operation', params.operation);
    if (params?.userId) searchParams.set('userId', params.userId.toString());
    if (params?.createdFrom) searchParams.set('createdFrom', params.createdFrom);
    if (params?.createdTo) searchParams.set('createdTo', params.createdTo);
    if (params?.search) searchParams.set('search', params.search);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.pageSize) searchParams.set('pageSize', params.pageSize.toString());
    const query = searchParams.toString();
    return this.request<CalendarSyncLogPageDto>(`/calendar-sync/logs${query ? `?${query}` : ''}`, { cache: 'no-store' });
  }

  async getGoogleCalendarStatus() {
    return this.request<GoogleCalendarStatusDto>('/google-calendar/status');
  }

  async startGoogleCalendarAuth(returnUrl = '/?ppTab=profile') {
    return this.request<GoogleCalendarStartAuthResponseDto>('/google-calendar/auth/start', {
      method: 'POST',
      body: JSON.stringify({ returnUrl }),
    });
  }

  async getGoogleCalendarAuthStatus(state: string) {
    return this.request<GoogleCalendarAuthStatusDto>(`/google-calendar/auth/status/${encodeURIComponent(state)}`);
  }

  async updateGoogleCalendarSettings(payload: UpdateGoogleCalendarSettingsRequest) {
    return this.request<GoogleCalendarStatusDto>('/google-calendar/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async syncGoogleCalendarNow() {
    return this.request<GoogleCalendarSyncNowResultDto>('/google-calendar/sync-now', {
      method: 'POST',
    });
  }

  async resolveGoogleCalendarChange(id: number, accept: boolean, crmVersion: string) {
    return this.request<GoogleCalendarStatusDto>(`/google-calendar/changes/${id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ accept, crmVersion }),
    });
  }

  async disconnectGoogleCalendar() {
    return this.request<GoogleCalendarStatusDto>('/google-calendar/connection', {
      method: 'DELETE',
    });
  }

  async getYandexCalendarStatus() {
    return this.request<YandexCalendarStatusDto>('/yandex-calendar/status');
  }

  async startYandexCalendarAuth(returnUrl = '/?ppTab=profile') {
    return this.request<YandexCalendarStartAuthResponseDto>('/yandex-calendar/auth/start', {
      method: 'POST',
      body: JSON.stringify({ returnUrl }),
    });
  }

  async getYandexCalendarAuthStatus(state: string) {
    return this.request<YandexCalendarAuthStatusDto>(`/yandex-calendar/auth/status/${encodeURIComponent(state)}`);
  }

  async updateYandexCalendarSettings(payload: UpdateYandexCalendarSettingsRequest) {
    return this.request<YandexCalendarStatusDto>('/yandex-calendar/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async syncYandexCalendarNow() {
    return this.request<YandexCalendarSyncNowResultDto>('/yandex-calendar/sync-now', {
      method: 'POST',
    });
  }

  async resolveYandexCalendarChange(id: number, accept: boolean, crmVersion: string) {
    return this.request<YandexCalendarStatusDto>(`/yandex-calendar/changes/${id}/decision`, {
      method: 'POST',
      body: JSON.stringify({ accept, crmVersion }),
    });
  }

  async disconnectYandexCalendar() {
    return this.request<YandexCalendarStatusDto>('/yandex-calendar/connection', {
      method: 'DELETE',
    });
  }

  async getYandexDiskSettings() {
    return this.request<YandexDiskSettingsDto>('/yandex-disk/settings');
  }

  async getYandexDiskConnections(signal?: AbortSignal) {
    return this.request<YandexDiskConnectionsOverviewDto>('/yandex-disk/connections', { signal, cache: 'no-store' });
  }

  async getYandexDiskCapacity(id: string, signal?: AbortSignal) {
    return this.request<YandexDiskCapacityDto>(
      `/yandex-disk/connections/${encodeURIComponent(id)}/capacity`, { cache: 'no-store', signal },
    );
  }

  async upsertYandexDiskConnection(payload: UpsertYandexDiskConnectionRequest) {
    return this.request<YandexDiskConnectionDto>('/yandex-disk/connections', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async startYandexDiskAuth(payload: StartYandexDiskAuthRequest, signal?: AbortSignal) {
    return this.request<YandexDiskStartAuthResponseDto>('/yandex-disk/auth/start', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  }

  async getYandexDiskAuthStatus(state: string, signal?: AbortSignal) {
    return this.request<YandexDiskAuthStatusDto>(`/yandex-disk/auth/status/${encodeURIComponent(state)}`, { signal, cache: 'no-store' });
  }

  async deleteYandexDiskConnection(id: string) {
    return this.request<void>(`/yandex-disk/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async updateYandexDiskSettings(payload: UpdateYandexDiskSettingsRequest) {
    return this.request<YandexDiskSettingsDto>('/yandex-disk/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async testYandexDiskConnection(testFolderPath?: string) {
    return this.request<YandexDiskConnectionTestDto>('/yandex-disk/connection-test', {
      method: 'POST',
      body: JSON.stringify({ testFolderPath }),
    });
  }

  async testYandexDiskConnectionById(id: string, testFolderPath?: string) {
    return this.request<YandexDiskConnectionTestDto>(`/yandex-disk/connections/${encodeURIComponent(id)}/connection-test`, {
      method: 'POST',
      body: JSON.stringify({ testFolderPath }),
    });
  }

  async listYandexDiskResources(path = '/', connectionId?: string | null, limit = 100, offset = 0, signal?: AbortSignal) {
    const base = connectionId
      ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/resources`
      : '/yandex-disk/resources';
    const query = new URLSearchParams({ path, limit: String(limit), offset: String(offset) });
    return this.request<YandexDiskListResponseDto>(`${base}?${query}`, { signal, cache: 'no-store' });
  }

  async getCaseYandexDiskFolder(caseId: number, signal: AbortSignal) {
    return this.request<{ version: string }>(`/yandex-disk/cases/${caseId}/folder`, { signal, cache: 'no-store' });
  }

  async getCaseYandexDiskBindingOptions(caseId: number, signal: AbortSignal) {
    return this.request<CaseYandexDiskBindingOptionsDto>(`/yandex-disk/cases/${caseId}/folder/binding-options`, {
      signal, cache: 'no-store',
    });
  }

  async bindCaseYandexDiskFolder(
    caseId: number, binding: { connectionId: string; folderPath: string; expectedVersion: string | null }, signal: AbortSignal,
  ) {
    return this.request<{ version: string }>(`/yandex-disk/cases/${caseId}/folder`, {
      method: 'PUT', body: JSON.stringify(binding), signal, cache: 'no-store',
    });
  }

  async listCaseYandexDiskFolder(caseId: number, path: string, limit: number, offset: number, signal: AbortSignal) {
    const query = new URLSearchParams({ path, limit: String(limit), offset: String(offset) });
    return this.request<CaseYandexDiskListingDto>(`/yandex-disk/cases/${caseId}/folder/resources?${query}`, {
      signal, cache: 'no-store',
    });
  }

  async downloadCaseYandexDiskFile(caseId: number, expectedVersion: string, path: string, signal: AbortSignal) {
    const query = new URLSearchParams({ expectedVersion, path });
    return this.downloadYandexDiskResource(`/yandex-disk/cases/${caseId}/folder/download?${query}`, path, signal);
  }

  async createYandexDiskFolder(path: string, connectionId?: string | null) {
    const url = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/folders` : '/yandex-disk/folders';
    return this.request<YandexDiskOperationResultDto>(url, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  }

  async copyYandexDiskResource(fromPath: string, toPath: string, overwrite = false, connectionId?: string | null) {
    const url = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/copy` : '/yandex-disk/copy';
    return this.request<YandexDiskOperationResultDto>(url, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath, overwrite }),
    });
  }

  async moveYandexDiskResource(fromPath: string, toPath: string, overwrite = false, connectionId?: string | null) {
    const url = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/move` : '/yandex-disk/move';
    return this.request<YandexDiskOperationResultDto>(url, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath, overwrite }),
    });
  }

  async deleteYandexDiskResource(path: string, permanently = false, connectionId?: string | null) {
    const base = connectionId
      ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/resources`
      : '/yandex-disk/resources';
    return this.request<YandexDiskOperationResultDto>(
      `${base}?path=${encodeURIComponent(path)}&permanently=${permanently}`,
      { method: 'DELETE' },
    );
  }

  async uploadYandexDiskFile(path: string, file: File, overwrite = true, connectionId?: string | null) {
    const form = new FormData();
    form.append('file', file);
    form.append('path', path);
    form.append('overwrite', String(overwrite));
    const url = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/upload` : '/yandex-disk/upload';
    return this.request<YandexDiskOperationResultDto>(url, {
      method: 'POST',
      body: form,
    });
  }

  async downloadYandexDiskFile(path: string, connectionId?: string | null, signal?: AbortSignal) {
    const base = connectionId
      ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/download`
      : '/yandex-disk/download';
    return this.downloadYandexDiskResource(`${base}?path=${encodeURIComponent(path)}`, path, signal);
  }

  private async downloadYandexDiskResource(endpoint: string, path: string, signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException('Запрос отменён.', 'AbortError');
    const session = captureAuthSessionIdentity();
    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(
      `${API_BASE_URL}${endpoint}`, signal ? { signal, cache: 'no-store' } : {},
    );

    assertAuthSessionIdentity(session);
    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) {
        notifyAuthSessionExpired();
      }
      const text = await extractResponseErrorMessage(response);
      assertAuthSessionIdentity(session);
      throw new Error(`HTTP ${response.status} ${response.statusText} - ${text}`);
    }

    const blob = await response.blob();
    if (signal?.aborted) throw new DOMException('Запрос отменён.', 'AbortError');
    assertAuthSessionIdentity(session);
    return {
      blob,
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || path.split('/').pop() || 'yandex-disk-file',
    };
  }

  async getYandexDiskTextFile(path: string, connectionId?: string | null, signal?: AbortSignal) {
    const base = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/text` : '/yandex-disk/text';
    return this.request<YandexDiskTextFileDto>(`${base}?path=${encodeURIComponent(path)}`, { signal, cache: 'no-store' });
  }

  async saveYandexDiskTextFile(path: string, content: string, overwrite = true, connectionId?: string | null) {
    const url = connectionId ? `/yandex-disk/connections/${encodeURIComponent(connectionId)}/text` : '/yandex-disk/text';
    return this.request<YandexDiskOperationResultDto>(url, {
      method: 'PUT',
      body: JSON.stringify({ path, content, overwrite }),
    });
  }

  async getYandexDiskCrmSyncSettings(signal?: AbortSignal) {
    return this.request<YandexDiskCrmSyncSettingsDto>('/yandex-disk/crm-sync/settings', { signal, cache: 'no-store' });
  }

  async getYandexDiskCrmSyncPreview(signal?: AbortSignal) {
    return this.request<YandexDiskCrmSyncPreviewDto>('/yandex-disk/crm-sync/preview', { signal, cache: 'no-store' });
  }

  async getYandexDiskCrmSyncStatus(signal?: AbortSignal) {
    return this.request<YandexDiskCrmSyncStatusReportDto>('/yandex-disk/crm-sync/status', { signal, cache: 'no-store' });
  }

  async updateYandexDiskCrmSyncSettings(payload: UpdateYandexDiskCrmSyncSettingsRequest) {
    return this.request<YandexDiskCrmSyncSettingsDto>('/yandex-disk/crm-sync/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getS3StorageConnections() {
    return this.request<S3StorageConnectionsOverviewDto>('/s3-storages');
  }

  async upsertS3StorageConnection(payload: UpsertS3StorageConnectionRequest) {
    return this.request<S3StorageConnectionDto>('/s3-storages', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async deleteS3StorageConnection(id: string) {
    return this.request<void>(`/s3-storages/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async testS3StorageConnection(id: string, testPrefix = '_payplanner-test') {
    return this.request<S3StorageConnectionTestDto>(`/s3-storages/${encodeURIComponent(id)}/connection-test`, {
      method: 'POST',
      body: JSON.stringify({ testPrefix }),
    });
  }

  async listS3StorageObjects(id: string, path = '/', limit = 100, offset = 0) {
    const query = new URLSearchParams({
      path,
      limit: String(limit),
      offset: String(offset),
    });
    return this.request<S3StorageListResponseDto>(`/s3-storages/${encodeURIComponent(id)}/objects?${query}`);
  }

  async createS3StorageFolder(id: string, path: string) {
    return this.request<S3StorageOperationResultDto>(`/s3-storages/${encodeURIComponent(id)}/folders`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  }

  async uploadS3StorageFile(id: string, path: string, file: File, overwrite = true) {
    const form = new FormData();
    form.append('file', file);
    form.append('path', path);
    form.append('overwrite', String(overwrite));
    return this.request<S3StorageOperationResultDto>(`/s3-storages/${encodeURIComponent(id)}/upload`, {
      method: 'POST',
      body: form,
    });
  }

  async downloadS3StorageFile(id: string, path: string) {
    const session = captureAuthSessionIdentity();
    const url = `${API_BASE_URL}/s3-storages/${encodeURIComponent(id)}/download?path=${encodeURIComponent(path)}`;
    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(url, {});

    assertAuthSessionIdentity(session);
    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) {
        notifyAuthSessionExpired();
      }
      const text = await extractResponseErrorMessage(response);
      assertAuthSessionIdentity(session);
      throw new Error(`HTTP ${response.status} ${response.statusText} - ${text}`);
    }

    const blob = await response.blob();
    assertAuthSessionIdentity(session);
    return {
      blob,
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || path.split('/').pop() || 's3-file',
    };
  }

  async deleteS3StorageObject(id: string, path: string, recursive = false) {
    return this.request<S3StorageOperationResultDto>(
      `/s3-storages/${encodeURIComponent(id)}/objects?path=${encodeURIComponent(path)}&recursive=${recursive}`,
      { method: 'DELETE' },
    );
  }

  async copyS3StorageObject(id: string, fromPath: string, toPath: string, overwrite = false) {
    return this.request<S3StorageOperationResultDto>(`/s3-storages/${encodeURIComponent(id)}/copy`, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath, overwrite }),
    });
  }

  async moveS3StorageObject(id: string, fromPath: string, toPath: string, overwrite = false) {
    return this.request<S3StorageOperationResultDto>(`/s3-storages/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      body: JSON.stringify({ fromPath, toPath, overwrite }),
    });
  }

  async getS3StorageTextFile(id: string, path: string) {
    return this.request<S3StorageTextFileDto>(`/s3-storages/${encodeURIComponent(id)}/text?path=${encodeURIComponent(path)}`);
  }

  async saveS3StorageTextFile(id: string, path: string, content: string, overwrite = true) {
    return this.request<S3StorageOperationResultDto>(`/s3-storages/${encodeURIComponent(id)}/text`, {
      method: 'PUT',
      body: JSON.stringify({ path, content, overwrite }),
    });
  }

  async uploadCaseDocumentToYandexDisk(documentId: number, overwrite?: boolean) {
    const query = overwrite === undefined ? '' : `?overwrite=${overwrite}`;
    return this.request<YandexDiskOperationResultDto>(`/yandex-disk/crm/case-documents/${documentId}/upload${query}`, {
      method: 'POST',
    });
  }

  async uploadTaskJournalFileToYandexDisk(taskId: number, fileId: number, overwrite?: boolean) {
    const query = overwrite === undefined ? '' : `?overwrite=${overwrite}`;
    return this.request<YandexDiskOperationResultDto>(`/yandex-disk/crm/tasks/${taskId}/files/${fileId}/upload${query}`, {
      method: 'POST',
    });
  }

  // ===== Acts =====
  async getActs(params: ActsQueryParams = {}, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      ...actsSelection(params),
      sortBy: params.sortBy,
      sortDir: params.sortDir,
      includeLineItems: params.includeLineItems,
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 20,
    });
    return this.request<PagedResult<Act>>(`/acts${q}`, { signal: options?.signal });
  }

  async getActsSummary(params: ActsSummaryParams = {}, options?: { signal?: AbortSignal }) {
    const q = buildQuery(actsSelection(params));
    return this.request<ActsSummary>(`/acts/summary${q}`, { signal: options?.signal });
  }

  async exportActsCsv(params: ActsExportParams, { signal }: { signal: AbortSignal }): Promise<{ blob: Blob; fileName: string }> {
    signal.throwIfAborted();
    const session = captureAuthSessionIdentity();
    const current = () => {
      signal.throwIfAborted();
      assertAuthSessionIdentity(session);
    };
    const pageChanged = 'Состав страницы изменился. Обновите журнал и повторите выгрузку.';
    const unavailable = 'Не удалось выгрузить акты. Повторите попытку позже.';
    const empty = 'По выбранным условиям нет актов для выгрузки.';
    if (params.scope === 'page' && !params.pageIds?.trim()) throw new ApiHttpFailure(409, pageChanged);
    const q = buildQuery({
      ...actsSelection(params),
      sortBy: params.sortBy,
      sortDir: params.sortDir,
      scope: params.scope,
      ...(params.scope === 'page' ? { page: params.page ?? 1, pageSize: params.pageSize ?? 20, pageIds: params.pageIds } : {}),
    });
    try {
      const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(`${API_BASE_URL}/acts/export.csv${q}`, {
        method: 'GET', signal, cache: 'no-store', redirect: 'error', headers: { Accept: 'text/csv' },
      });
      current();
      const { status } = response;
      if (status === 401 && !sessionRefreshed) notifyAuthSessionExpired();
      if (status !== 200) {
        const messages: Record<number, string> = {
          204: empty,
          400: 'Проверьте фильтры. За один раз можно выгрузить не более 5000 актов.',
          401: AUTH_SESSION_EXPIRED_MESSAGE,
          403: 'Недостаточно прав для выгрузки актов.',
          409: pageChanged,
        };
        throw new ApiHttpFailure(status, messages[status] ?? unavailable);
      }
      const invalid = 'Сервер не вернул корректный файл CSV. Повторите выгрузку.';
      if (!/^text\/csv\s*;\s*charset\s*=\s*(?:utf-8|"utf-8")$/i.test(response.headers.get('content-type')?.trim() ?? '')) {
        throw new ApiHttpFailure(status, invalid);
      }
      const blob = await response.blob();
      current();
      const prefix = (await blob.slice(0, 512).text()).trimStart();
      current();
      if (!prefix || prefix.startsWith('<')) throw new ApiHttpFailure(status, invalid);
      const name = parseContentDispositionFileName(response.headers.get('content-disposition'));
      const fileName = name && /^acts-[a-z0-9_-]{1,96}\.csv$/i.test(name) ? name : 'acts-export.csv';
      return { blob, fileName };
    } catch (error) {
      if (error instanceof ApiHttpFailure || error instanceof AuthSessionChangedError) throw error;
      current();
      throw new ApiHttpFailure(0, unavailable);
    }
  }

  async getActResponsibles(options?: { signal?: AbortSignal }) {
    return this.request<ActResponsible[]>('/acts/responsibles', { signal: options?.signal, cache: 'no-store' });
  }

  async getAct(id: number) {
    return this.request<Act>(`/acts/${id}`);
  }

  async getActDocumentTemplateSettings() {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/acts/document-template-settings');
  }

  async updateActDocumentTemplateSettings(payload: Pick<InvoiceDocumentTemplateSettingsDto, 'activeTemplateKey' | 'templates' | 'printWithSignatureAndSealByDefault' | 'includeWorkOrderReference'>) {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/acts/document-template-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getActDocumentTemplateHistory() {
    return this.request<DocumentTemplateVersionDto[]>('/acts/document-template-settings/history');
  }

  async getActDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/acts/document-template-settings/history/${versionId}`);
  }

  async restoreActDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/acts/document-template-settings/history/${versionId}/restore`, {
      method: 'POST',
    });
  }

  async createAct(payload: ActInput, options?: ActCreateOptions) {
    return createActGuarded(payload, options, {
      commit: (command, key) => this.request<Act>('/acts', {
        method: 'POST', body: JSON.stringify(command), headers: { 'X-Upload-Key': key }, expectedStatus: 201, actCreateKey: key,
      }),
      lookup: (key) => this.getActCreateAttempt(key),
    });
  }

  async getActCreateAttempt(key: string) {
    return this.request<Act>(`/acts/create-attempts/${encodeURIComponent(key)}`, { cache: 'no-store', expectedStatus: 200 });
  }

  async getActNextNumber(date: string) {
    return this.request<{ year: number; nextNumber: string }>(`/acts/next-number?date=${encodeURIComponent(date)}`, { cache: 'no-store', expectedStatus: 200 });
  }

  async updateAct(id: number, payload: ActInput) {
    return this.request<Act>(`/acts/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  }

  async createActCorrection(id: number, reason?: string | null) {
    return this.request<Act>(`/acts/${id}/correction`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() ? reason.trim() : null }),
    });
  }

  async sendActToSigning(id: number) {
    return this.request<Act>(`/acts/${id}/send-to-signing`, { method: 'POST' });
  }

  async markActSigned(id: number) {
    return this.request<Act>(`/acts/${id}/mark-signed`, { method: 'POST' });
  }

  async markActNotSigned(id: number) {
    return this.request<Act>(`/acts/${id}/mark-not-signed`, { method: 'POST' });
  }

  async updateActWorkflowStatus(id: number, status: ActWorkflowStatus, reason?: string | null, expectedUpdatedAt?: string | null) {
    return this.request<Act>(`/acts/${id}/workflow-status`, {
      method: 'POST',
      body: JSON.stringify({ status, reason, expectedUpdatedAt }),
    });
  }

  async cancelAct(id: number, reason: string) {
    return this.request<Act>(`/acts/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async deleteAct(id: number) {
    return this.request<void>(`/acts/${id}`, { method: 'DELETE' });
  }

  // ===== Contracts =====
  async getContracts(params?: {
    from?: string;
    to?: string;
    clientId?: number;
    legalEntityId?: number;
    invoiceId?: number;
    actId?: number;
    paymentId?: number;
    status?: ContractStatus;
    search?: string;
    sortBy?: ContractsSortKey;
    sortDir?: SortDir;
    page?: number;
    pageSize?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
    });
    return this.request<PagedResult<Contract>>(`/contracts${q}`, { signal: options?.signal });
  }

  async getContract(id: number, options?: Pick<RequestInit, 'cache'>) {
    return this.request<Contract>(`/contracts/${id}`, options);
  }

  async getNextContractNumber(date: string, excludeId?: number) {
    const q = buildQuery({ date, excludeId });
    return this.request<NextContractNumberDto>(`/contracts/next-number${q}`);
  }

  async getContractNumberingSettings() {
    return this.request<ContractNumberingSettingsDto>('/contracts/numbering-settings');
  }

  async updateContractNumberingSettings(payload: ContractNumberingSettingsDto) {
    return this.request<ContractNumberingSettingsDto>('/contracts/numbering-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getContractRulesSettings() {
    return this.request<ContractRulesSettingsDto>('/contracts/rules-settings');
  }

  async updateContractRulesSettings(payload: ContractRulesSettingsDto) {
    return this.request<ContractRulesSettingsDto>('/contracts/rules-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getContractDocumentTemplateSettings() {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/contracts/document-template-settings');
  }

  async updateContractDocumentTemplateSettings(payload: Pick<InvoiceDocumentTemplateSettingsDto, 'activeTemplateKey' | 'templates' | 'printWithSignatureAndSealByDefault' | 'includeWorkOrderReference'>) {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/contracts/document-template-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getContractDocumentTemplateHistory() {
    return this.request<DocumentTemplateVersionDto[]>('/contracts/document-template-settings/history');
  }

  async getContractDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/contracts/document-template-settings/history/${versionId}`);
  }

  async restoreContractDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/contracts/document-template-settings/history/${versionId}/restore`, {
      method: 'POST',
    });
  }

  async createContract(payload: ContractInput) {
    return this.request<Contract>('/contracts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateContract(id: number, payload: ContractInput) {
    const path = payload.clientCardBaseline ? `/contracts/${id}/client-card` : `/contracts/${id}`;
    return this.request<Contract>(path, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async sendContractToSigning(id: number) {
    return this.request<Contract>(`/contracts/${id}/send-to-signing`, { method: 'POST' });
  }

  async markContractConcluded(id: number) {
    return this.request<Contract>(`/contracts/${id}/mark-concluded`, { method: 'POST' });
  }

  async markContractNotSigned(id: number) {
    return this.request<Contract>(`/contracts/${id}/mark-not-signed`, { method: 'POST' });
  }

  async getContractTerminationCheck(id: number, signal?: AbortSignal) {
    return this.request<ContractTerminationCheck>(`/contracts/${id}/termination-check`, { signal, cache: 'no-store' });
  }

  async getContractTerminationWork(id: number, draftId: string, draftVersion: string, signal: AbortSignal) {
    return this.request<ContractTerminationWorkReview>(
      `/contracts/${id}/termination-work${buildQuery({ draftId, draftVersion })}`, { signal, cache: 'no-store' },
    );
  }

  async calculateContractTerminationWork(id: number, input: ContractTerminationWorkCalculation, signal: AbortSignal) {
    return this.request<{ result: ContractTerminationWorkResult; resultVersion: string; draftVersion?: string | null }>(
      `/contracts/${id}/termination-work`, { method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store' },
    );
  }

  async createContractTerminationServiceAct(id: number, draftId: string, draftVersion: string, version: string, signal: AbortSignal) {
    return this.request<ContractTerminationServiceAct>(`/contracts/${id}/termination-service-act`, {
      method: 'POST', body: JSON.stringify({ draftId, draftVersion, version }), signal, cache: 'no-store',
    });
  }

  async recordContractTerminationWorkDispute(id: number, input: { draftId: string; draftVersion: string; caseId: number;
    action: ContractTerminationWorkDisputeAction; details: string }, signal: AbortSignal) {
    return this.request<ContractTerminationWorkDisputeMutation>('/contracts/' + id + '/termination-work/dispute', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async sendContractTerminationWorkDetails(id: number, input: { draftId: string; draftVersion: string; caseId: number;
    disputeId: string; version: string }, signal: AbortSignal) {
    return this.request<ContractTerminationWorkDisputeMutation>('/contracts/' + id + '/termination-work/dispute/send-details', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async resolveContractTerminationWorkDispute(id: number, input: { draftId: string; draftVersion: string;
    disputeId: string; documentId: number; documentVersion: number; note: string; confirmed: boolean }, signal: AbortSignal) {
    return this.request<ContractTerminationWorkDisputeMutation>('/contracts/' + id + '/termination-work/dispute/resolve', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async getContractTerminationDebt(id: number, draftId: string, draftVersion: string, signal: AbortSignal) {
    const query = buildQuery({ draftId, draftVersion });
    return this.request<ContractTerminationDebt>('/contracts/' + id + '/termination-debt' + query, { signal, cache: 'no-store' });
  }

  async keepContractTerminationDebt(id: number, input: { draftId: string; draftVersion: string; reconciliationVersionId: string;
    signatureExceptionId?: string | null; version: string }, signal: AbortSignal) {
    return this.request<ContractTerminationDebt>('/contracts/' + id + '/termination-debt/keep', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async createContractTerminationRemainderInvoice(id: number, input: {
    draftId: string; draftVersion: string; reconciliationVersionId: string; signatureExceptionId?: string | null;
    version: string; dueDate: string;
  }, signal: AbortSignal) {
    return this.request<ContractTerminationRemainderInvoice>('/contracts/' + id + '/termination-debt/remainder-invoice', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async replaceContractTerminationSchedule(id: number, input: {
    draftId: string; draftVersion: string; reconciliationVersionId: string; signatureExceptionId?: string | null;
    version: string; dueDate: string;
  }, signal: AbortSignal) {
    return this.request<ContractTerminationScheduleReceipt>('/contracts/' + id + '/termination-debt/replace-schedule', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async getContractTerminationRefund(id: number, signal: AbortSignal, options?: { splitRefundAmount: number; targetSearch: string }) {
    const params = options ? '?' + new URLSearchParams({
      splitRefundAmount: String(options.splitRefundAmount), targetSearch: options.targetSearch,
    }) : '';
    return this.request<import('../types').ContractTerminationRefund>('/contracts/' + id + '/termination-refund' + params, {
      signal, cache: 'no-store',
    });
  }

  async requestRefundDetails(id: number, version: string, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationRefundDetails>('/contracts/' + id + '/termination-refund/details', {
      method: 'POST', body: JSON.stringify({ version }), signal, cache: 'no-store',
    });
  }

  async confirmRefundDetails(id: number, input: { version: string; taskId: number; documentId: number; documentVersion: number }, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationRefundDetails>('/contracts/' + id + '/termination-refund/details/confirm', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async requestContractTerminationRefund(id: number, input: import('../types').RequestContractTerminationRefund, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationRefundReceipt>('/contracts/' + id + '/termination-refund', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async recordContractTerminationRefundOrder(id: number, input: { taskId: number; number: string; orderDate: string }, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationRefundOrder>('/contracts/' + id + '/termination-refund/payment-order', {
      method: 'POST', body: JSON.stringify(input), signal,
    });
  }

  async downloadContractTerminationRefundReconciliation(id: number, signal: AbortSignal) {
    return this.downloadContractTerminationDispositionReconciliation(id, 'termination-refund', signal);
  }

  async getContractTerminationFinalActEmailPreview(id: number, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationFinalActEmail>(
      '/contracts/' + id + '/termination-final-act/email-preview', { signal, cache: 'no-store' });
  }

  async sendContractTerminationFinalActEmail(id: number, confirmation: string, attemptId: string, signal: AbortSignal) {
    return this.request<import('../types').ClientReconciliationEmailDelivery>(
      '/contracts/' + id + '/termination-final-act/email', {
        method: 'POST', body: JSON.stringify({ confirmation, attemptId }), signal, cache: 'no-store',
      });
  }

  async getContractTerminationFinalActSignature(id: number, signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationFinalActSignature>(
      '/contracts/' + id + '/termination-final-act/signature', { signal, cache: 'no-store' });
  }

  async getContractTerminationFinalActSignatureCases(id: number, reviewVersion: string, search: string, page: number, signal: AbortSignal) {
    return this.request<{ items: import('../types').ContractTerminationCase[]; hasMore: boolean }>(
      '/contracts/' + id + '/termination-final-act/signature-cases' + buildQuery({ reviewVersion, search, page }),
      { signal, cache: 'no-store' });
  }

  async recordContractTerminationFinalActSignature(id: number, reviewVersion: string, proof: import('../types').ContractTerminationConfirmation) {
    return this.request<import('../types').ContractTerminationFinalActSignature>('/contracts/' + id + '/termination-final-act/signature', {
      method: 'POST', cache: 'no-store', body: JSON.stringify({
        reviewVersion, caseId: proof.caseId, documentId: proof.id, documentVersion: proof.version, confirmedSigned: true,
      }),
    });
  }

  async getContractTerminationBalanceCredit(id: number, signal: AbortSignal, targetSearch?: string) {
    const params = targetSearch === undefined ? '' : '?' + new URLSearchParams({ offsetTargets: 'true', targetSearch });
    return this.request<import('../types').ContractTerminationBalanceCredit>('/contracts/' + id + '/termination-balance-credit' + params, {
      signal, cache: 'no-store',
    });
  }

  async prepareContractTerminationBalanceCredit(id: number, input: import('../types').RequestContractTerminationBalanceCredit,
    signal: AbortSignal) {
    return this.request<import('../types').ContractTerminationBalanceCreditReceipt>('/contracts/' + id + '/termination-balance-credit', {
      method: 'POST', body: JSON.stringify(input), signal, cache: 'no-store',
    });
  }

  async downloadContractTerminationBalanceCreditReconciliation(id: number, signal: AbortSignal) {
    return this.downloadContractTerminationDispositionReconciliation(id, 'termination-balance-credit', signal);
  }

  private async downloadContractTerminationDispositionReconciliation(id: number,
    path: 'termination-refund' | 'termination-balance-credit', signal: AbortSignal) {
    const token = getAuthToken();
    const response = await fetch(API_BASE_URL + '/contracts/' + id + '/' + path + '/reconciliation.pdf',
      { cache: 'no-store', signal, headers: token ? { Authorization: 'Bearer ' + token } : undefined });
    if (!response.ok) throw new Error(await extractResponseErrorMessage(response) || 'HTTP ' + response.status);
    return response.blob();
  }

  async getContractTerminationReconciliationReadiness(
    id: number, draftId: string, draftVersion: string, date: string, signal: AbortSignal,
  ) {
    return this.request<{ versionId: string; signatureExceptionId?: string | null; installmentDebtConfirmed?: boolean }>(
      `/contracts/${id}/termination-reconciliation/readiness${buildQuery({ draftId, draftVersion, date })}`,
      { signal, cache: 'no-store' },
    );
  }

  async getContractTerminationReconciliationSignatureException(id: number, draftId: string, versionId: string, signal?: AbortSignal) {
    return this.request<ContractTerminationReconciliationSignatureException>(
      `/contracts/${id}/termination-reconciliation/versions/${versionId}/signature-exception${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async approveContractTerminationReconciliationSignatureException(id: number, versionId: string, input: {
    draftId: string; draftVersion: string; caseId: number; documentId: number; documentVersion: number; confirmedNoReply: boolean;
  }) {
    return this.request<ContractTerminationReconciliationSignatureException>(
      `/contracts/${id}/termination-reconciliation/versions/${versionId}/signature-exception`,
      { method: 'POST', body: JSON.stringify(input), cache: 'no-store' },
    );
  }

  async getContractTerminationReconciliation(id: number, date: string, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliation>(
      `/contracts/${id}/termination-reconciliation/preview${buildQuery({ date })}`, { signal, cache: 'no-store' },
    );
  }

  async getContractTerminationReconciliationVersions(id: number, draftId: string, page: number, signal: AbortSignal) {
    return this.request<{ items: ContractTerminationReconciliationVersion[]; hasMore: boolean }>(
      `/contracts/${id}/termination-reconciliation/versions${buildQuery({ draftId, page })}`, { signal, cache: 'no-store' },
    );
  }

  async getContractTerminationReconciliationVersionSnapshot(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliation>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/snapshot${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async saveContractTerminationReconciliationVersion(id: number, input: {
    draftId: string; draftVersion: string; date: string; reviewVersion: string;
  }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationVersion>(`/contracts/${id}/termination-reconciliation/versions`, {
      method: 'POST', body: JSON.stringify({ ...input, reviewed: true }), signal,
    });
  }

  async downloadContractTerminationReconciliationVersion(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    const token = getAuthToken();
    const response = await fetch(
      `${API_BASE_URL}/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/pdf${buildQuery({ draftId })}`,
      { cache: 'no-store', signal, headers: token ? { Authorization: `Bearer ${token}` } : undefined },
    );
    if (!response.ok) throw new Error(await extractResponseErrorMessage(response) || `HTTP ${response.status}`);
    return response.blob();
  }

  async getContractTerminationReconciliationEmailPreview(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<import('../types').ClientReconciliationEmailPreview>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/email-preview${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async sendContractTerminationReconciliationEmail(id: number, versionId: string, input: {
    draftId: string; draftVersion: string; attemptId: string; recipient: string; previousAttemptId?: string | null;
  }, signal: AbortSignal) {
    return this.request<import('../types').ClientReconciliationEmailDelivery>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/email`,
      { method: 'POST', body: JSON.stringify(input), signal },
    );
  }

  async getContractTerminationReconciliationSignatureCases(id: number, draftId: string, versionId: string,
    search: string, page: number, signal: AbortSignal) {
    return this.request<{ items: ContractTerminationCase[]; hasMore: boolean }>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/signature-cases${buildQuery({ draftId, search, page })}`,
      { signal, cache: 'no-store' },
    );
  }

  async recordContractTerminationReconciliationSignature(id: number, versionId: string, input: {
    draftId: string; draftVersion: string; caseId: number; documentId: number; documentVersion: number;
  }) {
    return this.request<{ recordedAtUtc: string }>(`/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/signature`, {
      method: 'POST', body: JSON.stringify({ ...input, confirmedSigned: true }),
    });
  }

  async getContractTerminationReconciliationSignature(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<ContractTerminationConfirmation>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/signature${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async recordContractTerminationReconciliationObjection(id: number, versionId: string,
    input: { draftId: string; draftVersion: string; details: string; disputedAmount?: number }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationObjection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection`,
      { method: 'POST', body: JSON.stringify(input), signal },
    );
  }

  async recordContractTerminationReconciliationDisputeProtocol(id: number, versionId: string,
    input: ContractTerminationDisputeProtocolInput & { draftId: string; draftVersion: string }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationObjection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/protocol`,
      { method: 'POST', body: JSON.stringify({ ...input, confirmed: true }), signal },
    );
  }

  async getContractTerminationReconciliationDisputeProtocol(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationDisputeFiles>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/protocol${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async escalateContractTerminationReconciliationObjection(id: number, versionId: string,
    input: { draftId: string; draftVersion: string }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationObjection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/escalate`,
      { method: 'POST', body: JSON.stringify(input), signal },
    );
  }

  async getContractTerminationReconciliationRejection(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationRejection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/rejection${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async rejectContractTerminationReconciliationObjection(id: number, versionId: string,
    input: { draftId: string; draftVersion: string; reason: string }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationRejection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/rejection`,
      { method: 'POST', body: JSON.stringify(input), signal },
    );
  }

  async getContractTerminationReconciliationAcceptance(id: number, draftId: string, versionId: string, signal: AbortSignal) {
    return this.request<{ current: ContractTerminationReconciliationAcceptance | null }>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/acceptance${buildQuery({ draftId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async requestContractTerminationReconciliationAcceptance(id: number, versionId: string,
    input: { draftId: string; draftVersion: string; previousId: string | null; reason: string }) {
    return this.request<ContractTerminationReconciliationAcceptance>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/acceptance`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  async decideContractTerminationReconciliationAcceptance(id: number, versionId: string,
    input: { draftId: string; draftVersion: string; acceptanceId: string; approve: boolean; comment?: string }) {
    return this.request<ContractTerminationReconciliationAcceptance>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/acceptance/decision`,
      { method: 'POST', body: JSON.stringify(input) },
    );
  }

  async resolveContractTerminationReconciliationObjection(id: number, versionId: string,
    input: { draftId: string; draftVersion: string }, signal: AbortSignal) {
    return this.request<ContractTerminationReconciliationObjection>(
      `/contracts/${id}/termination-reconciliation/versions/${encodeURIComponent(versionId)}/objection/resolve`,
      { method: 'POST', body: JSON.stringify({ ...input, confirmed: true }), signal },
    );
  }

  async updateContractStatus(id: number, status: ContractStatus, reason?: string | null) {
    return this.request<Contract>(`/contracts/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, reason }),
    });
  }

  async getContractTerminationCases(id: number, search: string, page: number, signal: AbortSignal,
    workDispute?: { linkedForWorkDispute: boolean; workDisputeCaseId?: number }) {
    const query = buildQuery({ search, page, ...workDispute });
    return this.request<{ items: ContractTerminationCase[]; hasMore: boolean }>(`/contracts/${id}/termination-cases${query}`,
      { signal, cache: 'no-store' });
  }

  async getContractTerminationConfirmationPreview(id: number, caseId: number, date: string, signal: AbortSignal) {
    const query = buildQuery({ caseId, date });
    return this.request<ContractTerminationConfirmationPreview>(`/contracts/${id}/termination-confirmation/preview${query}`,
      { signal, cache: 'no-store' });
  }

  async requestContractTerminationConfirmation(
    id: number,
    input: {
      caseId: number; draftId?: string; draftVersion?: string; terminationDate: string; previewVersion: string;
      reviewedVersion: string; terms: string; reason: string; financialTerms: string;
    },
    signal: AbortSignal,
  ) {
    return this.request<ContractTerminationConfirmationRequest>(`/contracts/${id}/termination-confirmation/request`, {
      method: 'POST', body: JSON.stringify(input), signal,
    });
  }

  async saveContractTerminationDraft(
    id: number,
    input: {
      terminationDate: string | null; terms: string; reason: string; financialTerms: string;
      reviewedVersion: string; draftId?: string; draftVersion?: string;
      confirmationDocumentId?: number; clearConfirmation?: boolean;
      installmentDecisions?: ContractTerminationInstallmentDecision[];
    },
    signal: AbortSignal,
  ) {
    return this.request<SavedContractTerminationDraft>(`/contracts/${id}/termination-draft`, {
      method: 'PUT',
      body: JSON.stringify(input),
      signal,
    });
  }

  async terminateContract(
    id: number,
    terminationDate: string,
    terms: string,
    reason: string | null,
    financialTerms: string | null,
    expectedVersion: string,
    draft: Pick<SavedContractTerminationDraft, 'id' | 'version'>,
    confirmationDocumentId: number,
    reconciliationVersionId: string,
    signatureExceptionId?: string,
  ) {
    return this.request<Contract>(`/contracts/${id}/terminate`, {
      method: 'POST',
      body: JSON.stringify({
        terminationDate, terms, reason, financialTerms, expectedVersion, draftId: draft.id, draftVersion: draft.version,
        confirmationDocumentId, reconciliationVersionId, signatureExceptionId,
      }),
    });
  }

  async changeContractTerminationInstallmentSuspension(
    id: number,
    paymentId: number,
    input: { suspended: boolean; suspensionId?: string; draftId?: string; draftVersion?: string; reviewedVersion: string },
    signal: AbortSignal,
  ) {
    return this.request<ContractTerminationScheduleState>(`/contracts/${id}/termination-installments/${paymentId}/suspension`, {
      method: 'PUT', body: JSON.stringify(input), signal,
    });
  }

  async getContractTerminationSettlementPreview(id: number, paymentId: number, reviewedVersion: string, signal: AbortSignal) {
    return this.request<ContractTerminationSettlementPreview>(`/contracts/${id}/termination-invoices/${paymentId}/settlement-preview`, {
      method: 'POST', body: JSON.stringify({ reviewedVersion }), signal,
    });
  }

  async postContractTerminationReversal(id: number, paymentId: number, postingVersion: string, signal: AbortSignal) {
    return this.request<InvoiceAccrualReversal>(`/contracts/${id}/termination-invoices/${paymentId}/reversal`, {
      method: 'POST', body: JSON.stringify({ postingVersion, noExternalClosingDocuments: true }), signal,
    });
  }

  async cancelContract(id: number, reason: string) {
    return this.request<Contract>(`/contracts/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async downloadContractDocument(
    id: number,
    format: 'word' | 'pdf' | 'html' = 'word',
    options?: Partial<DocumentImagePrintOptions> & { signal?: AbortSignal },
  ) {
    const token = getAuthToken();
    const query = buildQuery({ format, includeLogo: options?.includeLogo, includeSeal: options?.includeSeal, includeSignature: options?.includeSignature });
    const response = await fetch(`${API_BASE_URL}/contracts/${id}/document${query}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      ...(options?.signal ? { signal: options.signal } : {}),
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async uploadContractDocumentToYandexDisk(id: number, format: 'word' | 'pdf' = 'pdf', overwrite?: boolean) {
    const query = buildQuery({ format, overwrite });
    return this.request<YandexDiskOperationResultDto>(`/contracts/${id}/yandex-disk${query}`, {
      method: 'POST',
    });
  }

  async downloadContractTerminationAgreement(id: number, format: 'word' | 'pdf' | 'html' = 'word') {
    const token = getAuthToken();
    const query = buildQuery({ format });
    const response = await fetch(`${API_BASE_URL}/contracts/${id}/termination-agreement${query}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async downloadContractTerminationPackage(id: number, draft?: Pick<SavedContractTerminationDraft, 'id' | 'version'>, signal?: AbortSignal) {
    const token = getAuthToken();
    const query = draft ? buildQuery({ draftId: draft.id, draftVersion: draft.version }) : '';
    const response = await fetch(`${API_BASE_URL}/contracts/${id}/termination-package${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      cache: 'no-store',
      signal,
    });
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }
    if (response.headers.get('content-type')?.split(';')[0] !== 'application/zip')
      throw new Error('CRM не вернула архив документов.');
    return response.blob();
  }

  async sendContractByEmail(
    id: number,
    payload?: { email?: string; subject?: string; message?: string; format?: 'word' | 'pdf' },
  ) {
    return this.request<{ sent: boolean; recipient: string; fileName: string; format: string }>(
      `/contracts/${id}/send-email`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  async deleteContract(id: number) {
    return this.request<void>(`/contracts/${id}`, { method: 'DELETE' });
  }

  // ===== User settings =====
  async getUserSetting(key: string, options?: { signal?: AbortSignal }): Promise<UserSettingDto | null> {
    options?.signal?.throwIfAborted();
    try {
      return await this.request<UserSettingDto | undefined>(`/user-settings/${encodeURIComponent(key)}`, { signal: options?.signal, cache: 'no-store' }) ?? null;
    } catch (error) {
      if (error instanceof ApiHttpFailure && error.status === 404) {
        return null;
      }

      throw error;
    }
  }

  async upsertUserSetting(key: string, value: string, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<UserSettingDto>(`/user-settings/${encodeURIComponent(key)}`, {
      method: 'PUT',
      signal: options?.signal,
      body: JSON.stringify({ value }),
    });
  }

  async initializeUserSetting(key: string, value: string, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    // No fallback to the legacy PUT: older servers must reject initialization safely.
    return this.request<UserSettingDto>(`/user-settings/${encodeURIComponent(key)}/initialize`, {
      method: 'PUT', signal: options?.signal, body: JSON.stringify({ value }),
    });
  }

  async getUserSettingForUser(userId: number, key: string): Promise<UserSettingDto | null> {
    return this.request<UserSettingDto>(`/user-settings/users/${userId}/${encodeURIComponent(key)}`);
  }

  async upsertUserSettingForUser(userId: number, key: string, value: string) {
    return this.request<UserSettingDto>(`/user-settings/users/${userId}/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    });
  }

  async getNavigationSettings() {
    return this.request<NavigationSettingsDto>('/navigation-settings');
  }

  async updateNavigationSettings(order: string[], labels: Record<string, string>, groups: NavigationGroupDto[]) {
    return this.request<NavigationSettingsDto>('/navigation-settings', {
      method: 'PUT',
      body: JSON.stringify({ order, labels, groups }),
    });
  }

  async getAppearanceSettings() {
    return this.request<AppearanceSettingsDto>('/appearance-settings');
  }

  async updateAppearanceSettings(themeKey: string) {
    return this.request<AppearanceSettingsDto>('/appearance-settings', {
      method: 'PUT',
      body: JSON.stringify({ themeKey }),
    });
  }

  // ===== Notifications =====
  async getNotificationSettings(options?: { signal?: AbortSignal }) {
    return this.request<NotificationSettingsDto>('/notifications/settings', options);
  }

  async getContractExpirationRecipientSettings() {
    return this.request<ContractExpirationRecipientSettingsDto>('/notifications/contract-expiration', { cache: 'no-store' });
  }

  async updateContractExpirationRecipientSettings(payload: UpdateContractExpirationRecipientSettingsRequest) {
    return this.request<ContractExpirationRecipientSettingsDto>('/notifications/contract-expiration', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getContractExpirationRecipientOptions(params: {
    kind: ContractExpirationRecipientOptionKind;
    search?: string;
    page?: number;
    pageSize?: number;
  }, options?: { signal?: AbortSignal }) {
    const query = buildQuery({
      kind: params.kind,
      search: params.search?.trim() || undefined,
      page: Math.max(1, Math.trunc(params.page ?? 1)),
      pageSize: Math.max(1, Math.min(100, Math.trunc(params.pageSize ?? 50))),
    });
    return this.request<ContractExpirationRecipientOptionsDto>(`/notifications/contract-expiration/options${query}`, {
      cache: 'no-store',
      signal: options?.signal,
    });
  }

  async getNotificationChannels(options?: { signal?: AbortSignal }) {
    return this.request<NotificationChannelDto[]>('/notifications/channels', options);
  }

  async updateEmailNotificationSettings(payload: UpdateEmailNotificationSettingsRequest) {
    return this.request<NotificationSettingsDto>('/notifications/settings/email', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateSmsNotificationSettings(payload: UpdateSmsNotificationSettingsRequest) {
    return this.request<NotificationSettingsDto>('/notifications/settings/sms', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateMaxNotificationSettings(payload: UpdateMaxNotificationSettingsRequest) {
    return this.request<NotificationSettingsDto>('/notifications/settings/max', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getMaxOutboxMessages(take = 20) {
    return this.request<MaxOutboxMessageDto[]>(`/max/messages?take=${Math.max(1, Math.min(100, take))}`);
  }

  async getEmployeeMaxLinkStatus() {
    return this.request<MaxEmployeeLinkStatus>('/max/link', { cache: 'no-store' });
  }

  async createEmployeeMaxLink() {
    return this.request<MaxEmployeeLink>('/max/link', { method: 'POST', cache: 'no-store' });
  }

  async deleteEmployeeMaxLink() {
    return this.request<void>('/max/link', { method: 'DELETE', cache: 'no-store' });
  }

  async retryMaxOutboxMessage(publicId: string) {
    return this.request<void>(`/max/messages/${encodeURIComponent(publicId)}/retry`, { method: 'POST' });
  }

  async getNotificationTemplates() {
    return this.request<NotificationTemplateDto[]>('/notifications/templates');
  }

  async updateNotificationTemplate(key: string, payload: UpdateNotificationTemplateRequest) {
    return this.request<NotificationTemplateDto>(`/notifications/templates/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async resetNotificationTemplate(key: string) {
    return this.request<NotificationTemplateDto>(`/notifications/templates/${encodeURIComponent(key)}/reset`, {
      method: 'POST',
    });
  }

  async getNotificationRolePreferences() {
    return this.request<NotificationRolePreferencesDto>('/notifications/role-preferences');
  }

  async updateNotificationRolePreferences(roleId: number, payload: UserNotificationPreferenceDto) {
    return this.request<NotificationRolePreferenceDto>(`/notifications/role-preferences/${roleId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createNotificationSender(payload: UpsertNotificationSenderRequest) {
    return this.request<NotificationSettingsDto>('/notifications/senders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateNotificationSender(id: number, payload: UpsertNotificationSenderRequest) {
    return this.request<NotificationSettingsDto>(`/notifications/senders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteNotificationSender(id: number) {
    return this.request<void>(`/notifications/senders/${id}`, {
      method: 'DELETE',
    });
  }

  async syncTelegramNotificationWebhook(id: number) {
    return this.request<TelegramWebhookSyncResultDto>(`/notifications/senders/${id}/telegram/webhook/sync`, {
      method: 'POST',
    });
  }

  async deleteTelegramNotificationWebhook(id: number) {
    return this.request<TelegramWebhookSyncResultDto>(`/notifications/senders/${id}/telegram/webhook`, {
      method: 'DELETE',
    });
  }

  async syncTelegramBotProfile(id: number) {
    return this.request<TelegramBotProfileSyncResultDto>(`/notifications/senders/${id}/telegram/profile/sync`, {
      method: 'POST',
    });
  }

  async applyTelegramBotProfile(
    id: number,
    payload: {
      name?: string | null;
      description?: string | null;
      shortDescription?: string | null;
      commands?: TelegramBotCommandDto[] | null;
    },
  ) {
    return this.request<TelegramBotProfileSyncResultDto>(`/notifications/senders/${id}/telegram/profile`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getTelegramBotProfilePhotoBlob(id: number) {
    const url = `${API_BASE_URL}/notifications/senders/${id}/telegram/photo`;
    const token = getAuthToken();
    const response = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(`HTTP ${response.status} ${response.statusText} at ${url} ${text ? `- ${text}` : ''}`);
    }

    return response.blob();
  }

  async sendNotificationTest(payload: {
    channel: NotificationChannel;
    senderId?: number | null;
    userId?: number | null;
    email?: string | null;
    telegramChatId?: number | null;
    phoneNumber?: string | null;
    subject?: string | null;
    message?: string | null;
  }, signal?: AbortSignal) {
    return this.request<SendNotificationTestResponseDto>('/notifications/test', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  }

  async getNotificationDeliveries(params?: {
    channel?: string | null;
    status?: string | null;
    page?: number;
    pageSize?: number;
  }, signal?: AbortSignal) {
    const q = buildQuery({
      channel: params?.channel,
      status: params?.status,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
    });
    return this.request<PagedResult<NotificationDeliveryDto>>(`/notifications/deliveries${q}`, { signal });
  }

  async retryNotificationDelivery(id: number) {
    return this.request<NotificationDeliveryDto[]>(`/notifications/deliveries/${id}/retry`, {
      method: 'POST',
    });
  }

  async getDatabaseStatus() {
    return this.request<DatabaseStatusDto>('/database/status');
  }

  async getStorageCapacityHealth() {
    return this.request<StorageCapacityHealthDto>('/storage/health');
  }

  async getStorageCasePublicationQueue(params: { status?: StorageOperationStatus | null; after?: string | null; signal?: AbortSignal } = {}) {
    const query = new URLSearchParams({ limit: '50' });
    if (params.status) query.set('status', params.status);
    if (params.after != null) query.set('after', params.after);
    return this.request<StorageCasePublicationPageDto>(`/storage/operations/case-documents?${query}`, {
      signal: params.signal, cache: 'no-store',
    });
  }

  async retryStorageCasePublication(id: string, signal?: AbortSignal) {
    return this.request<{ id: string; status: 'pending' }>(`/storage/operations/${encodeURIComponent(id)}/retry`, {
      method: 'POST', signal, cache: 'no-store',
    });
  }

  async reconcileStorageStages(params: { apply?: boolean; afterKey?: string | null; limit?: number }) {
    const query = new URLSearchParams({
      apply: String(params.apply ?? false),
      limit: String(params.limit ?? 50),
    });
    if (params.afterKey) query.set('afterKey', params.afterKey);
    return this.request<StorageStageRecoveryReportDto>(`/storage/capacity/stages/reconcile?${query}`, {
      method: 'POST',
    });
  }

  async reconcileStorageStageMarkers(params: { apply?: boolean; afterKey?: string | null; limit?: number }) {
    const query = new URLSearchParams({ apply: String(params.apply ?? false), limit: String(params.limit ?? 50) });
    if (params.afterKey) query.set('afterKey', params.afterKey);
    return this.request<StorageStageWriterMarkerRecoveryReportDto>(`/storage/capacity/stages/markers/reconcile?${query}`, {
      method: 'POST', cache: 'no-store',
    });
  }

  async getDatabaseBackupOverview() {
    return this.request<DatabaseBackupOverviewDto>('/database/backups');
  }

  async getDatabaseBackupCatalog(after?: string, pageSize = 20) {
    const query = new URLSearchParams({ pageSize: String(pageSize) });
    if (after) query.set('after', after);
    return this.request<DatabaseBackupCatalogPageDto>(`/database/backups/catalog?${query.toString()}`);
  }

  async getDatabaseBackupAttempts(after?: string, pageSize = 20) {
    const query = new URLSearchParams({ pageSize: String(pageSize) });
    if (after) query.set('after', after);
    return this.request<DatabaseBackupAttemptPageDto>(`/database/backups/attempts?${query.toString()}`);
  }

  async importDatabaseBackupCatalog(relativePaths: string[], dryRun = true) {
    return this.request<DatabaseBackupCatalogImportResult>('/database/backups/catalog/import', {
      method: 'POST', body: JSON.stringify({ relativePaths, dryRun }),
    });
  }

  async discoverDatabaseBackups(cursor?: string) {
    return this.request<DatabaseBackupDiscoveryPage>('/database/backups/discovery', {
      method: 'POST', body: JSON.stringify({ cursor, pageSize: 20 }),
    });
  }

  async getSystemJobDiagnostics() {
    return this.request<SystemJobDiagnosticsDto>('/system/jobs/diagnostics');
  }

  async runSystemJob(jobKey: string) {
    return this.request<SystemJobManualRunResultDto>(`/system/jobs/${encodeURIComponent(jobKey)}/run`, {
      method: 'POST',
    });
  }

  async updateDatabaseBackupSettings(payload: {
    automaticEnabled: boolean;
    scheduleLocal: string;
    retentionDays: number;
    backupFormat?: string;
    s3UploadEnabled?: boolean;
    s3ConnectionIds?: string[];
    s3PrefixTemplate?: string;
    yandexDiskUploadEnabled?: boolean;
    yandexDiskPrefixTemplate?: string;
  }) {
    return this.request<DatabaseBackupOverviewDto>('/database/backups/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createDatabaseBackup() {
    return this.request<DatabaseBackupCreateResultDto>('/database/backups', {
      method: 'POST',
    });
  }

  async retryDatabaseBackupS3Upload(uploadResultId: string) {
    return this.request<DatabaseBackupOverviewDto>(`/database/backups/s3-uploads/${encodeURIComponent(uploadResultId)}/retry`, {
      method: 'POST',
    });
  }

  async retryDatabaseBackupYandexDiskUpload(uploadResultId: string) {
    return this.request<DatabaseBackupOverviewDto>(`/database/backups/yandex-disk-uploads/${encodeURIComponent(uploadResultId)}/retry`, {
      method: 'POST',
    });
  }

  async deleteDatabaseBackup(relativePath: string) {
    return this.request<DatabaseBackupDeleteResultDto>(`/database/backups/file?relativePath=${encodeURIComponent(relativePath)}`, {
      method: 'DELETE',
    });
  }

  async deleteAllDatabaseBackups() {
    return this.request<DatabaseBackupDeleteResultDto>('/database/backups/all', {
      method: 'DELETE',
    });
  }

  async downloadDatabaseBackup(relativePath: string) {
    const token = getAuthToken();
    const response = await fetch(
      `${API_BASE_URL}/database/backups/download?relativePath=${encodeURIComponent(relativePath)}`,
      {
        method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      },
    );

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(`HTTP ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')),
    };
  }

  async verifyDatabaseBackup(relativePath: string) {
    return this.request<DatabaseBackupVerificationResultDto>(
      `/database/backups/verify?relativePath=${encodeURIComponent(relativePath)}`,
    );
  }

  async runDatabaseRestoreDrill(relativePath: string) {
    return this.request<DatabaseRestoreDrillReportDto>('/database/backups/restore-drill', {
      method: 'POST',
      body: JSON.stringify({ relativePath, executePostgreSql: false }),
    });
  }

  async importSqliteDatabase(file: File) {
    const payload = new FormData();
    payload.append('file', file);
    return this.request<DatabaseImportResultDto>('/database/import/sqlite', {
      method: 'POST',
      body: payload,
    });
  }

  async previewSpreadsheetImport(files: File[]) {
    const payload = new FormData();
    files.forEach((file) => payload.append('files', file));
    return this.request<SpreadsheetImportPreviewDto>('/database/import/spreadsheets/preview', {
      method: 'POST',
      body: payload,
    });
  }

  async applySpreadsheetImport(
    files: File[],
    selectedPreviewIds: string[],
    counterpartyOptions: Array<{ previewId: string; importMode: string }> = [],
    options: { allowUpdates?: boolean; allowClearingExistingValues?: boolean } = {},
  ) {
    const payload = new FormData();
    files.forEach((file) => payload.append('files', file));
      payload.append('requestJson', JSON.stringify({
        SelectedPreviewIds: selectedPreviewIds,
        AllowUpdates: options.allowUpdates ?? false,
        AllowClearingExistingValues: options.allowClearingExistingValues ?? false,
        CounterpartyOptions: counterpartyOptions.map((option) => ({
        PreviewId: option.previewId,
        ImportMode: option.importMode,
      })),
    }));
    return this.request<SpreadsheetImportBatchDetailDto>('/database/import/spreadsheets/apply', {
      method: 'POST',
      body: payload,
    });
  }

  async getSpreadsheetImportBatches() {
    return this.request<SpreadsheetImportBatchSummaryDto[]>('/database/import/spreadsheets/batches');
  }

  async getSpreadsheetImportBatch(batchId: number, page = 1, pageSize = 25) {
    const query = buildQuery({ page, pageSize });
    return this.request<SpreadsheetImportBatchDetailDto>(`/database/import/spreadsheets/batches/${batchId}${query}`);
  }

  async rollbackSpreadsheetImportBatch(batchId: number) {
    return this.request<SpreadsheetImportBatchDetailDto>(`/database/import/spreadsheets/batches/${batchId}/rollback`, {
      method: 'POST',
    });
  }

  async getFormRequirements(section?: string, options?: { signal?: AbortSignal }) {
    const q = buildQuery({ section });
    return this.request<FormFieldRequirementDto[]>(`/form-requirements${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getFormRequirementSections() {
    return this.request<FormRequirementSectionMetadataDto[]>('/form-requirements/sections');
  }

  async upsertFormRequirement(payload: { section: string; fieldKey: string; isRequired: boolean }) {
    return this.request<FormFieldRequirementDto>('/form-requirements', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getObjectAuditHistory(objectType: string, objectId: number) {
    return this.request<ObjectAuditEventDto[]>(
      `/object-audit/${encodeURIComponent(objectType.trim().toLowerCase())}/${objectId}`,
    );
  }

  async getObjectAuditEvents(
    params?: ObjectAuditFeedQuery,
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 25,
    });
    return this.request<PagedResult<ObjectAuditEventDto>>(`/object-audit${q}`, {
      signal: options?.signal,
    });
  }

  async getDeletedObjectAuditItems(objectType: string, search?: string) {
    const query = buildQuery({ search: search?.trim() || undefined });
    return this.request<DeletedObjectAuditItemDto[]>(
      `/object-audit/deleted/${encodeURIComponent(objectType.trim().toLowerCase())}${query}`,
    );
  }

  async restoreDeletedObject(objectType: string, objectId: number) {
    return this.request<void>(
      `/object-audit/${encodeURIComponent(objectType.trim().toLowerCase())}/${objectId}/restore`,
      {
        method: 'POST',
      },
    );
  }

  // ===== Contacts =====
  async getContacts(
    params?: {
      scope?: ContactScope;
      search?: string;
      page?: number;
      pageSize?: number;
      legalEntityId?: number;
      includeInactive?: boolean;
      syncOnly?: boolean;
      includeLinkedProfiles?: boolean;
      mergeCandidates?: boolean;
    },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery(params ?? {});
    return this.request<ContactDirectoryItemDto[]>(`/contacts${q}`, {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async previewContactMerge(payload: ContactMergeRequestDto, options?: { signal?: AbortSignal }) {
    return this.request<ContactMergePreviewDto>('/contacts/merge/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async mergeContacts(payload: ContactMergeRequestDto) {
    return this.request<ContactMergePreviewDto>('/contacts/merge', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateClientContact(id: number, payload: UpdateClientContactRequestDto) {
    return this.request<ContactDirectoryItemDto>(`/contacts/clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createExternalContact(payload: UpsertExternalContactRequestDto) {
    return this.request<ContactDirectoryItemDto>('/contacts/external', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateExternalContact(id: number, payload: UpsertExternalContactRequestDto) {
    return this.request<ContactDirectoryItemDto>(`/contacts/external/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async promoteExternalContact(id: number, payload: { target: 'client' | 'legalEntity'; role: ContactRole }) {
    return this.request<ContactDirectoryItemDto>(`/contacts/external/${id}/promote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async deleteExternalContact(id: number) {
    return this.request<void>(`/contacts/external/${id}`, { method: 'DELETE' });
  }

  async downloadYealinkContactsXml(options?: { signal?: AbortSignal }) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/contacts/exports/yealink`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: options?.signal,
      cache: 'no-store',
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(`HTTP ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`);
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'RemotePhonebook.xml',
    };
  }

  async importYealinkContactsXml(
    file: File,
    options: boolean | { dryRun?: boolean; decisions?: YealinkContactImportDecisionDto[]; signal?: AbortSignal } = false,
  ) {
    const payload = new FormData();
    payload.append('file', file);

    const dryRun = typeof options === 'boolean' ? options : options.dryRun ?? false;
    const decisions = typeof options === 'boolean' ? undefined : options.decisions;
    if (decisions?.length) {
      payload.append('decisionsJson', JSON.stringify(decisions));
    }

    const query = dryRun ? '?dryRun=true' : '';

    return this.request<YealinkContactImportResultDto>(`/contacts/imports/yealink${query}`, {
      method: 'POST',
      body: payload,
      signal: dryRun && typeof options !== 'boolean' ? options.signal : undefined,
    });
  }

  // ===== Invoices =====
  async getInvoices(params?: {
    from?: string;
    to?: string;
    status?: PaymentStatus;
    workflowStatus?: InvoiceWorkflowStatus;
    clientId?: number;
    legalEntityId?: number;
    clientIds?: string;
    clientRole?: InvoiceClientRole;
    contractId?: number;
    actId?: number;
    paymentId?: number;
    caseId?: number;
    responsibleId?: number;
    search?: string;
    type?: 'Income' | 'Expense';
    installmentsOnly?: boolean;
    sortBy?: InvoicesSortKey;
    sortDir?: SortDir;
    page?: number;
    pageSize?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
    });
    return this.request<PagedResult<Invoice>>(`/invoices${q}`, { signal: options?.signal });
  }

  async getPaymentServiceReview(id: number, search: string, signal: AbortSignal, skip = 0, beforeRevision?: number) {
    const query = new URLSearchParams({ search: search.trim(), skip: String(skip) });
    if (beforeRevision) query.set('beforeRevision', String(beforeRevision));
    return this.request<PaymentServiceReviewDto>(`/payments/${id}/service-correction?${query}`, { signal, cache: 'no-store' });
  }

  async proposePaymentService(id: number, input: {
    requestId: string; version: string; targetServiceId: number; targetName: string; reason: string;
  }) {
    return this.request<PaymentServiceRequest>(`/payments/${id}/service-correction`,
      { method: 'POST', body: JSON.stringify(input) });
  }

  async decidePaymentService(id: number, requestId: string,
    decision: Exclude<PaymentServiceRequest['status'], 'pending'>, comment: string | null) {
    return this.request<PaymentServiceRequest>(
      `/payments/${id}/service-correction/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision, comment }) });
  }

  async getPaymentServicePrint(id: number, revision: number, signal: AbortSignal) {
    return this.request<PaymentServicePrint>(`/payments/${id}/service-correction/print?revision=${revision}`,
      { signal, cache: 'no-store' });
  }

  async getPaymentContractPrint(id: number, paymentId: number, signal: AbortSignal) {
    return this.request<PaymentContractPrint>(`/invoices/${id}/payments/${paymentId}/contract-correction/print`,
      { signal, cache: 'no-store' });
  }

  async getServiceChange(id: number, lineId: number, signal: AbortSignal) {
    return this.request<InvoiceServiceChangeDto>(`/invoices/${id}/lines/${lineId}/service-change`,
      { signal, cache: 'no-store' });
  }

  async proposeServiceChange(id: number, lineId: number, input: {
    requestId: string; sourceVersion: string; targetName: string; targetServiceId: number | null; reason: string;
  }) {
    return this.request<InvoiceServiceChangeDto>(`/invoices/${id}/lines/${lineId}/service-change`,
      { method: 'POST', body: JSON.stringify(input) });
  }

  async decideServiceChange(id: number, lineId: number, requestId: string,
    decision: 'approve' | 'reject' | 'withdraw', comment: string | null) {
    return this.request<InvoiceServiceChangeDto>(
      `/invoices/${id}/lines/${lineId}/service-change/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision, comment }) });
  }

  async getPaymentContractReview(id: number, paymentId: number, search: string, signal: AbortSignal) {
    const query = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    return this.request<PaymentContractReviewDto>(`/invoices/${id}/payments/${paymentId}/contract-correction${query}`,
      { signal, cache: 'no-store' });
  }

  async proposePaymentContract(id: number, paymentId: number, input: ProposePaymentContract) {
    return this.request<PaymentContractRequest>(`/invoices/${id}/payments/${paymentId}/contract-correction`,
      { method: 'POST', body: JSON.stringify(input) });
  }

  async decidePaymentContract(id: number, paymentId: number, requestId: string,
    decision: Exclude<PaymentContractRequest['status'], 'pending'>, comment: string | null) {
    return this.request<PaymentContractRequest>(
      `/invoices/${id}/payments/${paymentId}/contract-correction/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body: JSON.stringify({ decision, comment }) });
  }

  async getInvoiceLinksFrom(source: 'act' | 'payment', id: number, signal: AbortSignal) {
    return this.request<InvoiceDocumentLinksDto>(`/invoices/document-links/from-${source}/${id}`, { signal, cache: 'no-store' });
  }

  async getInvoiceDocumentLinks(id: number, signal: AbortSignal) {
    return this.request<InvoiceDocumentLinksDto>(`/invoices/${id}/document-links`, { signal, cache: 'no-store' });
  }

  async getInvoice(id: number, options?: { signal?: AbortSignal }) {
    return this.request<Invoice>(`/invoices/${id}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getInvoicesSummary(params?: {
    from?: string;
    to?: string;
    status?: PaymentStatus;
    workflowStatus?: InvoiceWorkflowStatus;
    clientId?: number;
    clientRole?: InvoiceClientRole;
    legalEntityId?: number;
    contractId?: number;
    actId?: number;
    paymentId?: number;
    caseId?: number;
    responsibleId?: number;
    search?: string;
    type?: 'Income' | 'Expense';
    installmentsOnly?: boolean;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<InvoiceSummary>(`/invoices/summary${q}`, { signal: options?.signal });
  }

  async getInvoiceNumberingSettings() {
    return this.request<InvoiceNumberingSettingsDto>('/invoices/numbering-settings');
  }

  async updateInvoiceNumberingSettings(payload: InvoiceNumberingSettingsDto) {
    return this.request<InvoiceNumberingSettingsDto>('/invoices/numbering-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getInvoiceMenuCounterSettings(signal?: AbortSignal) {
    return this.request<InvoiceMenuCounterSettingsDto>('/invoices/menu-counter-settings', { signal });
  }

  async updateInvoiceMenuCounterSettings(mode: InvoiceMenuCounterMode) {
    return this.request<InvoiceMenuCounterSettingsDto>('/invoices/menu-counter-settings', {
      method: 'PUT',
      body: JSON.stringify({ mode }),
    });
  }

  async markInvoiceViewed(invoiceId: number, signal?: AbortSignal) {
    return this.request<boolean>(`/invoices/${invoiceId}/viewed`, { method: 'POST', signal });
  }

  async getInvoiceRulesSettings(options?: Pick<RequestInit, 'signal'>) {
    return this.request<InvoiceRulesSettingsDto>('/invoices/rules-settings', { signal: options?.signal, cache: 'no-store' });
  }

  async updateInvoiceRulesSettings(payload: InvoiceRulesSettingsDto) {
    return this.request<InvoiceRulesSettingsDto>('/invoices/rules-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getInvoiceDocumentTemplateSettings() {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/invoices/document-template-settings');
  }

  async updateInvoiceDocumentTemplateSettings(payload: Pick<InvoiceDocumentTemplateSettingsDto, 'activeTemplateKey' | 'templates' | 'printWithSignatureAndSealByDefault' | 'useSellerVatWhenUnspecified' | 'printNotForAccountingMark'>) {
    return this.request<InvoiceDocumentTemplateSettingsDto>('/invoices/document-template-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getInvoiceDocumentTemplateHistory() {
    return this.request<DocumentTemplateVersionDto[]>('/invoices/document-template-settings/history');
  }

  async getInvoiceDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/invoices/document-template-settings/history/${versionId}`);
  }

  async restoreInvoiceDocumentTemplateVersion(versionId: number) {
    return this.request<InvoiceDocumentTemplateSettingsDto>(`/invoices/document-template-settings/history/${versionId}/restore`, {
      method: 'POST',
    });
  }

  async getNextInvoiceNumber(date?: string) {
    const q = buildQuery({ date });
    return this.request<NextInvoiceNumberDto>(`/invoices/next-number${q}`);
  }

  async migrateLegacyInvoiceLinks() {
    return this.request<InvoiceLegacyMigrationSummaryDto>('/invoices/migrate-legacy-links', {
      method: 'POST',
    });
  }

  async cleanupInvoiceCounterpartyNames() {
    return this.request<InvoiceCounterpartyCleanupResultDto>('/invoices/cleanup-counterparty-names', {
      method: 'POST',
    });
  }

  async cleanupOrphanInvoices() {
    return this.request<InvoiceOrphanCleanupResultDto>('/invoices/cleanup-orphan-invoices', {
      method: 'POST',
    });
  }

  async createInvoice(payload: InvoiceInput) {
    // A balance application already has its own request ID and receipt.
    const keyed = !payload.creationCredit && payload.clientRequestId !== undefined;
    const invoice = await this.request<Invoice>('/invoices', {
      method: 'POST',
      body: JSON.stringify(payload.creationCredit ? { ...payload, clientRequestId: undefined } : payload),
      expectedStatus: keyed || payload.creationCredit ? 201 : undefined,
    });
    if (keyed && (!invoice || !Number.isSafeInteger(invoice.id) || invoice.id <= 0
      || !Number.isSafeInteger(invoice.invoiceEntityId) || (invoice.invoiceEntityId ?? 0) <= 0)) {
      throw new Error('Сервер не подтвердил создание счёта.');
    }
    if (payload.creationCredit && (!invoice || !Number.isSafeInteger(invoice.id) || invoice.id <= 0
      || invoice.sellerCompanyId !== payload.creationCredit.sellerCompanyId)) {
      throw new Error('Ответ сервера не подтвердил сохранение счёта с зачётом.');
    }
    return invoice;
  }

  async getInvoiceCreationCredit(options: { clientId: number | null; legalEntityId: number | null;
    sellerCompanyId: number | null; sellerBranchId: number | null }, signal: AbortSignal) {
    return this.request<import('../types').InvoiceCreationCreditQuote>(
      '/invoices/creation-credit' + buildQuery(options), { signal, cache: 'no-store', expectedStatus: 200 });
  }

  async updateInvoice(id: number, payload: InvoiceInput) {
    return this.request<Invoice>(`/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...payload, clientRequestId: undefined }),
    });
  }

  async sendInvoiceToSigning(id: number) {
    return this.request<Invoice>(`/invoices/${id}/send-to-signing`, { method: 'POST' });
  }

  async markInvoiceSigned(id: number) {
    return this.request<Invoice>(`/invoices/${id}/mark-signed`, { method: 'POST' });
  }

  async markInvoiceNotSigned(id: number) {
    return this.request<Invoice>(`/invoices/${id}/mark-not-signed`, { method: 'POST' });
  }

  async updateInvoiceWorkflowStatus(id: number, status: InvoiceWorkflowStatus, reason?: string | null) {
    return this.request<Invoice>(`/invoices/${id}/workflow-status`, {
      method: 'POST',
      body: JSON.stringify({ status, reason }),
    });
  }

  async restoreInvoice(id: number, cancelledAt: string, reason: string) {
    return this.request<Invoice>(`/invoices/${id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ cancelledAt, reason }),
    });
  }

  async cancelInvoice(
    id: number,
    reason: string,
    receivedMoneyAction: 'Reject' | 'LeaveAsAdvance' | 'Refund' | 'Reallocate' = 'Reject',
    targetPaymentId?: number | null,
    refundSource?: 'Bank' | 'Cash' | 'Card' | 'EMoney' | null,
    refundDate?: string | null,
    cancellationScope: 'All' | 'UnpaidInstallmentsOnly' = 'All',
  ) {
    return this.request<Invoice>(`/invoices/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason, cancellationScope, receivedMoneyAction, targetPaymentId, refundSource, refundDate }),
    });
  }

  async deleteInvoice(id: number) {
    return this.request<void>(`/invoices/${id}`, { method: 'DELETE' });
  }

  async deleteInvoices(ids: number[]) {
    const normalized = Array.from(new Set(ids.filter((id) => Number.isFinite(id) && id > 0)));
    if (normalized.length === 1) {
      await this.deleteInvoice(normalized[0]);
      return { deleted: 1 };
    }

    return this.request<{ deleted: number }>('/invoices/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids: normalized }),
    });
  }

  async changeInvoicesResponsible(ids: number[], responsibleUserId: number) {
    return this.request<{ updated: number; responsibleUserId: number }>('/invoices/change-responsible', {
      method: 'POST',
      body: JSON.stringify({ ids, responsibleUserId }),
    });
  }

  async getAccountsRegistry(
    params?: {
      from?: string;
      to?: string;
      status?: 'created' | 'paid' | 'partial' | 'overdue' | 'cancelled';
      search?: string;
      type?: 'Income' | 'Expense';
      clientId?: number;
      legalEntityId?: number;
      clientIds?: string;
      contractId?: number;
      invoiceId?: number;
      clientRole?: ClientRole;
      payablesOnly?: boolean;
      notForAccounting?: boolean;
      sortBy?: 'date' | 'number' | 'amount' | 'counterparty' | 'dueDate' | 'responsible';
      sortDir?: SortDir;
      page?: number;
      pageSize?: number;
  },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
    });
    return this.request<PagedResult<AccountRegistryRow> & { summary: AccountsSummary }>(
      `/accounts/registry${q}`,
      { signal: options?.signal },
    );
  }

  async getPayablesDashboard(params?: {
    from?: string;
    to?: string;
    search?: string;
    clientId?: number;
    legalEntityId?: number;
    clientIds?: string;
    clientRole?: ClientRole;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<PayablesDashboard>(`/accounts/payables-dashboard${q}`);
  }

  async getInvoicePreview(id: number) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/invoices/${id}/preview`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }
    return response.blob();
  }

  async getDocumentImagePrintDefaults(section: 'invoices' | 'acts' | 'contracts', id: number, signal?: AbortSignal) {
    return this.request<DocumentImagePrintOptions>(`/${section}/${id}/image-print-defaults`, { signal, cache: 'no-store' });
  }

  async prepareDocumentPrint(section: 'invoices' | 'contracts', id: number,
    options: DocumentImagePrintOptions & { templateKey?: string; signal?: AbortSignal }) {
    const session = captureAuthSessionIdentity();
    const query = buildQuery({ templateKey: options.templateKey, includeLogo: options.includeLogo,
      includeSeal: options.includeSeal, includeSignature: options.includeSignature,
      format: section === 'invoices' ? 'pdf' : undefined });
    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(`${API_BASE_URL}/${section}/${id}/print${query}`,
      { method: 'POST', cache: 'no-store', ...(options.signal ? { signal: options.signal } : {}) });
    assertAuthSessionIdentity(session);
    options.signal?.throwIfAborted();
    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) notifyAuthSessionExpired();
      const message = await extractResponseErrorMessage(response);
      assertAuthSessionIdentity(session);
      throw new Error(message || `HTTP ${response.status} ${response.statusText}`);
    }
    const blob = await response.blob();
    assertAuthSessionIdentity(session);
    options.signal?.throwIfAborted();
    return blob;
  }

  async downloadInvoiceDocument(
    id: number,
    format: 'word' | 'pdf' | 'html' = 'word',
    options?: Partial<DocumentImagePrintOptions> & { includeSignatureAndSeal?: boolean; templateKey?: string; signal?: AbortSignal },
  ) {
    const token = getAuthToken();
    const query = buildQuery({
      format,
      templateKey: options?.templateKey,
      includeSignatureAndSeal: options?.includeSignatureAndSeal,
      includeLogo: options?.includeLogo,
      includeSeal: options?.includeSeal,
      includeSignature: options?.includeSignature,
    });
    const response = await fetch(`${API_BASE_URL}/invoices/${id}/document${query}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      ...(options?.signal ? { signal: options.signal } : {}),
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async uploadInvoiceDocumentToYandexDisk(
    id: number,
    format: 'word' | 'pdf' = 'pdf',
    options?: { includeSignatureAndSeal?: boolean; overwrite?: boolean },
  ) {
    const query = buildQuery({
      format,
      includeSignatureAndSeal: options?.includeSignatureAndSeal,
      overwrite: options?.overwrite,
    });
    return this.request<YandexDiskOperationResultDto>(`/invoices/${id}/yandex-disk${query}`, {
      method: 'POST',
    });
  }

  async downloadActDocument(
    id: number,
    format: 'word' | 'pdf' | 'html' = 'word',
    options?: Partial<DocumentImagePrintOptions> & { includeSignatureAndSeal?: boolean; signal?: AbortSignal },
  ) {
    const token = getAuthToken();
    const query = buildQuery({
      format,
      includeSignatureAndSeal: options?.includeSignatureAndSeal,
      includeLogo: options?.includeLogo,
      includeSeal: options?.includeSeal,
      includeSignature: options?.includeSignature,
    });
    const response = await fetch(`${API_BASE_URL}/acts/${id}/document${query}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      ...(options?.signal ? { signal: options.signal } : {}),
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async uploadActDocumentToYandexDisk(
    id: number,
    format: 'word' | 'pdf' = 'pdf',
    options?: { includeSignatureAndSeal?: boolean; overwrite?: boolean },
  ) {
    const query = buildQuery({
      format,
      includeSignatureAndSeal: options?.includeSignatureAndSeal,
      overwrite: options?.overwrite,
    });
    return this.request<YandexDiskOperationResultDto>(`/acts/${id}/yandex-disk${query}`, {
      method: 'POST',
    });
  }

  async sendInvoiceByEmail(
    id: number,
    payload?: { email?: string; subject?: string; message?: string; format?: 'word' | 'pdf' },
  ) {
    return this.request<{ sent: boolean; recipient: string; fileName: string; format: string }>(
      `/invoices/${id}/send-email`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  async sendActByEmail(
    id: number,
    payload?: { email?: string; subject?: string; message?: string; format?: 'word' | 'pdf' },
  ) {
    return this.request<{ sent: boolean; recipient: string; fileName: string; format: string }>(
      `/acts/${id}/send-email`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      },
    );
  }

  // ===== Role permissions =====
  async getRolePermissions(roleId: number) {
    return this.request<RolePermissions>(`/role-permissions/${roleId}`);
  }

  async getRoleCalendarVisibleUserOptions() {
    return this.request<RoleCalendarVisibleUserOptionDto[]>('/role-permissions/calendar-users');
  }

  async getRolePermissionsAudit() {
    return this.request<RolePermissionAuditReportDto>('/role-permissions/audit');
  }

  async exportRolePermissionsAuditCsv() {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/role-permissions/audit.csv`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/role-permissions/audit.csv ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'role-permissions-audit.csv',
    };
  }

  async updateRolePermissions(roleId: number, permissions: RolePermissions) {
    return this.request<void>(`/role-permissions/${roleId}`, {
      method: 'PUT',
      body: JSON.stringify(permissions),
    });
  }

  async resetRolePermissions(roleId: number) {
    return this.request<void>(`/role-permissions/${roleId}`, { method: 'DELETE' });
  }

  // ===== Sticky notes =====
  async getStickyNoteBoards() {
    return this.request<StickyNoteBoard[]>('/sticky-notes/boards');
  }

  async createStickyNoteBoard(payload: CreateStickyNoteBoardPayload) {
    return this.request<StickyNoteBoard>('/sticky-notes/boards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateStickyNoteBoard(id: number, payload: UpdateStickyNoteBoardPayload) {
    return this.request<StickyNoteBoard>(`/sticky-notes/boards/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteStickyNoteBoard(id: number) {
    return this.request<void>(`/sticky-notes/boards/${id}`, {
      method: 'DELETE',
    });
  }

  async getStickyNoteBoardMembers(boardId: number) {
    return this.request<StickyNoteBoardMember[]>(`/sticky-notes/boards/${boardId}/members`);
  }

  async getStickyNoteMemberCandidates() {
    return this.request<StickyNoteBoardMemberCandidate[]>('/sticky-notes/member-candidates');
  }

  async upsertStickyNoteBoardMember(boardId: number, userId: number, payload: { role: Exclude<StickyNoteBoardMemberRole, 'owner'> }) {
    return this.request<StickyNoteBoardMember>(`/sticky-notes/boards/${boardId}/members/${userId}`, {
      method: 'PUT',
      body: JSON.stringify({ userId, ...payload }),
    });
  }

  async deleteStickyNoteBoardMember(boardId: number, userId: number) {
    return this.request<void>(`/sticky-notes/boards/${boardId}/members/${userId}`, {
      method: 'DELETE',
    });
  }

  async getStickyNotes(boardId: number) {
    return this.request<StickyNoteItem[]>(`/sticky-notes/boards/${boardId}/notes`);
  }

  async createStickyNote(boardId: number, payload: CreateStickyNotePayload) {
    return this.request<StickyNoteItem>(`/sticky-notes/boards/${boardId}/notes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateStickyNote(id: number, payload: UpdateStickyNotePayload) {
    return this.requestStickyNote<StickyNoteItem>(`/sticky-notes/notes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateStickyNoteLayout(id: number, payload: UpdateStickyNoteLayoutPayload) {
    return this.requestStickyNote<StickyNoteItem>(`/sticky-notes/notes/${id}/layout`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async deleteStickyNote(id: number) {
    return this.request<void>(`/sticky-notes/notes/${id}`, {
      method: 'DELETE',
    });
  }

  async restoreStickyNote(id: number) {
    return this.request<StickyNoteItem>(`/sticky-notes/notes/${id}/restore`, {
      method: 'POST',
    });
  }

  // ===== Task journal =====
  /** Загружает одну страницу задач; сервер применяет фильтры до COUNT и LIMIT. */
  async getTaskJournalItems(params?: TaskJournalListParams, options?: Pick<RequestInit, 'signal'>) {
    const q = buildQuery({
      search: params?.search,
      status: params?.status,
      type: params?.type,
      priority: params?.priority,
      underControl: params?.underControl,
      assigneeUserId: params?.assigneeUserId,
      assigneeUserIds: params?.assigneeUserIds,
      authorUserId: params?.authorUserId,
      participantRole: params?.participantRole,
      approvalScope: params?.approvalScope,
      metric: params?.metric,
      billingStatus: params?.billingStatus,
      untriaged: params?.untriaged,
      clientCaseId: params?.clientCaseId,
      clientId: params?.clientId,
      legalEntityId: params?.legalEntityId,
      from: params?.from,
      to: params?.to,
      todayFrom: params?.todayFrom,
      todayTo: params?.todayTo,
      calendarView: params?.calendarView,
      includeOngoing: params?.includeOngoing,
      includeDeadlineChangeRequests: params?.includeDeadlineChangeRequests,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 100,
      sortBy: params?.sortBy,
      sortDir: params?.sortDir,
    });
    return this.request<PagedResult<TaskJournalItem>>(`/tasks${q}`, options);
  }

  /** Получает счётчики для карточек журнала без передачи полных задач. */
  async getTaskJournalSummary(
    params?: Omit<TaskJournalListParams, 'metric' | 'page' | 'pageSize' | 'sortBy' | 'sortDir' | 'calendarView' | 'includeOngoing' | 'includeDeadlineChangeRequests' | 'assigneeUserIds'>,
    options?: Pick<RequestInit, 'signal'>,
  ) {
    const q = buildQuery({
      search: params?.search,
      status: params?.status,
      type: params?.type,
      priority: params?.priority,
      underControl: params?.underControl,
      assigneeUserId: params?.assigneeUserId,
      authorUserId: params?.authorUserId,
      participantRole: params?.participantRole,
      approvalScope: params?.approvalScope,
      clientCaseId: params?.clientCaseId,
      clientId: params?.clientId,
      legalEntityId: params?.legalEntityId,
      from: params?.from,
      to: params?.to,
      todayFrom: params?.todayFrom,
      todayTo: params?.todayTo,
    });
    return this.request<TaskJournalListSummary>(`/tasks/summary${q}`, options);
  }

  async getTaskObserverManagerRoles(options?: Pick<RequestInit, 'signal'>) {
    return this.request<Array<{ id: number; name: string }>>('/tasks/observer-manager-roles', options);
  }

  async previewTaskObservers(payload: TaskObserverQuery, options?: Pick<RequestInit, 'signal'>) {
    return this.request<TaskObserverPreview>('/tasks/observer-candidates', {
      ...options,
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getTaskJournalAssignees(params?: { calendarView?: boolean }, options?: Pick<RequestInit, 'signal'>) {
    const q = buildQuery({
      calendarView: params?.calendarView,
    });
    return this.request<TaskJournalAssignee[]>(`/tasks/assignees${q}`, { ...options, cache: 'no-store' });
  }

  async getTaskBillingContext(params: { clientId?: number; legalEntityId?: number; clientCaseId: number }, options?: Pick<RequestInit, 'signal'>) {
    const q = buildQuery(params);
    return this.request<TaskBillingContext>(`/tasks/billing-context${q}`, { ...options, cache: 'no-store' });
  }

  async getTaskJournalSettings() {
    if (!this.taskJournalSettingsRequest) {
      const request = this.request<TaskJournalSettingsDto>('/tasks/settings').then(normalizeTaskJournalSettings);
      this.taskJournalSettingsRequest = request;
      request.then(
        () => {
          if (this.taskJournalSettingsRequest === request) {
            this.taskJournalSettingsRequest = null;
          }
        },
        () => {
          if (this.taskJournalSettingsRequest === request) {
            this.taskJournalSettingsRequest = null;
          }
        },
      );
    }

    return this.taskJournalSettingsRequest;
  }

  async getTaskJournalOverdueSummary() {
    return this.request<{ count: number }>('/tasks/overdue-summary');
  }

  async updateTaskJournalSettings(payload: UpdateTaskJournalSettingsRequest): Promise<TaskJournalSettingsDto> {
    const response = await this.request<TaskJournalSettingsDto>('/tasks/settings', {
      method: 'PUT',
      body: JSON.stringify(knownCaseTaskBillingSettings(payload)),
    });
    this.taskJournalSettingsRequest = null;
    return normalizeTaskJournalSettings(response);
  }

  async getTaskJournalAutomationDiagnostics() {
    return this.request<TaskJournalAutomationDiagnosticsDto>('/tasks/automation/case-control/diagnostics');
  }

  async previewTaskJournalCaseAutomation(
    inactivityDays: number,
    escalationDays: number,
    defaultAssigneeUserId = 0,
    dailyLimit = 25,
  ) {
    const q = buildQuery({ inactivityDays, escalationDays, defaultAssigneeUserId, dailyLimit });
    return this.request<TaskJournalAutomationPreviewDto>(`/tasks/automation/case-control/preview${q}`);
  }

  async getTaskJournalAutomationPreviewDetails(params: {
    inactivityDays: number;
    escalationDays: number;
    defaultAssigneeUserId?: number;
    category: TaskJournalAutomationPreviewCategory;
    search?: string;
    offset?: number;
    limit?: number;
  }) {
    const q = buildQuery(params);
    return this.request<TaskJournalAutomationPreviewDetailsDto>(`/tasks/automation/case-control/preview/details${q}`);
  }

  async getTaskJournalCaseAutomationCandidates(
    params?: {
      inactiveDays?: number;
      limit?: number;
      offset?: number;
      escalationDays?: number;
      search?: string;
      includeWaiting?: boolean;
      automationState?: 'all' | 'critical' | 'ready' | 'waiting' | 'paused';
    },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      inactiveDays: params?.inactiveDays,
      limit: params?.limit,
      offset: params?.offset,
      escalationDays: params?.escalationDays,
      search: params?.search,
      includeWaiting: params?.includeWaiting,
      automationState: params?.automationState,
    });
    return this.request<TaskJournalCaseAutomationCandidate[]>(`/tasks/automation/case-candidates${q}`, {
      signal: options?.signal,
    });
  }

  async getTaskJournalCaseAutomationSummary(
    params?: { inactiveDays?: number; escalationDays?: number; search?: string },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      inactiveDays: params?.inactiveDays,
      escalationDays: params?.escalationDays,
      search: params?.search,
    });
    return this.request<TaskJournalCaseAutomationSummary>(`/tasks/automation/case-candidates/summary${q}`, {
      signal: options?.signal,
    });
  }

  async createTaskJournalCaseAutomationTask(clientCaseId: number) {
    return this.request<TaskJournalItem>(`/tasks/automation/case-candidates/${clientCaseId}/task`, {
      method: 'POST',
    });
  }

  async createTaskJournalCaseAutomationTasks(params?: {
    limit?: number;
    search?: string;
    automationState?: 'ready' | 'critical';
  }) {
    const q = buildQuery({
      limit: params?.limit,
      search: params?.search,
      automationState: params?.automationState,
    });
    return this.request<TaskJournalAutomationCreateResult>(`/tasks/automation/case-candidates/tasks${q}`, {
      method: 'POST',
    });
  }

  async downloadTaskJournalCalendar(params?: TaskJournalExportParams & { reminderMinutes?: number[] }) {
    const q = buildQuery({
      ...taskJournalExportFilters(params),
      reminderMinutes: params?.reminderMinutes,
    });
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/tasks/calendar.ics${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || 'task-calendar.ics',
    };
  }

  async downloadTaskPlanningReport(params?: TaskJournalExportParams & { format?: 'html' | 'word' | 'pdf'; timeZoneId?: string }) {
    const format = params?.format ?? 'html';
    const q = buildQuery({
      ...taskJournalExportFilters(params),
      timeZoneId: params?.timeZoneId,
    });
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/tasks/planning-report.${format}${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || `task-planning-report.${format === 'word' ? 'docx' : format}`,
    };
  }

  async getTaskJournalNotifications() {
    return this.request<TaskJournalNotification[]>('/tasks/notifications');
  }

  async getUserNotificationTypes() {
    return this.request<UserNotificationTypeDto[]>('/notifications/inbox/types');
  }

  async getUserNotifications(params?: UserNotificationsQuery) {
    const q = buildQuery({
      status: params?.status ?? 'active',
      type: params?.type,
      search: params?.search,
      dateFrom: params?.dateFrom,
      dateTo: params?.dateTo,
      employeeId: params?.employeeId,
      clientId: params?.clientId,
      taskRole: params?.taskRole,
      domain: params?.domain,
      requiresAction: params?.requiresAction,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 25,
    });
    return this.request<PagedResult<UserNotificationDto>>(`/notifications/inbox${q}`);
  }

  async getUnreadUserNotificationCount() {
    return this.request<number>('/notifications/inbox/unread-count');
  }

  async getMenuUnreadSummary(signal?: AbortSignal) {
    return this.request<MenuUnreadSummaryDto>('/notifications/inbox/unread-summary', { signal });
  }

  async getMenuUnreadRegister(
    section: MenuUnreadSection,
    params: { cutoff?: number; before?: number; invoiceMode?: MenuUnreadRegisterDto['invoiceMode']; invoiceCreatedThrough?: string | null },
    signal?: AbortSignal,
  ) {
    return this.request<MenuUnreadRegisterDto>(`/notifications/inbox/unread-register/${section}${buildQuery(params)}`, { signal, cache: 'no-store' });
  }

  async readMenuUnreadRegister(
    section: MenuUnreadSection,
    snapshot: Pick<MenuUnreadRegisterDto, 'cutoff' | 'invoiceMode' | 'invoiceCreatedThrough'>,
    signal?: AbortSignal,
  ) {
    return this.request<UserNotificationBulkActionResultDto>(`/notifications/inbox/unread-register/${section}/read`, {
      method: 'POST',
      body: JSON.stringify({
        cutoff: snapshot.cutoff,
        invoiceMode: snapshot.invoiceMode,
        invoiceCreatedThrough: snapshot.invoiceCreatedThrough,
      }),
      signal,
    });
  }

  async markTaskAssignmentRead(taskId: number) {
    return this.request<UserNotificationBulkActionResultDto>(`/notifications/inbox/tasks/${taskId}/assignment-read`, {
      method: 'PATCH',
    });
  }

  async markUserNotificationRead(id: number, options?: { suppressAuthSessionExpired?: boolean }) {
    return this.request<UserNotificationDto>(`/notifications/inbox/${id}/read`, {
      method: 'PATCH',
      suppressAuthSessionExpired: options?.suppressAuthSessionExpired,
    });
  }

  async markUserNotificationUnread(id: number) {
    return this.request<UserNotificationDto>(`/notifications/inbox/${id}/unread`, {
      method: 'PATCH',
    });
  }

  async markAllUserNotificationsRead(params?: Pick<UserNotificationsQuery, 'status' | 'type' | 'search' | 'dateFrom' | 'dateTo' | 'employeeId' | 'clientId' | 'taskRole' | 'domain' | 'requiresAction'>) {
    const q = buildQuery({
      status: params?.status,
      type: params?.type,
      search: params?.search,
      dateFrom: params?.dateFrom,
      dateTo: params?.dateTo,
      employeeId: params?.employeeId,
      clientId: params?.clientId,
      taskRole: params?.taskRole,
      domain: params?.domain,
      requiresAction: params?.requiresAction,
    });
    return this.request<UserNotificationBulkActionResultDto>(`/notifications/inbox/read-all${q}`, {
      method: 'POST',
    });
  }

  async archiveUserNotification(id: number) {
    return this.request<UserNotificationDto>(`/notifications/inbox/${id}/archive`, {
      method: 'PATCH',
    });
  }

  async unarchiveUserNotification(id: number) {
    return this.request<UserNotificationDto>(`/notifications/inbox/${id}/unarchive`, {
      method: 'PATCH',
    });
  }

  async snoozeUserNotification(id: number, minutes = 30) {
    return this.request<UserNotificationDto>(`/notifications/inbox/${id}/snooze`, {
      method: 'PATCH',
      body: JSON.stringify({ minutes }),
    });
  }

  async archiveUserNotifications(ids: number[]) {
    return this.request<UserNotificationBulkActionResultDto>('/notifications/inbox/bulk/archive', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  async unarchiveUserNotifications(ids: number[]) {
    return this.request<UserNotificationBulkActionResultDto>('/notifications/inbox/bulk/unarchive', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  async deleteUserNotification(id: number) {
    return this.request<void>(`/notifications/inbox/${id}`, {
      method: 'DELETE',
    });
  }

  async deleteUserNotifications(ids: number[]) {
    return this.request<UserNotificationBulkActionResultDto>('/notifications/inbox/bulk/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  async getWebPushPublicKey() {
    return this.request<WebPushPublicKeyDto>('/notifications/inbox/push/public-key');
  }

  async getUserPushSubscriptions() {
    return this.request<UserPushSubscriptionDto[]>('/notifications/inbox/push/subscriptions');
  }

  async getWebPushDiagnostics(options?: { suppressAuthSessionExpired?: boolean; signal?: AbortSignal }) {
    return this.request<WebPushDiagnosticsDto>('/notifications/inbox/push/diagnostics', {
      suppressAuthSessionExpired: options?.suppressAuthSessionExpired,
      signal: options?.signal,
    });
  }

  async upsertUserPushSubscription(payload: UpsertPushSubscriptionRequest) {
    return this.request<UserPushSubscriptionDto>('/notifications/inbox/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async revokeUserPushSubscription(id: number) {
    return this.request<void>(`/notifications/inbox/push/subscriptions/${id}`, {
      method: 'DELETE',
    });
  }

  async revokeUserPushSubscriptionByEndpoint(endpoint: string) {
    return this.request<void>('/notifications/inbox/push/subscriptions/revoke', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    });
  }

  async getTaskJournalTemplates(params?: {
    search?: string;
    active?: boolean;
    type?: string;
    priority?: string;
    bindingType?: TaskJournalTemplateBindingType | 'all';
    assigneeUserId?: number;
  }) {
    const q = buildQuery({
      search: params?.search,
      active: params?.active,
      type: params?.type,
      priority: params?.priority,
      bindingType: params?.bindingType,
      assigneeUserId: params?.assigneeUserId,
    });
    return this.request<TaskJournalTemplate[]>(`/tasks/templates${q}`);
  }

  async getTaskJournalTemplate(id: number) {
    return this.request<TaskJournalTemplate>(`/tasks/templates/${id}`);
  }

  async createTaskJournalTemplate(payload: TaskJournalTemplateUpsertPayload) {
    return this.request<TaskJournalTemplate>('/tasks/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateTaskJournalTemplate(id: number, payload: TaskJournalTemplateUpsertPayload) {
    return this.request<TaskJournalTemplate>(`/tasks/templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateTaskJournalTemplateActive(id: number, isActive: boolean) {
    return this.request<TaskJournalTemplate>(`/tasks/templates/${id}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
  }

  async deleteTaskJournalTemplate(id: number) {
    return this.request<void>(`/tasks/templates/${id}`, { method: 'DELETE' });
  }

  async getTaskJournalItem(id: number, options?: Pick<RequestInit, 'signal' | 'cache'>) {
    return this.request<TaskJournalItem>(`/tasks/${id}`, options);
  }

  async createTaskJournalItem(payload: TaskJournalUpsertPayload) {
    return this.request<TaskJournalItem>('/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async previewTaskSchedule(id: number, payload: TaskJournalUpsertPayload, options?: Pick<RequestInit, 'signal'>) {
    return this.request<{ scheduleConfirmationToken: string | null }>(`/tasks/${id}/schedule-preview`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  }

  async updateTaskJournalItem(id: number, payload: TaskJournalUpsertPayload) {
    return this.request<TaskJournalItem>(`/tasks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async updateTaskJournalStatus(id: number, status: TaskJournalStatus, result?: string, dueAt?: string, expectedDueAt?: string, cancellationReason?: string) {
    return this.request<TaskJournalItem>(`/tasks/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, result, dueAt, expectedDueAt, cancellationReason }),
    });
  }

  async getTaskCompletionRoute(id: number, signal?: AbortSignal) {
    return this.request<TaskCompletionRoute>(`/tasks/${id}/completion-route`, { signal, cache: 'no-store' });
  }

  async reassignTaskApproval(id: number, request: {
    expectedParticipantId: number; expectedReviewerId: number | null; expectedUpdatedAt: string | null;
    newReviewerId: number; reason: string;
  }) {
    return this.request<TaskJournalItem>(`/tasks/${id}/approval-reassignment`, {
      method: 'POST',
      body: JSON.stringify(request),
    });
  }

  async returnTaskForApprovalCorrection(
    id: number, reason: string, expectedUpdatedAt: string | null, expectedParticipantId: number | null,
  ) {
    return this.request<TaskJournalItem>(`/tasks/${id}/approval-recovery`, {
      method: 'POST',
      body: JSON.stringify({ reason, expectedUpdatedAt, expectedParticipantId }),
    });
  }

  async completeTaskWithoutApproval(id: number, reason: string, result?: string) {
    return this.request<TaskJournalItem>(`/tasks/${id}/completion-exception`, {
      method: 'POST',
      body: JSON.stringify({ reason, result }),
    });
  }

  async updateTaskBillingClassification(
    id: number,
    classification: 'billable' | 'internal',
    billingContractId: number | null,
    options?: { expectedUpdatedAt: string | null; allowContractClassification?: boolean; billingReason?: string; coveredByContract?: boolean; confirmedContractReview?: boolean },
  ) {
    return this.request<TaskJournalItem>(`/tasks/${id}/billing-classification`, {
      method: 'PUT',
      body: JSON.stringify({
        classification,
        billingContractId,
        ...(options === undefined ? {} : { expectedUpdatedAt: options.expectedUpdatedAt, hasExpectedUpdatedAt: true }),
        ...(options?.billingReason?.trim() ? { billingReason: options.billingReason.trim() } : {}),
        ...(options?.coveredByContract ? { coveredByContract: true } : {}),
        ...(options?.coveredByContract && options.confirmedContractReview ? { confirmedContractReview: true } : {}),
        ...(options?.allowContractClassification === true ? { allowContractClassification: true } : {}),
      }),
    });
  }

  async getTaskBillingInvoices(id: number, search = '') {
    const query = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    return this.request<TaskBillingInvoiceOption[]>(`/tasks/${id}/billing-invoices${query}`);
  }

  async linkTaskBillingInvoice(id: number, invoiceId: number, confirmedIncludedInInvoice: boolean) {
    return this.request<TaskJournalItem>(`/tasks/${id}/billing-invoice`, {
      method: 'PUT',
      body: JSON.stringify({ invoiceId, confirmedIncludedInInvoice }),
    });
  }

  async bulkLinkTaskBillingInvoice(invoiceId: number, expectedInvoiceUpdatedAt: string | null, expectedUpdatedAtById: Record<number, string | null>) {
    return this.request<TaskJournalItem[]>('/tasks/billing-invoice/bulk', {
      method: 'PUT',
      body: JSON.stringify({ invoiceId, expectedInvoiceUpdatedAt, expectedUpdatedAtById, confirmedIncludedInInvoice: true }),
    });
  }

  async updateTaskJournalControl(id: number, isUnderControl: boolean) {
    return this.request<TaskJournalItem>(`/tasks/${id}/control`, {
      method: 'PATCH',
      body: JSON.stringify({ isUnderControl }),
    });
  }

  async bulkUpdateTaskJournalItems(payload: TaskJournalBulkUpdatePayload) {
    return this.request<TaskJournalBulkUpdateResult>('/tasks/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async previewTaskBilling(payload: TaskJournalBulkUpdatePayload, signal?: AbortSignal) {
    return this.request<unknown>('/tasks/bulk/billing-preview', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  }

  async bulkDeleteTaskJournalItems(ids: number[]) {
    return this.request<TaskJournalBulkUpdateResult>('/tasks/bulk/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  }

  async updateTaskJournalApproval(
    id: number,
    decision: 'approved' | 'revisionRequested',
    resolution?: string,
    participantId?: number,
    finalAction?: 'complete' | 'returnToAssignee',
    revisionDueAt?: string,
    expectedUpdatedAt?: string | null,
  ) {
    return this.request<TaskJournalItem>(`/tasks/${id}/approval`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, resolution, participantId, finalAction, revisionDueAt, expectedUpdatedAt }),
    });
  }

  async getCurrentTaskTimer() {
    return this.request<TaskTimerState | null>('/task-time/current');
  }

  async getTaskTimerHistory(taskId: number, cursor?: TaskTimerCursor) {
    const query = cursor ? `?${new URLSearchParams({ beforeStartedAtUtc: cursor.beforeStartedAtUtc, beforeId: cursor.beforeId })}` : '';
    return this.request<TaskTimerHistory>(`/task-time/task/${taskId}/history${query}`);
  }

  async getTaskTimerCorrections(taskId: number, id: string, beforeId?: string) {
    const query = beforeId === undefined ? '' : `?beforeId=${encodeURIComponent(beforeId)}`;
    return this.request<TaskTimerCorrections>(`/task-time/task/${taskId}/${encodeURIComponent(id)}/corrections${query}`);
  }

  async startTaskTimer(taskId: number, requestId: string) {
    return this.request<TaskTimerState>('/task-time/start', {
      method: 'POST',
      body: JSON.stringify({ taskId, requestId }),
    });
  }

  async stopTaskTimer(id: string) {
    return this.request<TaskTimerState>(`/task-time/${encodeURIComponent(id)}/stop`, { method: 'POST' });
  }

  async correctTaskTimer(taskId: number, id: string, expectedRevision: number, seconds: number, reason: string) {
    return this.request<TaskTimerState>(`/task-time/task/${taskId}/${encodeURIComponent(id)}/correction`, {
      method: 'POST', body: JSON.stringify({ expectedRevision, seconds, reason }),
    });
  }

  async getTaskJournalComments(id: number) {
    return this.request<TaskJournalComment[]>(`/tasks/${id}/comments`);
  }

  async getTaskCalendarCommentPreview(taskId: number) {
    return this.request<{ comments: TaskJournalComment[]; truncated: boolean }>(
      `/tasks/${taskId}/comments/calendar-preview`, { cache: 'no-store' },
    );
  }

  async revokeTaskCalendarComment(taskId: number, commentId: number) {
    return this.request<TaskJournalComment>(`/tasks/${taskId}/comments/${commentId}/calendar-visibility`, {
      method: 'DELETE',
    });
  }

  async createTaskJournalComment(id: number, text: string, isExternalCalendarVisible = false, clientRequestId?: string) {
    return this.request<TaskJournalComment>(`/tasks/${id}/comments`, {
      method: 'POST',
      body: JSON.stringify({ text, isExternalCalendarVisible, clientRequestId }),
    });
  }

  async createTaskJournalDeadlineChangeRequest(id: number, payload: { requestedDueAt: string; reason?: string | null }) {
    return this.request<TaskJournalComment>(`/tasks/${id}/deadline-change-requests`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getTaskJournalDeadlineChangeRequests(id: number) {
    return this.request<TaskJournalDeadlineChangeRequest[]>(`/tasks/${id}/deadline-change-requests`);
  }

  async getTaskJournalDeadlineChangeRequest(id: number, requestId: number) {
    return this.request<TaskJournalDeadlineChangeRequest>(`/tasks/${id}/deadline-change-requests/${requestId}`);
  }

  async supersedeAppliedDeadlineRequest(id: number, requestId: number) {
    return this.request<TaskJournalDeadlineChangeRequest>(`/tasks/${id}/deadline-change-requests/${requestId}/supersede`, { method: 'POST' });
  }

  async approveTaskJournalDeadlineChangeRequest(id: number, requestId: number, payload: { approvedDueAt: string; comment?: string | null }) {
    return this.request<TaskJournalItem>(`/tasks/${id}/deadline-change-requests/${requestId}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async rejectTaskJournalDeadlineChangeRequest(id: number, requestId: number, payload: { comment: string }) {
    return this.request<TaskJournalItem>(`/tasks/${id}/deadline-change-requests/${requestId}/reject`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getTaskJournalFiles(id: number, options: { latestOnly?: boolean } = {}) {
    const query = options.latestOnly ? '?latestOnly=true' : '';
    return this.request<TaskJournalFile[]>(`/tasks/${id}/files${query}`);
  }

  async getTaskFileUploadStates(id: number, signal?: AbortSignal, options: { uploadKeys?: string[]; pendingOnly?: boolean; page?: number } = {}) {
    const query = new URLSearchParams();
    options.uploadKeys?.forEach((key) => query.append('uploadKeys', key));
    if (options.pendingOnly) query.set('pendingOnly', 'true');
    if (options.page !== undefined) query.set('page', String(options.page));
    const suffix = query.size > 0 ? `?${query}` : '';
    return this.request<TaskFileUploadState[]>(`/tasks/${id}/files/uploads${suffix}`, {
      signal,
      cache: 'no-store',
    });
  }

  async uploadTaskJournalFile(id: number, file: File, documentKey?: string) {
    const form = new FormData();
    form.append('file', file);
    if (documentKey) {
      form.append('documentKey', documentKey);
    }
    const scope = `${id}:${documentKey ?? ''}`;
    const keys = this.taskUploadKeys.get(file) ?? new Map<string, string>();
    const uploadKey = keys.get(scope) ?? createClientRequestId();
    keys.set(scope, uploadKey);
    this.taskUploadKeys.set(file, keys);

    return this.request<TaskJournalFile>(`/tasks/${id}/files`, {
      method: 'POST',
      body: form,
      headers: { 'X-Upload-Key': uploadKey },
      taskUploadReceipt: { taskId: id, uploadKey, actorToken: getAuthToken() },
    });
  }

  async getTaskFileUploadPage(id: number, signal?: AbortSignal, after?: string) {
    const query = new URLSearchParams({ pendingOnly: 'true', includePageInfo: 'true' });
    if (after) query.set('after', after);
    const page = await this.request<TaskFileUploadPage>(`/tasks/${id}/files/uploads?${query}`, { signal, cache: 'no-store' });
    return { ...page, nextCursor: page.nextCursor ?? null };
  }

  getTaskFileUploadKey(id: number, file: File, documentKey?: string) {
    return this.taskUploadKeys.get(file)?.get(`${id}:${documentKey ?? ''}`);
  }

  async downloadTaskJournalFile(taskId: number, fileId: number) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/tasks/${taskId}/files/${fileId}/download`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')),
    };
  }

  async deleteTaskJournalFile(taskId: number, fileId: number) {
    return this.request<void>(`/tasks/${taskId}/files/${fileId}`, { method: 'DELETE' });
  }

  async deleteTaskJournalItem(id: number) {
    return this.request<void>(`/tasks/${id}`, { method: 'DELETE' });
  }

  // ===== Payments (back-compat + расширенные варианты) =====

  // Перегрузки — чтобы не ломать старые вызовы
  async getPayments(): Promise<Payment[]>;
  async getPayments(from?: string, to?: string, clientId?: number): Promise<Payment[]>;
  async getPayments(params?: {
    from?: string;
    to?: string;
    clientId?: number;
    legalEntityId?: number;
    caseId?: number;
    clientRole?: ClientRole;
    excludeInstallmentParents?: boolean;
    sortBy?: PaymentSortKey;
    sortDir?: SortDir;
  }, options?: { signal?: AbortSignal; cache?: RequestCache }): Promise<Payment[]>;
  async getPayments(
    a?: string | {
      from?: string;
      to?: string;
      clientId?: number;
      legalEntityId?: number;
      caseId?: number;
      clientRole?: ClientRole;
      excludeInstallmentParents?: boolean;
      sortBy?: PaymentSortKey;
      sortDir?: SortDir;
    },
    b?: string | { signal?: AbortSignal; cache?: RequestCache },
    c?: number,
  ): Promise<Payment[]> {
    let q = '';
    let signal: AbortSignal | undefined;
    let cache: RequestCache | undefined;
    if (typeof a === 'object') {
      q = buildQuery({
        from: a?.from,
        to: a?.to,
        clientId: a?.clientId,
        legalEntityId: a?.legalEntityId,
        caseId: a?.caseId,
        clientRole: a?.clientRole,
        excludeInstallmentParents: a?.excludeInstallmentParents,
        sortBy: a?.sortBy,
        sortDir: a?.sortDir,
      });
      signal = typeof b === 'object' ? b.signal : undefined;
      cache = typeof b === 'object' ? b.cache : undefined;
    } else {
      // старый сигнатурный стиль: (from?, to?, clientId?)
      q = buildQuery({ from: a, to: typeof b === 'string' ? b : undefined, clientId: c });
    }
    return this.request<Payment[]>(`/payments${q}`, { signal, cache });
  }

  async getPayment(id: number, signal?: AbortSignal) {
    return this.request<Payment>(`/payments/${id}`, { signal, cache: 'no-store' });
  }

  private paymentCreatePorts(): PaymentCreatePorts {
    return {
      register: (body, actor, signal) => this.request('/payments/create-attempts', {
        method: 'POST', body: JSON.stringify(body), expectedStatus: 201, paymentCreateActor: actor, signal,
      }),
      commit: (id, command, actor, signal) => this.request<Payment>(`/payments/create-attempts/${id}/commit`, {
        method: 'POST', body: command, paymentCreateActor: actor, signal,
      }),
      get: (id, actor, signal) => this.request(`/payments/create-attempts/${id}`, { paymentCreateActor: actor, cache: 'no-store', signal }),
      cancel: (id, actor, signal) => this.request(`/payments/create-attempts/${id}/cancel`, {
        method: 'POST', paymentCreateActor: actor, signal,
      }),
      payment: (id, actor, signal) => this.request<Payment>(`/payments/${id}`, { paymentCreateActor: actor, cache: 'no-store', signal }),
    };
  }

  async createPayment(payment: PaymentPayload, context?: PaymentCreateContext) {
    return createPaymentGuarded(payment, context, this.paymentCreatePorts());
  }

  async inspectPaymentCreate(entry: PendingPaymentCreate, cancel = false) {
    return inspectPaymentCreate(entry, this.paymentCreatePorts(), cancel);
  }

  fencePaymentCreateAdoption(entry: PendingPaymentCreate, saved: Payment) {
    return fencePaymentCreateAdoption(entry, saved);
  }

  acknowledgePaymentCreate(entry: PendingPaymentCreate, saved: Payment) {
    return acknowledgePaymentCreate(entry, saved);
  }

  async openPaymentCreate(entry: PendingPaymentCreate) {
    return openCommittedPaymentCreate(entry, this.paymentCreatePorts());
  }

  async updatePayment(id: number, payment: PaymentPayload) {
    return this.request<Payment>(`/payments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payment),
    });
  }

  async updateInvoiceManagedPayment(id: number, payment: PaymentPayload) {
    return this.request<Payment>(`/payments/${id}/invoice-managed`, {
      method: 'PUT',
      body: JSON.stringify(payment),
    });
  }

  async updatePaymentStatus(id: number, status: PaymentStatus, paidDate?: string | null, reason?: string | null) {
    return this.request<Payment>(`/payments/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status, paidDate, reason }),
    });
  }

  async acceptPaymentAdvance(id: number, reason?: string | null) {
    return this.request<Payment>(`/payments/${id}/advance-review/accept`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async ignorePaymentAdvance(id: number, reason?: string | null) {
    return this.request<Payment>(`/payments/${id}/advance-review/ignore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async refundPaymentAdvance(id: number, reason?: string | null) {
    return this.request<Payment>(`/payments/${id}/advance-review/refund`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async getPaymentAdvanceDiagnostics(params?: {
    q?: string;
    from?: string;
    to?: string;
    amount?: number;
    amountTolerance?: number;
    limit?: number;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<PaymentAdvanceReviewDiagnosticsResponse>(`/payments/advance-review/diagnostics${q}`);
  }

  async transferPaymentRemainder(id: number, payment: PaymentPayload, remainderDate: string) {
    return this.request<TransferPaymentRemainderResponse>(`/payments/${id}/partial-remainder`, {
      method: 'PUT',
      body: JSON.stringify({
        payment,
        remainderDate,
      }),
    });
  }

  async getPartialPaymentRemainderCandidates(params?: {
    from?: string;
    to?: string;
    clientId?: number;
    legalEntityId?: number;
    caseId?: number;
    clientRole?: ClientRole;
    type?: PaymentKind;
    includeFuture?: boolean;
    page?: number;
    pageSize?: number;
  }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
    });
    return this.request<PartialPaymentRemainderCandidatesResponse>(`/payments/partial-remainder-candidates${q}`);
  }

  async transferExistingPaymentRemainder(id: number, remainderDate: string, confirmation?: PaymentRemainderConfirmation) {
    return this.request<TransferPaymentRemainderResponse>(`/payments/${id}/partial-remainder/from-existing`, {
      method: 'POST',
      body: JSON.stringify({ remainderDate, ...confirmation }),
    });
  }

  async rollbackPaymentRemainderTransfer(id: number) {
    return this.request<RollbackPaymentRemainderTransferResponse>(`/payments/${id}/partial-remainder/rollback`, {
      method: 'POST',
    });
  }

  async adjustPaymentRemainderTransfer(id: number, paidAmount: number, remainderDate: string) {
    return this.request<TransferPaymentRemainderResponse>(`/payments/${id}/partial-remainder/adjust`, {
      method: 'PUT',
      body: JSON.stringify({
        paidAmount,
        remainderDate,
      }),
    });
  }

  async deletePayment(id: number) {
    return this.request<void>(`/payments/${id}`, { method: 'DELETE' });
  }

  // V1: фильтры/сорт без пагинации
  async getPaymentsV1(params?: {
    from?: string;
    to?: string;
    clientId?: number;
    legalEntityId?: number;
    caseId?: number;
    clientRole?: ClientRole;
    search?: string;
    sortBy?: 'date' | 'amount' | 'createdAt';
    sortDir?: SortDir;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<Payment[]>(`/v1/payments${q}`);
  }

  // V2: пагинация
  async getPaymentsV2(
    params?: {
      from?: string;
      to?: string;
      clientId?: number;
      legalEntityId?: number;
      caseId?: number;
      contractId?: number;
      invoiceId?: number;
      actId?: number;
      clientIds?: string;
      clientRole?: ClientRole;
      excludeInvoiceDocuments?: boolean;
      categoryTokens?: string;
      type?: PaymentKind;
      status?: PaymentStatus;
      partialOnly?: boolean;
      advanceReviewStatus?: PaymentAdvanceReviewStatus;
      minAmount?: number;
      maxAmount?: number;
      search?: string;
      sortBy?: 'date' | 'amount' | 'createdAt';
      sortDir?: SortDir;
      page?: number;
      pageSize?: number;
    },
    options?: { signal?: AbortSignal; cache?: RequestCache },
  ) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
    });
    return this.request<PagedResult<Payment> & { summary: PaymentsListSummary }>(
      `/v2/payments${q}`,
      { signal: options?.signal, cache: options?.cache },
    );
  }

  async exportPaymentsCsv(params?: PaymentsExportParams) {
    const q = buildQuery(params ?? {});
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/v2/payments/export.csv${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/v2/payments/export.csv ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'payments-export.csv',
    };
  }

  async exportPaymentsExcel(params?: PaymentsExportParams) {
    const q = buildQuery(params ?? {});
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/v2/payments/export.xls${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/v2/payments/export.xls ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'payments-export.xls',
    };
  }

  // ===== Clients =====
  async getClients(options?: { signal?: AbortSignal }) {
    return this.request<Client[]>('/clients', {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async getClient(id: number, options?: { signal?: AbortSignal }) {
    return this.request<Client>(`/clients/${id}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getClientStats(id: number): Promise<ClientStats>;
  async getClientStats(id: number, params?: { caseId?: number; clientRole?: ClientRole }): Promise<ClientStats>;
  async getClientStats(id: number, params: { caseId?: number; clientRole?: ClientRole } | undefined, options: { signal?: AbortSignal }): Promise<ClientStats>;
  async getClientStats(id: number, params?: { caseId?: number; clientRole?: ClientRole }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({ caseId: params?.caseId, clientRole: params?.clientRole });
    return this.request<ClientStats>(`/clients/${id}/stats${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getClientCaseFinanceSummaries(id: number, params?: { clientRole?: ClientRole }, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const q = buildQuery(params ?? {});
    return this.request<ClientCaseFinanceSummary[]>(`/clients/${id}/case-finance-summaries${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getLegalEntityCaseFinanceSummaries(id: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseFinanceSummary[]>(`/legal-entities/${id}/case-finance-summaries`, { signal: options?.signal, cache: 'no-store' });
  }

  async getClientBalance(id: number, options?: { signal?: AbortSignal; paymentId?: number }) {
    return this.request<ClientBalanceSummary>(`/clients/${id}/balance${buildQuery({ paymentId: options?.paymentId })}`, { signal: options?.signal, cache: 'no-store', expectedStatus: 200 });
  }

  async getClientBalanceTransactions(id: number, options?: { signal?: AbortSignal }) {
    return this.request<ClientBalanceTransaction[]>(`/clients/${id}/balance/transactions`, { signal: options?.signal, cache: 'no-store', expectedStatus: 200 });
  }

  async applyClientBalance(id: number, payload: { paymentId: number; amount: number; description?: string | null; sourcePaymentId?: number | null }) {
    return this.request<ApplyClientBalanceResult>(`/clients/${id}/balance/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  private readonly assertBalanceActor = (actor: PaymentCreateOwner) => {
    assertPaymentCreateOwner(actor);
    if (actor.apiScope !== API_BASE_URL || !paymentCreateTokenMatches(actor, getAuthToken()))
      throw new ApiHttpFailure(403, 'Пользователь изменился. Проверьте зачёт в своей учётной записи.');
  };

  private balanceApplicationPorts(): BalanceApplicationPorts {
    const canonical = async <T>(path: string, actor: PaymentCreateOwner, signal: AbortSignal): Promise<T> => {
      this.assertBalanceActor(actor);
      const value = await this.request<T>(path, { paymentCreateActor: actor, signal, cache: 'no-store', expectedStatus: 200 });
      this.assertBalanceActor(actor); return value;
    };
    return {
      assertActor: this.assertBalanceActor,
      apply: (entry, command, actor, signal) => this.applyBalanceApplicationManaged(entry.kind, entry.ownerId, entry.requestId, command, actor, signal),
      inspect: (entry, actor, signal) => this.inspectBalanceApplication(entry.kind, entry.ownerId, entry.paymentId, entry.requestId, signal, actor),
      cancel: (entry, actor, signal) => this.cancelBalanceApplication(entry.kind, entry.ownerId, entry.paymentId, entry.requestId, signal, actor),
      payment: (entry, actor, signal) => canonical<Payment>(`/payments/${entry.paymentId}`, actor, signal),
      balance: (entry, actor, signal) => canonical<ClientBalanceSummary>(`/${entry.kind === 'client' ? 'clients' : 'legal-entities'}/${entry.ownerId}/balance`, actor, signal),
    };
  }

  applyClientBalanceGuarded(id: number, payload: BalanceApplicationCommand) {
    return applyBalanceGuarded('client', id, payload, this.balanceApplicationPorts());
  }

  applyLegalEntityBalanceGuarded(id: number, payload: BalanceApplicationCommand) {
    return applyBalanceGuarded('legalEntity', id, payload, this.balanceApplicationPorts());
  }

  pendingBalanceApplications() { return pendingBalanceApplications(this.assertBalanceActor); }

  pendingBalanceApplication(kind: BalanceApplicationOwnerKind, id: number, paymentId: number) {
    return pendingBalanceApplication(kind, id, paymentId, this.assertBalanceActor);
  }

  balanceApplicationInFlight(kind: BalanceApplicationOwnerKind, id: number, paymentId: number) {
    return balanceApplicationInFlight(kind, id, paymentId, this.assertBalanceActor);
  }

  inspectPendingBalanceApplication(entry: PendingBalanceApplication) {
    return inspectBalanceApplication(entry, this.balanceApplicationPorts());
  }

  openAcknowledgedBalanceApplication(entry: PendingBalanceApplication) {
    return openAcknowledgedBalanceApplication(entry, this.balanceApplicationPorts());
  }

  cancelPendingBalanceApplication(entry: PendingBalanceApplication) {
    return cancelBalanceApplication(entry, this.balanceApplicationPorts());
  }

  canContinueBalanceApplication(value: ReadyBalanceApplication) { return canContinueBalanceApplication(value); }

  acknowledgeBalanceApplication(value: ReadyBalanceApplication) { return acknowledgeBalanceApplication(value); }

  private async inspectBalanceApplication(kind: BalanceApplicationOwnerKind, id: number, paymentId: number, requestId: string, signal?: AbortSignal, actor?: PaymentCreateOwner) {
    if (actor) this.assertBalanceActor(actor);
    const path = balanceApplicationInspectionPath(kind, id, paymentId, requestId);
    const value = await this.request<unknown>(path, { signal, cache: 'no-store', paymentCreateActor: actor });
    if (actor) this.assertBalanceActor(actor);
    return parseBalanceApplicationInspection(value, requestId, paymentId);
  }

  async inspectClientBalanceApplication(id: number, paymentId: number, requestId: string, signal?: AbortSignal) {
    return this.inspectBalanceApplication('client', id, paymentId, requestId, signal);
  }

  private async applyBalanceApplicationManaged(kind: BalanceApplicationOwnerKind, id: number, requestId: string, payload: BalanceApplicationCommand, actor: PaymentCreateOwner, signal?: AbortSignal) {
    assertPaymentCreateOwner(actor);
    const command = prepareBalanceApplicationCommand(payload);
    const path = `${balanceApplicationInspectionPath(kind, id, command.paymentId, requestId).split('?')[0]}/apply`;
    const value = await this.request<unknown>(path, {
      method: 'POST', body: JSON.stringify(command), paymentCreateActor: actor, signal, cache: 'no-store', expectedStatus: 200,
    });
    assertPaymentCreateOwner(actor);
    return parseManagedBalanceApplicationResult(value, requestId);
  }

  async applyClientBalanceManaged(id: number, requestId: string, payload: BalanceApplicationCommand, actor: PaymentCreateOwner, signal?: AbortSignal) {
    return this.applyBalanceApplicationManaged('client', id, requestId, payload, actor, signal);
  }

  async applyLegalEntityBalanceManaged(id: number, requestId: string, payload: BalanceApplicationCommand, actor: PaymentCreateOwner, signal?: AbortSignal) {
    return this.applyBalanceApplicationManaged('legalEntity', id, requestId, payload, actor, signal);
  }

  async inspectLegalEntityBalanceApplication(id: number, paymentId: number, requestId: string, signal?: AbortSignal) {
    return this.inspectBalanceApplication('legalEntity', id, paymentId, requestId, signal);
  }

  private async cancelBalanceApplication(kind: BalanceApplicationOwnerKind, id: number, paymentId: number, requestId: string, signal?: AbortSignal, actor?: PaymentCreateOwner) {
    if (actor) this.assertBalanceActor(actor);
    const path = `${balanceApplicationInspectionPath(kind, id, paymentId, requestId).split('?')[0]}/cancel`;
    const value = await this.request<unknown>(path, {
      method: 'POST', body: JSON.stringify({ paymentId }), signal, cache: 'no-store', expectedStatus: 200, paymentCreateActor: actor,
    });
    if (actor) this.assertBalanceActor(actor);
    const status = parseBalanceApplicationInspection(value, requestId, paymentId);
    if (status.state === 'Unconfirmed') throw new Error('Отмена зачёта ещё не подтверждена. Проверьте результат перед новым зачётом.');
    return status;
  }

  async cancelClientBalanceApplication(id: number, paymentId: number, requestId: string, signal?: AbortSignal) {
    return this.cancelBalanceApplication('client', id, paymentId, requestId, signal);
  }

  async cancelLegalEntityBalanceApplication(id: number, paymentId: number, requestId: string, signal?: AbortSignal) {
    return this.cancelBalanceApplication('legalEntity', id, paymentId, requestId, signal);
  }

  async getLegalEntityBalance(id: number, options?: { signal?: AbortSignal; paymentId?: number }) {
    return this.request<ClientBalanceSummary>(`/legal-entities/${id}/balance${buildQuery({ paymentId: options?.paymentId })}`, { signal: options?.signal, cache: 'no-store', expectedStatus: 200 });
  }

  async getLegalEntityBalanceTransactions(id: number, options?: { signal?: AbortSignal }) {
    return this.request<ClientBalanceTransaction[]>(`/legal-entities/${id}/balance/transactions`, { signal: options?.signal, cache: 'no-store', expectedStatus: 200 });
  }

  async applyLegalEntityBalance(id: number, payload: { paymentId: number; amount: number; description?: string | null; sourcePaymentId?: number | null }) {
    return this.request<ApplyClientBalanceResult>(`/legal-entities/${id}/balance/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getClientCaseExpenseDetails(
    id: number,
    params?: { caseId?: number; clientRole?: ClientRole },
  ) {
    const q = buildQuery(params ?? {});
    return this.request<ClientCaseExpenseDetail[]>(`/clients/${id}/case-expense-details${q}`);
  }

  async createClient(client: ClientInput) {
    return this.request<Client>('/clients', { method: 'POST', body: JSON.stringify(client) });
  }

  async updateClient(id: number, client: ClientInput) {
    return this.request<Client>(`/clients/${id}`, { method: 'PUT', body: JSON.stringify(client) });
  }

  async deleteClient(id: number) {
    return this.request<void>(`/clients/${id}`, { method: 'DELETE' });
  }

  async deleteClients(ids: number[]) {
    const normalized = Array.from(new Set(ids.filter((id) => Number.isFinite(id) && id > 0)));
    if (normalized.length === 1) {
      await this.deleteClient(normalized[0]);
      return { deleted: 1 };
    }

    return this.request<{ deleted: number }>('/clients/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids: normalized }),
    });
  }

  async changeClientsResponsible(ids: number[], responsibleUserId: number) {
    return this.request<{ updated: number; responsibleUserId: number }>('/clients/change-responsible', {
      method: 'POST',
      body: JSON.stringify({ ids, responsibleUserId }),
    });
  }

  async getClientPassport(clientId: number) {
    return this.request<ClientPassport | null>(`/clients/${clientId}/passport`, { method: 'GET' });
  }

  async upsertClientPassport(clientId: number, payload: ClientPassportInput) {
    return this.request<ClientPassport>(`/clients/${clientId}/passport`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getClientPowersOfAttorney(clientId: number, options?: { signal?: AbortSignal }) {
    return this.request<PowerOfAttorney[]>(`/clients/${clientId}/powers-of-attorney`, { signal: options?.signal, cache: 'no-store' });
  }

  async createClientPowerOfAttorney(clientId: number, payload: PowerOfAttorneyInput) {
    return this.request<PowerOfAttorney>(`/clients/${clientId}/powers-of-attorney`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateClientPowerOfAttorney(clientId: number, id: number, payload: PowerOfAttorneyInput) {
    return this.request<PowerOfAttorney>(`/clients/${clientId}/powers-of-attorney/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteClientPowerOfAttorney(clientId: number, id: number) {
    return this.request<void>(`/clients/${clientId}/powers-of-attorney/${id}`, { method: 'DELETE' });
  }

  async getOkinDictionary(
    params?: { search?: string; limit?: number },
    options?: { signal?: AbortSignal },
  ) {
    const query = buildQuery({ search: params?.search, limit: params?.limit ?? 30 });
    return this.request<ClientReferenceItem[]>(`/client-reference-data/okin${query}`, {
      signal: options?.signal,
    });
  }

  async getOksoDictionary(
    params?: { search?: string; limit?: number },
    options?: { signal?: AbortSignal },
  ) {
    const query = buildQuery({ search: params?.search, limit: params?.limit ?? 30 });
    return this.request<ClientReferenceItem[]>(`/client-reference-data/okso${query}`, {
      signal: options?.signal,
    });
  }

  async getOkpdtrDictionary(
    params?: { search?: string; limit?: number },
    options?: { signal?: AbortSignal },
  ) {
    const query = buildQuery({ search: params?.search, limit: params?.limit ?? 30 });
    return this.request<ClientReferenceItem[]>(`/client-reference-data/okpdtr${query}`, {
      signal: options?.signal,
    });
  }

  // ===== Legal entities =====
  async getLegalEntities(params?: { search?: string; counterpartyRole?: 'client' | 'supplier' }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      search: params?.search,
      counterpartyRole: params?.counterpartyRole,
    });
    return this.request<LegalEntitySummary[]>(`/legal-entities${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getLegalEntityDirectoryPage(
    params?: { search?: string; page?: number; pageSize?: number; counterpartyRole?: 'client' | 'supplier' },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      search: params?.search,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
      counterpartyRole: params?.counterpartyRole,
    });
    return this.request<PagedResult<LegalEntityDirectoryItem>>(`/legal-entities/directory${q}`, {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async getLegalEntitiesPaged(
    params?: { search?: string; page?: number; pageSize?: number; counterpartyRole?: 'client' | 'supplier' },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      search: params?.search,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
      counterpartyRole: params?.counterpartyRole,
    });
    return this.request<PagedResult<LegalEntitySummary>>(`/legal-entities/paged${q}`, {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async getLegalEntity(id: number, options?: { signal?: AbortSignal }) {
    return this.request<LegalEntityDetail>(`/legal-entities/${id}`, { cache: 'no-store', signal: options?.signal });
  }

  async getCompanyProfileLegalEntity() {
    return this.request<LegalEntityDetail>('/legal-entities/company-profile', { cache: 'no-store' });
  }

  async getReconciliationCompanyParty(clientId: number, options?: { companyId?: number; signal?: AbortSignal }) {
    return this.request<ReconciliationCompanyParty>(`/own-companies/reconciliation-party${buildQuery({ clientId, companyId: options?.companyId })}`,
      { signal: options?.signal, cache: 'no-store' });
  }

  async getReconciliationCompanyOptions(clientId: number, signal: AbortSignal) {
    return this.request<{ id: number; shortName: string }[]>(`/own-companies/reconciliation-company-options${buildQuery({ clientId })}`,
      { signal, cache: 'no-store' });
  }

  async getClientReconciliationLateReceipts(clientId: number, companyId: number, page: number, signal: AbortSignal) {
    return this.request<PagedResult<import('../types').ClientReconciliationLateReceipt>>(
      `/clients/${clientId}/reconciliation/late-receipts${buildQuery({ companyId, page, pageSize: 200 })}`,
      { signal, cache: 'no-store' },
    );
  }

  async getClientReconciliationVersions(clientId: number, companyId: number, contractId: number, signal: AbortSignal) {
    return this.request<import('../types').ClientReconciliationVersion[]>(
      `/clients/${clientId}/reconciliation/versions${buildQuery({ companyId, contractId })}`,
      { signal, cache: 'no-store' },
    );
  }

  async saveClientReconciliationVersion(clientId: number, payload: import('../types').SaveClientReconciliationVersion) {
    return this.request<import('../types').ClientReconciliationVersion>(`/clients/${clientId}/reconciliation/versions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getClientReconciliationEmailPreview(clientId: number, companyId: number, contractId: number, versionId: string) {
    return this.request<import('../types').ClientReconciliationEmailPreview>(
      `/clients/${clientId}/reconciliation/versions/${encodeURIComponent(versionId)}/email-preview${buildQuery({ companyId, contractId })}`,
      { cache: 'no-store' },
    );
  }

  async sendClientReconciliationEmail(clientId: number, companyId: number, contractId: number,
    versionId: string, attemptId: string, recipient: string, previousAttemptId?: string | null) {
    return this.request<import('../types').ClientReconciliationEmailDelivery>(
      `/clients/${clientId}/reconciliation/versions/${encodeURIComponent(versionId)}/email`,
      { method: 'POST', body: JSON.stringify({ companyId, contractId, attemptId, recipient, previousAttemptId }) },
    );
  }

  async getReconciliationSignatureCases(clientId: number, companyId: number, contractId: number, versionId: string,
    search: string, page: number, signal: AbortSignal) {
    return this.request<{ items: ContractTerminationCase[]; hasMore: boolean }>(
      `/clients/${clientId}/reconciliation/versions/${encodeURIComponent(versionId)}/signature-cases${buildQuery({ companyId, contractId, search, page })}`,
      { signal, cache: 'no-store' },
    );
  }

  async recordReconciliationSignature(clientId: number, companyId: number, contractId: number, versionId: string,
    caseId: number, documentId: number, documentVersion: number) {
    return this.request<import('../types').ClientReconciliationSignature>(
      `/clients/${clientId}/reconciliation/versions/${encodeURIComponent(versionId)}/signature`,
      { method: 'POST', body: JSON.stringify({ companyId, contractId, caseId, documentId, documentVersion, confirmedSigned: true }) },
    );
  }

  async downloadClientReconciliationVersion(clientId: number, companyId: number, contractId: number, versionId: string) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/clients/${clientId}/reconciliation/versions/${encodeURIComponent(versionId)}/pdf${buildQuery({ companyId, contractId })}`, {
      cache: 'no-store',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!response.ok) {
      throw new Error(await extractResponseErrorMessage(response) || `HTTP ${response.status}`);
    }
    return response.blob();
  }

  async getMainCompanySettings() {
    return this.request<MainCompanySettingsDto>('/legal-entities/main-companies/settings');
  }

  async updateMainCompanySettings(payload: UpdateMainCompanySettingsRequest) {
    return this.request<MainCompanySettingsDto>('/legal-entities/main-companies/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async setCompanyProfileLegalEntity(id: number) {
    return this.request<LegalEntityDetail>(`/legal-entities/company-profile/main/${id}`, {
      method: 'PUT',
    });
  }

  async getBanks(params?: { search?: string }) {
    const q = buildQuery({ search: params?.search });
    return this.request<BankDto[]>(`/banks${q}`);
  }

  async getBank(id: number) {
    return this.request<BankDto>(`/banks/${id}`);
  }

  async createBank(payload: BankUpsertRequest) {
    return this.request<BankDto>('/banks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateBank(id: number, payload: BankUpsertRequest) {
    return this.request<BankDto>(`/banks/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteBank(id: number) {
    return this.request<void>(`/banks/${id}`, { method: 'DELETE' });
  }

  async getCompanyRequisitesCheck(companyId: number, signal?: AbortSignal) {
    return this.request<RequisitesCheck>(`/legal-entities/${companyId}/requisites-check`, { signal, cache: 'no-store' });
  }

  async getBankConnections(companyId: number) {
    return this.request<BankConnectionItem[]>(`/bank-connections?companyId=${companyId}`);
  }

  async getCompanyBankAccountMatches(companyId: number, connectionId: number, signal?: AbortSignal) {
    return parseCompanyBankMatchReport(await this.request<unknown>(`/bank-connections/${connectionId}/profile-account-matches`,
      { signal, cache: 'no-store', expectedStatus: 200 }), companyId, connectionId);
  }

  async bindCompanyBankAccount(connectionId: number, payload: { bankAccountId: number; profileAccountId: string; expectedVersion: string }, signal?: AbortSignal) {
    return parseCompanyBankBindingReceipt(await this.request<unknown>(`/bank-connections/${connectionId}/profile-account-bindings`,
      { method: 'POST', body: JSON.stringify(payload), signal, cache: 'no-store', expectedStatus: 200 }), 'Bound');
  }

  async revokeCompanyBankAccount(connectionId: number, bindingId: number, expectedVersion: string, signal?: AbortSignal) {
    return parseCompanyBankBindingReceipt(await this.request<unknown>(`/bank-connections/${connectionId}/profile-account-bindings/${bindingId}/revoke`,
      { method: 'POST', body: JSON.stringify({ expectedVersion }), signal, cache: 'no-store', expectedStatus: 200 }), 'Revoked', bindingId);
  }

  async syncBankConnectionAccounts(connectionId: number) {
    return this.request<{ added: number; updated: number; skipped: number; error?: string | null }>(
      `/bank-connections/${connectionId}/sync-accounts`,
      { method: 'POST' },
    );
  }

  async syncBankConnectionStatements(connectionId: number, period: BankStatementPeriodRequest) {
    return this.request<BankStatementRun>(`/bank-connections/${connectionId}/sync-statements`, {
      method: 'POST',
      body: JSON.stringify(period),
    });
  }

  async syncBankAccountStatement(accountId: number, period: BankStatementPeriodRequest) {
    return this.request<BankStatementRun>(`/bank-connections/accounts/${accountId}/sync-statement`, {
      method: 'POST',
      body: JSON.stringify(period),
    });
  }

  async updateBankAccountSettings(
    accountId: number,
    payload: { isDefault?: boolean; isHidden?: boolean; statementsEnabled?: boolean },
  ) {
    return this.request<BankAccountItem>(`/bank-connections/accounts/${accountId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async getBankSyncLogs(connectionId: number, page = 1, pageSize = 20) {
    return this.request<BankSyncLogPage>(`/bank-connections/${connectionId}/logs?page=${page}&pageSize=${pageSize}`);
  }

  async getTaxRegisterBook(companyId: number, year: number, page = 1, pageSize = 100) {
    return this.request<TaxRegisterBook>(`/tax-register/book${buildQuery({ companyId, year, page, pageSize })}`);
  }

  async getTaxRegisterJournal(
    companyId: number,
    params: { from?: string; to?: string; action?: string; page?: number; pageSize?: number } = {},
  ) {
    return this.request<TaxRegisterJournalPage>(`/tax-register/journal${buildQuery({ companyId, ...params })}`);
  }

  async getTaxRegisterDrafts(companyId: number, year: number, page = 1) {
    return this.request<TaxRegisterEntryPage>(
      `/tax-register/entries?companyId=${companyId}&year=${year}&status=Draft&pageSize=200&page=${page}`,
    );
  }

  async createTaxRegisterEntry(payload: TaxRegisterEntryInput) {
    return this.request<TaxRegisterEntryItem>('/tax-register/entries', { method: 'POST', body: JSON.stringify(payload) });
  }

  async approveTaxRegisterEntry(id: number) {
    return this.request<TaxRegisterEntryItem>(`/tax-register/entries/${id}/approve`, { method: 'POST' });
  }

  async archiveTaxRegisterEntry(id: number) {
    return this.request<TaxRegisterEntryItem>(`/tax-register/entries/${id}/archive`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async correctTaxRegisterEntry(id: number, reason: string) {
    return this.request<TaxRegisterEntryItem>(`/tax-register/entries/${id}/correct`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async closeTaxRegisterYear(companyId: number, year: number) {
    return this.request<{ year: number; closedAt: string; dataHash: string }>(
      `/tax-register/close-year?companyId=${companyId}&year=${year}`,
      { method: 'POST' },
    );
  }

  async downloadTaxRegisterExport(companyId: number, year: number, format: 'csv' | 'xlsx' = 'csv') {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/tax-register/book/export.${format}?companyId=${companyId}&year=${year}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async getSalesRequestStatuses() {
    return this.request<SalesRequestStatusItem[]>('/requests/statuses');
  }

  async getSalesRequests(params: { statusId?: number; source?: string; responsibleUserId?: number; q?: string; closed?: boolean; page?: number; pageSize?: number }) {
    return this.request<SalesRequestPage>(`/requests${buildQuery(params)}`);
  }

  async getSalesRequest(id: number) {
    return this.request<SalesRequestDetail>(`/requests/${id}`);
  }

  async getSalesRequestServiceInvoice(id: number) {
    return this.request<{ state: 'none' | 'available' | 'unavailable'; invoice: SalesRequestInvoiceCandidate | null; allocationAmount?: number | null }>(`/requests/${id}/service-invoice`);
  }

  async getSalesRequestInvoiceCandidates(id: number, search: string, afterInvoiceId = 0) {
    return this.request<{ items: SalesRequestInvoiceCandidate[]; hasMore: boolean }>(`/requests/${id}/invoice-candidates${buildQuery({ search, afterInvoiceId, take: 20 })}`);
  }

  async setSalesRequestServiceInvoice(id: number, version: number, invoiceId: number | null, allocationAmount: number | null = null) {
    return this.request<SalesRequestItem>(`/requests/${id}/service-invoice`, {
      method: 'PUT', body: JSON.stringify(invoiceId === null ? { version, remove: true } : { version, invoiceId, allocationAmount }),
    });
  }

  async searchSalesRequestClients(q: string) {
    return this.request<SalesRequestClientOption[]>(`/requests/clients/search${buildQuery({ q })}`);
  }

  async getSalesRequestClientCases(clientId: number, skip = 0, take = 20) {
    return this.request<SalesRequestClientCasePage>(`/requests/clients/${clientId}/cases${buildQuery({ skip, take })}`);
  }

  async createSalesRequest(payload: SalesRequestCreateInput) {
    return this.request<SalesRequestItem>('/requests', { method: 'POST', body: JSON.stringify(payload) });
  }

  async updateSalesRequest(id: number, payload: { version: number; amount?: number; comment?: string; summary?: string; responsibleUserId?: number; type?: string; source?: string }) {
    return this.request<SalesRequestItem>(`/requests/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
  }

  async transitionSalesRequest(
    id: number,
    payload: { toStatusId: number; version: number; paidPaymentId?: number; forceCloseTasks?: boolean; comment?: string },
  ) {
    return this.request<SalesRequestItem>(`/requests/${id}/transition`, { method: 'POST', body: JSON.stringify(payload) });
  }

  async createSalesRequestTask(id: number, payload: { assigneeUserId: number; title: string; dueAt?: string }) {
    return this.request<SalesRequestDetail['tasks'][number]>(`/requests/${id}/tasks`, { method: 'POST', body: JSON.stringify(payload) });
  }

  async saveSalesRequestStatus(id: number | null, payload: { title?: string; finalKind?: string; sortOrder?: number; isActive?: boolean; autoAdvanceToStatusId?: number; clearAutoAdvance?: boolean; slaMinutes?: number; clearSla?: boolean }) {
    return this.request<SalesRequestStatusItem>(id ? `/requests/statuses/${id}` : '/requests/statuses', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
  }

  async replaceSalesRequestRules(statusId: number, rules: Array<{ title: string; assigneeUserId?: number | null; dueInMinutes: number; amountGreaterThan?: number | null; source?: string | null; requestType?: string | null }>) {
    return this.request<SalesRequestStatusItem['rules']>(`/requests/statuses/${statusId}/rules`, {
      method: 'PUT',
      body: JSON.stringify({ rules }),
    });
  }

  async getSalesRequestJournal(params: { kind?: string; from?: string; to?: string; page: number; pageSize: number }) {
    return this.request<{
      total: number;
      page: number;
      pageSize: number;
      items: Array<SalesRequestDetail['events'][number] & { salesRequestId: number }>;
    }>(`/requests/journal${buildQuery(params)}`);
  }

  async getSalesRequestReport(from: string, to: string) {
    return this.request<SalesRequestReport>(`/requests/report${buildQuery({ from, to })}`);
  }

  async getOwnCompanyOptions() {
    return this.request<OwnCompanyOption[]>('/own-companies/options');
  }

  async getDocumentSellerSnapshotPolicy(): Promise<DocumentSellerSnapshotTiming> {
    const result = await this.request<{ timing: unknown }>('/own-companies/snapshot-policy');
    if (result.timing !== 'first-file' && result.timing !== 'on-create') {
      throw new Error('Не удалось определить правило фиксации реквизитов документа.');
    }
    return result.timing;
  }

  async setInvoiceSeller(invoiceId: number, payload: { companyId: number | null; branchId: number | null }) {
    return this.request<DocumentSellerSelection>(`/invoices/${invoiceId}/seller`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async setContractSeller(contractId: number, payload: { companyId: number | null; branchId: number | null }) {
    return this.request<DocumentSellerSelection>(`/contracts/${contractId}/seller`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async setActSeller(actId: number, payload: { companyId: number | null; branchId: number | null }) {
    return this.request<DocumentSellerSelection>(`/acts/${actId}/seller`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCompanyBranches(companyId: number, includeArchived = false, signal?: AbortSignal) {
    const query = includeArchived ? '?includeArchived=true' : '';
    return this.request<CompanyBranch[]>(`/legal-entities/${companyId}/branches${query}`, { signal, cache: 'no-store' });
  }

  async createCompanyBranch(companyId: number, payload: CompanyBranchInput) {
    return this.request<CompanyBranch>(`/legal-entities/${companyId}/branches`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCompanyBranch(companyId: number, branchId: number, payload: CompanyBranchInput) {
    return this.request<CompanyBranch>(`/legal-entities/${companyId}/branches/${branchId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createLegalEntity(payload: LegalEntityInput) {
    return this.request<LegalEntityDetail>('/legal-entities', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateLegalEntity(id: number, payload: LegalEntityInput) {
    return this.request<LegalEntityDetail>(`/legal-entities/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteLegalEntity(id: number) {
    return this.request<void>(`/legal-entities/${id}`, { method: 'DELETE' });
  }

  async suggestLegalEntities(payload: {
    query?: string;
    inn?: string;
    limit?: number;
  }) {
    return this.request<LegalEntitySuggestion[]>(`/legal-entities/suggest`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async findLegalEntityById(payload: { query: string; kpp?: string }, options: { signal?: AbortSignal } = {}) {
    return this.request<LegalEntityDadataDetails>(`/legal-entities/find-by-id`, {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: options.signal,
      cache: 'no-store',
    });
  }


  async migrateLegacyLegalEntityAddresses(validateWithDadata = true) {
    return this.request<LegacyAddressMigrationResult>('/legal-entities/migrate-legacy-addresses', {
      method: 'POST',
      body: JSON.stringify({ validateWithDadata }),
    });
  }

  async getSimpleDictionaryDuplicates(kind: 'countries' | 'base-currencies' | 'service-languages' | 'service-categories' | 'organization-forms' | 'timezones' | 'tax-systems' | 'tax-system-modes' | 'invoice-units' | 'invoice-item-names') {
    return this.request<SimpleDictionaryDuplicateGroup[]>(`/dictionaries/simple/${kind}/duplicates`);
  }

  async mergeSimpleDictionaryDuplicates(
    kind: 'countries' | 'base-currencies' | 'service-languages' | 'service-categories' | 'organization-forms' | 'timezones' | 'tax-systems' | 'tax-system-modes' | 'invoice-units' | 'invoice-item-names',
    payload: MergeSimpleDictionaryDuplicatesPayload,
  ) {
    return this.request<SimpleDictionaryMergeResult>(`/dictionaries/simple/${kind}/merge`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }


  async cleanAddress(address: string, signal?: AbortSignal) {
    return this.request<CleanedAddress>('/clients/dadata/clean-address', {
      method: 'POST',
      body: JSON.stringify({ address }),
      signal,
    });
  }


  async getDadataIntegrationSettings() {
    return this.request<DadataIntegrationSettingsDto>('/integrations/dadata/settings');
  }


  async updateDadataIntegrationSettings(payload: UpdateDadataIntegrationSettingsRequest) {
    return this.request<DadataIntegrationSettingsDto>('/integrations/dadata/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }


  async suggestClientAddresses(query: string, limit = 7, signal?: AbortSignal) {
    return this.request<DadataAddressSuggestion[]>(`/clients/dadata/suggest-address`, {
      method: 'POST',
      body: JSON.stringify({ query, limit }),
      signal,
    });
  }

  // Доп: V1/V2 клиенты (на будущее, не ломает текущее)
  async getClientsV1(params?: {
    search?: string;
    isActive?: boolean;
    sortBy?: 'name' | 'createdAt';
    sortDir?: SortDir;
    limit?: number;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<Client[]>(`/v1/clients${q}`);
  }

  async getClientsV2(
    params?: {
      search?: string;
      isActive?: boolean;
      sortBy?: 'name' | 'createdAt';
      sortDir?: SortDir;
      page?: number;
      pageSize?: number;
      counterpartyRole?: 'client' | 'supplier';
      [key: string]: string | number | boolean | undefined;
    },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
    });
    return this.request<PagedResult<Client>>(`/v2/clients${q}`, {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  // ===== Cases (совмещение старого и нового вызова) =====

  // Перегрузки совместимости
  async getCases(): Promise<ClientCase[]>;
  async getCases(clientId?: number): Promise<ClientCase[]>;
  async getCases(params?: { clientId?: number; legalEntityId?: number }): Promise<ClientCase[]>;
  async getCases(a?: number | { clientId?: number; legalEntityId?: number }) {
    let q = '';
    if (typeof a === 'object') {
      q = buildQuery({ clientId: a?.clientId, legalEntityId: a?.legalEntityId });
    } else {
      q = buildQuery({ clientId: a });
    }
    return this.request<ClientCase[]>(`/cases${q}`);
  }

  async getCase(id: number) {
    return this.request<ClientCase>(`/cases/${id}`);
  }

  async createCase(model: Omit<ClientCase, 'id' | 'createdAt' | 'payments'>) {
    return this.request<ClientCase>('/cases', { method: 'POST', body: JSON.stringify(model) });
  }

  async createCaseV2(model: Omit<ClientCase, 'id' | 'createdAt' | 'payments'>) {
    return this.request<ClientCase>('/v2/cases', { method: 'POST', body: JSON.stringify(model) });
  }

  async getCaseV2(id: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCase>(`/v2/cases/${id}`, { signal: options?.signal, cache: 'no-store' });
  }

  async reviewCasePosition(id: number, expectedStrategy: string) {
    return this.request<{ positionReviewedAt: string; positionReviewedByUserId: number | null; positionReviewedByName: string }>(`/v2/cases/${id}/position-review/checked`, {
      method: 'POST', body: JSON.stringify({ expectedStrategy }),
    });
  }

  async getCasePositionTemplates(options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<CasePositionTemplateListDto>('/v2/cases/position-templates', { signal: options?.signal, cache: 'no-store' });
  }

  async createCasePositionTemplate(payload: { title: string; text: string; scope: 'shared' | 'personal' }) {
    return this.request<CasePositionTemplateDto>('/v2/cases/position-templates', {
      method: 'POST', body: JSON.stringify(payload),
    });
  }

  async updateCasePositionTemplate(id: number, payload: { title: string; text: string; scope: 'shared' | 'personal' }) {
    return this.request<CasePositionTemplateDto>(`/v2/cases/position-templates/${id}`, {
      method: 'PUT', body: JSON.stringify(payload),
    });
  }

  async archiveCasePositionTemplate(id: number) {
    return this.request<void>(`/v2/cases/position-templates/${id}`, { method: 'DELETE' });
  }

  async confirmNextHearing(id: number, expectedNextHearingAt: string) {
    return this.request<{ nextHearingConfirmedForAt: string; nextHearingConfirmedAt: string; nextHearingConfirmedByUserId: number | null; nextHearingConfirmedByName: string }>(`/v2/cases/${id}/next-hearing-confirmation/checked`, {
      method: 'POST', body: JSON.stringify({ expectedNextHearingAt }),
    });
  }

  async updateCaseV2(id: number, model: Omit<ClientCase, 'id' | 'createdAt' | 'payments'>, original: ClientCase) {
    if (!original || original.id !== id) throw new Error('Обновите карточку дела перед сохранением.');
    const expectedSource = Object.fromEntries(Object.entries(original).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value)));
    return this.request<ClientCase>(`/v2/cases/${id}/checked`, { method: 'PUT', body: JSON.stringify({ ...model, expectedSource }) });
  }

  async updateCaseControl(id: number, isUnderControl: boolean) {
    return this.request<ClientCase>(`/v2/cases/${id}/control`, {
      method: 'PATCH',
      body: JSON.stringify({ isUnderControl }),
    });
  }

  async updateCase(id: number, model: Omit<ClientCase, 'id' | 'createdAt' | 'payments'>, original: ClientCase) {
    if (!original || original.id !== id) throw new Error('Обновите карточку дела перед сохранением.');
    const expectedSource = Object.fromEntries(Object.entries(original).filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value)));
    return this.request<ClientCase>(`/cases/${id}/checked`, { method: 'PUT', body: JSON.stringify({ ...model, expectedSource }) });
  }

  async deleteCase(id: number) {
    return this.request<void>(`/cases/${id}`, { method: 'DELETE' });
  }

  // V1/V2 для дел (опционально)
  async getCasesV1(params?: {
    clientId?: number;
    legalEntityId?: number;
    status?: string; // если у тебя есть строгий тип, замени тут string на него
    search?: string;
    sortBy?: 'createdAt' | 'title' | 'status';
    sortDir?: SortDir;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<ClientCase[]>(`/v1/cases${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getCasesV2(params?: CasesRegistryQueryParams & {
    courtOnly?: boolean;
    scheduledOnly?: boolean;
    timeZoneId?: string;
    courtState?: 'all' | 'upcoming' | 'soon' | 'overdue' | 'without-hearing' | 'under-control' | string;
    courtInstance?: 'first' | 'appeal' | 'cassation' | 'supervision' | 'supreme' | string;
    ourCourtRole?: string;
    minClaimAmount?: number;
    maxClaimAmount?: number;
    includeStatusSummary?: boolean;
    includeSelectionIds?: boolean;
    includeContractNumbers?: boolean;
    page?: number;
    pageSize?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
    });
    return this.request<PagedResult<ClientCase> & {
      canFilterActivity?: boolean;
      statusCounts?: Record<string, number>;
      selectionIds?: number[];
    }>(`/v2/cases${q}`, {
      signal: options?.signal,
    });
  }

  async getCourtCasesRegistrySummary(params?: {
    status?: string;
    search?: string;
    responsibleUserId?: number;
    scope?: 'all' | 'active' | 'archive' | 'mine' | string;
    courtState?: 'all' | 'upcoming' | 'soon' | 'overdue' | 'without-hearing' | 'under-control' | string;
    ourCourtRole?: string;
    minClaimAmount?: number;
    maxClaimAmount?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CourtCasesRegistrySummary>(`/v2/cases/court-registry-summary${q}`, {
      signal: options?.signal,
    });
  }

  async getCourtReportOverview(params?: {
    search?: string;
    responsibleUserId?: number;
    caseType?: string;
    courtState?: string;
    courtInstance?: string;
    ourCourtRole?: string;
    minClaimAmount?: number;
    maxClaimAmount?: number;
    from?: string;
    toExclusive?: string;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CourtReportOverview>(`/v2/cases/court-report-overview${q}`, {
      signal: options?.signal,
    });
  }

  async getCourtWorkload(caseId?: number, options?: { signal?: AbortSignal }) {
    const q = buildQuery(caseId ? { caseId } : {});
    return this.request<CourtWorkload[]>(`/v2/cases/court-workload${q}`, { signal: options?.signal });
  }

  async assignCourtCase(caseId: number, userId: number) {
    return this.request<{ caseId: number; responsibleUserId: number }>(`/v2/cases/${caseId}/court-assignee`, {
      method: 'PATCH', body: JSON.stringify({ userId }),
    });
  }

  async getTomorrowCourtHearings(options?: { signal?: AbortSignal }) {
    return this.request<CourtTomorrowHearing[]>('/v2/cases/court-hearings/tomorrow', {
      signal: options?.signal,
    });
  }

  async getTomorrowCourtHearingsPage(options?: { cursor?: string; signal?: AbortSignal }) {
    const query = buildQuery({ cursor: options?.cursor });
    return this.request<{ items: CourtTomorrowHearing[]; nextCursor: string | null; date: string }>(
      `/v2/cases/court-hearings/tomorrow/page${query}`, { signal: options?.signal, cache: 'no-store' },
    );
  }

  async getExpiringCaseAppeals(options?: { signal?: AbortSignal }) {
    return this.request<ExpiringCaseAppeal[]>('/v2/cases/appeal-deadlines/expiring', {
      signal: options?.signal,
    });
  }

  async createCaseAppealTask(caseId: number, dates: { courtDecisionAt: string; appealDeadlineAt: string }) {
    return this.request<CaseAppealDecision>(`/v2/cases/${caseId}/appeal-decision`, {
      method: 'POST',
      body: JSON.stringify({ ...dates, choice: 'appeal' }),
    });
  }

  async getCurrentCaseAppealDecision(caseId: number, options?: { signal?: AbortSignal; expectedCourtDecisionAt?: string; expectedAppealDeadlineAt?: string }) {
    options?.signal?.throwIfAborted();
    const query = buildQuery({ expectedCourtDecisionAt: options?.expectedCourtDecisionAt, expectedAppealDeadlineAt: options?.expectedAppealDeadlineAt });
    const decision = await this.request<CaseAppealDecision | undefined>(`/v2/cases/${caseId}/appeal-decision${query}`, { signal: options?.signal, cache: 'no-store' });
    return decision ?? null;
  }

  async remindCaseAppealAssignee(caseId: number, dates: { courtDecisionAt: string; appealDeadlineAt: string }) {
    return this.request<CaseAppealReminder>(`/v2/cases/${caseId}/appeal-reminder`, {
      method: 'POST',
      body: JSON.stringify(dates),
    });
  }

  exportCasesRegistryCsv(params?: CasesRegistryQueryParams, selectedIds?: readonly number[], signal?: AbortSignal) {
    return this.exportRegistryFile('csv', params, selectedIds, signal);
  }

  exportCasesRegistryExcel(params?: CasesRegistryQueryParams, selectedIds?: readonly number[], signal?: AbortSignal) {
    return this.exportRegistryFile('xls', params, selectedIds, signal);
  }

  exportCasesRegistryPdf(params?: CasesRegistryQueryParams, selectedIds?: readonly number[], signal?: AbortSignal) {
    return this.exportRegistryFile('pdf', params, selectedIds, signal);
  }

  private async exportRegistryFile(
    extension: 'csv' | 'xls' | 'pdf', params?: CasesRegistryQueryParams, selectedIds?: readonly number[], signal?: AbortSignal,
  ) {
    const token = getAuthToken();
    const route = `/v2/cases/${selectedIds ? 'export-selected' : 'export'}.${extension}`;
    const query = selectedIds ? '' : buildQuery(params ?? {});
    const headers = new Headers(token ? { Authorization: `Bearer ${token}` } : undefined);
    if (selectedIds) headers.set('Content-Type', 'application/json');

    const response = await fetch(`${API_BASE_URL}${route}${query}`, {
      method: selectedIds ? 'POST' : 'GET',
      headers,
      signal,
      body: selectedIds ? JSON.stringify({ ids: selectedIds, sortBy: params?.sortBy, sortDir: params?.sortDir }) : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}${route} ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        `cases-registry${selectedIds ? '-selected' : ''}.${extension}`,
    };
  }

  async getTaskPlanningPrintSettings(options?: Pick<RequestInit, 'signal'>) {
    return this.request<{ showGeneratedAt: boolean }>('/tasks/planning/print/settings', {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async updateTaskPlanningPrintSettings(payload: { showGeneratedAt: boolean }) {
    return this.request<{ showGeneratedAt: boolean }>('/tasks/planning/print/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCasesRegistryPrintSettings(options?: Pick<RequestInit, 'signal'>) {
    return this.request<{ showGeneratedAt: boolean }>('/v2/cases/print/settings', {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async updateCasesRegistryPrintSettings(payload: { showGeneratedAt: boolean }) {
    return this.request<{ showGeneratedAt: boolean }>('/v2/cases/print/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCasesRegistryPrintHtml(params?: CasesRegistryQueryParams & { printColumns?: readonly string[] }, signal?: AbortSignal) {
    const q = buildQuery(params ?? {});
    return this.request<string>(`/v2/cases/print${q}`, { signal });
  }

  async bulkUpdateCases(payload: {
    ids: number[];
    status?: string;
    responsibleUserId?: number;
    stage?: string;
    priority?: string;
    isHiddenFromExecutor?: boolean;
    inactivityRemindersEnabled?: boolean;
    inactivityRemindersDisabledReason?: string;
    isUnderControl?: boolean;
  }, signal?: AbortSignal) {
    return this.request<{ updated: number; requested: number }>('/v2/cases/bulk-update', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
    });
  }

  async getCourtTaskRules(signal?: AbortSignal) {
    return this.request<import('../types/courtTaskRules').CourtTaskRules>('/v2/cases/court-task-settings', { signal });
  }

  async saveCourtTaskRules(rules: import('../types/courtTaskRules').CourtTaskRules) {
    return this.request<import('../types/courtTaskRules').CourtTaskRules>('/v2/cases/court-task-settings', {
      method: 'PUT', body: JSON.stringify(rules),
    });
  }

  async getHearingTaskReview(caseId: number, signal?: AbortSignal) {
    return this.request<import('../types/courtTaskRules').HearingTaskReview>(`/v2/cases/${caseId}/hearing-tasks`, { signal });
  }

  async resolveHearingTask(caseId: number, decision: import('../types/courtTaskRules').HearingTaskDecision) {
    return this.request<import('../types/courtTaskRules').HearingTaskReview>(`/v2/cases/${caseId}/hearing-tasks`, {
      method: 'POST', body: JSON.stringify(decision),
    });
  }

  async requestCaseAccess(caseId: number, payload?: { reason?: string }) {
    return this.request<{
      clientCaseId: number;
      requestedAt: string;
      requestedByUserId: number;
      requestedByUserName: string;
      reason: string;
      isHiddenFromExecutor: boolean;
    }>(`/v2/cases/${caseId}/access-request`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  async getCaseAccessRequests(options?: { signal?: AbortSignal }) {
    return this.request<ClientCaseAccessRequest[]>('/v2/cases/access-requests', {
      signal: options?.signal, cache: 'no-store',
    });
  }

  async resolveCaseAccessRequest(caseId: number, payload: { grant: boolean; comment?: string }) {
    return this.request<ClientCaseAccessRequestResolution>(`/v2/cases/${caseId}/access-request/resolve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async markCaseActivity(caseId: number, payload?: { confirmed?: boolean }) {
    return this.request<ClientCaseActivity>(`/v2/cases/${caseId}/activity`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  }

  async addCaseHistoryEntry(caseId: number, payload: { text: string }) {
    return this.request<ClientCaseActivity>(`/v2/cases/${caseId}/history`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getCaseTimeline(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseTimelineEntry[]>(`/v2/cases/${caseId}/timeline`, { signal: options?.signal, cache: 'no-store' });
  }

  async getCaseTaskConversation(caseId: number, options: {
    beforeId?: number; taskId?: number; search?: string; fromDate?: string; toDate?: string; unreadOnly?: boolean; signal?: AbortSignal;
  } = {}) {
    options.signal?.throwIfAborted();
    const params = new URLSearchParams();
    if (options.beforeId) params.set('beforeId', String(options.beforeId));
    if (options.taskId) params.set('taskId', String(options.taskId));
    if (options.unreadOnly) params.set('unreadOnly', 'true');
    if (options.search) params.set('search', options.search);
    if (options.fromDate) params.set('fromDate', options.fromDate);
    if (options.toDate) params.set('toDate', options.toDate);
    const query = params.size ? `?${params}` : '';
    return this.request<import('../types').CaseTaskConversationPage>(
      `/v2/cases/${caseId}/conversation/tasks${query}`, { signal: options.signal, cache: 'no-store' },
    );
  }

  async getCaseConversationFeed(caseId: number, options: {
    before?: string; search?: string; fromDate?: string; toDate?: string; unreadOnly?: boolean; signal?: AbortSignal;
  }) {
    options.signal?.throwIfAborted();
    const params = new URLSearchParams();
    if (options.before) params.set('before', options.before);
    if (options.unreadOnly) params.set('unreadOnly', 'true');
    if (options.search) params.set('search', options.search);
    if (options.fromDate) params.set('fromDate', options.fromDate);
    if (options.toDate) params.set('toDate', options.toDate);
    return this.request<import('../types').CaseConversationFeedPage>(
      `/v2/cases/${caseId}/conversation/feed${params.size ? `?${params}` : ''}`,
      { signal: options.signal, cache: 'no-store' },
    );
  }

  async getCaseConversation(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseConversationEntry[]>(`/v2/cases/${caseId}/conversation`, { signal: options?.signal, cache: 'no-store' });
  }

  async addCaseConversationEntry(caseId: number, payload: { text: string; files?: File[] }) {
    if (payload.files?.length) {
      const form = new FormData();
      form.append('text', payload.text);
      payload.files.forEach((file) => form.append('files', file));
      return this.request<ClientCaseConversationEntry[]>(`/v2/cases/${caseId}/conversation`, {
        method: 'POST',
        body: form,
      });
    }

    return this.request<ClientCaseConversationEntry[]>(`/v2/cases/${caseId}/conversation`, {
      method: 'POST',
      body: JSON.stringify({ text: payload.text }),
    });
  }

  async getCaseSummary(caseId: number) {
    return this.request<ClientCaseSummary>(`/v2/cases/${caseId}/summary`);
  }

  private financeRegistryParams(query: CaseFinanceRegistryQuery, paged: boolean) {
    const params = new URLSearchParams();
    if (paged) {
      params.set('page', String(query.page));
      params.set('pageSize', String(query.pageSize));
      if (query.differenceCompanyId != null) params.set('differenceCompanyId', String(query.differenceCompanyId));
      if (query.differenceDirection) params.set('differenceDirection', query.differenceDirection);
      if (query.differencePage != null) params.set('differencePage', String(query.differencePage));
      if (query.differencePageSize != null) params.set('differencePageSize', String(query.differencePageSize));
    }
    if (query.companyId != null) params.set('companyId', String(query.companyId));
    if (query.search?.trim()) params.set('search', query.search.trim());
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    if (query.kind) params.set('kind', query.kind);
    if (query.sort) params.set('sort', query.sort);
    return params.size ? `?${params}` : '';
  }

  async getCaseFinanceRegistry(caseId: number, query: CaseFinanceRegistryQuery, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<CaseFinanceRegistryPage>(`/v2/cases/${caseId}/finance/registry${this.financeRegistryParams(query, true)}`, {
      signal: options?.signal, cache: 'no-store',
    });
  }

  async exportCaseFinanceRegistry(caseId: number, query: CaseFinanceRegistryQuery, options?: { signal?: AbortSignal }) {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const session = captureAuthSessionIdentity();
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const url = `${API_BASE_URL}/v2/cases/${caseId}/finance/registry/export.xlsx${this.financeRegistryParams(query, false)}`;
    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(url, {
      method: 'GET', signal, cache: 'no-store', headers: { Accept: mime },
    });
    signal?.throwIfAborted();
    assertAuthSessionIdentity(session);
    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) notifyAuthSessionExpired();
      throw new ApiHttpFailure(response.status, 'Не удалось выгрузить реестр финансовых документов.');
    }
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) {
      throw new Error('Вместо книги Excel получен неожиданный ответ.');
    }
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    signal?.throwIfAborted();
    assertAuthSessionIdentity(session);
    if (signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 3 || signature[3] !== 4) {
      throw new Error('Полученный файл реестра повреждён.');
    }
    return blob;
  }

  async getCaseFinance(caseId: number, options?: { signal?: AbortSignal; filters?: CaseFinanceFilters }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseFinanceDetail>(`/v2/cases/${caseId}/finance${caseFinanceQuery(options?.filters)}`, {
      signal: options?.signal, cache: 'no-store', redirect: 'error',
    });
  }

  async exportCaseFinanceCsv(caseId: number, filters: CaseFinanceFilters, signal: AbortSignal): Promise<Blob> {
    signal.throwIfAborted();
    const session = captureAuthSessionIdentity();
    const { response, sessionRefreshed } = await this.fetchWithSessionRefresh(
      `${API_BASE_URL}/v2/cases/${caseId}/finance/export.csv${caseFinanceQuery(filters)}`,
      { signal, cache: 'no-store', redirect: 'error', headers: { Accept: 'text/csv' } },
    );
    signal.throwIfAborted();
    assertAuthSessionIdentity(session);
    if (!response.ok) {
      if (response.status === 401 && !sessionRefreshed) notifyAuthSessionExpired();
      throw new ApiHttpFailure(response.status, 'Не удалось выгрузить финансы дела.');
    }
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/csv') {
      throw new ApiHttpFailure(response.status, 'Сервер не подтвердил выгрузку CSV.');
    }
    const blob = await response.blob();
    signal.throwIfAborted();
    assertAuthSessionIdentity(session);
    if (!blob.size) throw new ApiHttpFailure(response.status, 'Сервер вернул пустой файл.');
    return blob;
  }

  async getCourtRecoveries(caseId: number, search = '', options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const params = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    return this.request<CourtRecoveryOverview>(`/v2/cases/${caseId}/court-recoveries${params}`, { signal: options?.signal, cache: 'no-store' });
  }

  async setCourtRecoveryPayment(caseId: number, paymentId: number, amount: number) {
    return this.request<void>(`/v2/cases/${caseId}/court-recoveries/${paymentId}`, {
      method: 'PUT',
      body: JSON.stringify({ amount }),
    });
  }

  async removeCourtRecoveryPayment(caseId: number, paymentId: number) {
    return this.request<void>(`/v2/cases/${caseId}/court-recoveries/${paymentId}`, { method: 'DELETE' });
  }

  async getCaseWorkOrder(caseId: number, signal?: AbortSignal) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order`, { signal });
  }

  async createCaseWorkOrder(caseId: number, payload: {
    title?: string;
    status?: string;
    currency?: string;
    notes?: string;
  }) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseWorkOrder(caseId: number, payload: {
    title?: string;
    status?: string;
    currency?: string;
    notes?: string;
  }) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async deleteCaseWorkOrder(caseId: number) {
    return this.request<void>(`/v2/cases/${caseId}/work-order`, { method: 'DELETE' });
  }

  async addCaseWorkOrderItem(caseId: number, payload: {
    serviceName: string;
    description?: string;
    executorUserId?: number | null;
    executorName?: string;
    dueDate?: string | null;
    quantity?: number;
    unitPrice?: number;
  }) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/items`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseWorkOrderItem(caseId: number, itemId: number, payload: {
    serviceName?: string;
    description?: string;
    executorUserId?: number | null;
    executorName?: string;
    dueDate?: string | null;
    quantity?: number;
    unitPrice?: number;
    sortOrder?: number;
  }) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async deleteCaseWorkOrderItem(caseId: number, itemId: number) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/items/${itemId}`, { method: 'DELETE' });
  }

  async createCaseWorkOrderInvoice(caseId: number, payload: {
    number?: string;
    date?: string | null;
    dueDate?: string | null;
    description?: string;
  } = {}, signal?: AbortSignal) {
    return this.createFinancialWorkOrderDocument<ClientCaseWorkOrderInvoice>(caseId, 'invoice', payload, signal);
  }

  async createCaseWorkOrderAct(caseId: number, payload: {
    number?: string;
    date?: string | null;
    title?: string;
    comment?: string;
  } = {}, signal?: AbortSignal) {
    return this.createFinancialWorkOrderDocument<ClientCaseWorkOrderAct>(caseId, 'act', payload, signal);
  }

  async createCaseWorkOrderContract(caseId: number, payload: {
    number?: string;
    date?: string | null;
    startDate?: string | null;
    validUntil?: string | null;
    isOpenEnded?: boolean | null;
    title?: string;
    description?: string;
  } = {}, signal?: AbortSignal) {
    return this.createFinancialWorkOrderDocument<ClientCaseWorkOrderContract>(caseId, 'contract', payload, signal);
  }

  private async createFinancialWorkOrderDocument<T extends ClientCaseWorkOrderInvoice | ClientCaseWorkOrderAct | ClientCaseWorkOrderContract>(
    caseId: number, kind: 'invoice' | 'act' | 'contract', payload: object, signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const session = captureAuthSessionIdentity();
    const token = getAuthToken();
    const body = JSON.stringify(payload, Object.keys(payload).sort());
    // Keep the tab registry bounded even when a description is long. This is a
    // retry fingerprint; only the server's frozen source proves publication.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
    signal?.throwIfAborted();
    assertAuthSessionIdentity(session);
    const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const attempt = beginCaseDocumentGeneration(JSON.stringify(['financial', API_BASE_URL, caseId, kind, fingerprint]), token);
    const saved = await this.request<T>(`/v2/cases/${caseId}/work-order/create-${kind}`, {
      method: 'POST', body, headers: { 'X-Upload-Key': attempt.key }, expectedStatus: 201, signal,
      caseGenerationKey: attempt.key, caseUploadActorToken: token ?? undefined,
    });
    signal?.throwIfAborted();
    assertAuthSessionIdentity(session);
    const entityId = saved && typeof saved === 'object' ? (kind === 'invoice' && 'paymentId' in saved ? saved.paymentId
      : kind === 'act' && 'actId' in saved ? saved.actId : kind === 'contract' && 'contractId' in saved ? saved.contractId : null) : null;
    if (!saved || !Number.isSafeInteger(entityId) || entityId! <= 0
      || !Number.isSafeInteger(saved.documentId) || saved.documentId! <= 0
      || !Number.isFinite(saved.amount) || saved.amount! <= 0 || !saved.number?.trim()
      || typeof saved.date !== 'string' || !Number.isFinite(Date.parse(saved.date))
      || !Number.isSafeInteger(saved.workOrder?.id) || saved.workOrder.id! <= 0 || saved.workOrder.clientCaseId !== caseId
      || (kind === 'invoice' && (!('invoiceEntityId' in saved) || !Number.isSafeInteger(saved.invoiceEntityId) || saved.invoiceEntityId! <= 0
        || !('dueDate' in saved) || typeof saved.dueDate !== 'string' || !Number.isFinite(Date.parse(saved.dueDate))))
      || (kind === 'act' && (!('lineItemCount' in saved) || !Number.isSafeInteger(saved.lineItemCount) || saved.lineItemCount <= 0))
      || (kind === 'contract' && (!('startDate' in saved) || typeof saved.startDate !== 'string' || !Number.isFinite(Date.parse(saved.startDate)))))
      throw new Error('Финансовая запись и документ ещё не подтверждены. Повторите исходную попытку.');
    confirmCaseDocumentUpload(attempt);
    return saved;
  }

  async submitCaseWorkOrderApproval(caseId: number, payload: { comment?: string } = {}) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/submit-approval`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async approveCaseWorkOrder(caseId: number, payload: { comment?: string } = {}) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async requestCaseWorkOrderRevision(caseId: number, payload: { comment?: string } = {}) {
    return this.request<ClientCaseWorkOrder>(`/v2/cases/${caseId}/work-order/request-revision`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getExternalWorkOrderApproval(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ExternalWorkOrderApprovalStatus | undefined>(
      `/v2/cases/${caseId}/work-order/external-approval`,
      { signal: options?.signal, cache: 'no-store' },
    );
  }

  async previewExternalWorkOrderApproval(caseId: number, payload: ExternalWorkOrderApprovalInput, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.request<ExternalWorkOrderApprovalPreview>(
      `/v2/cases/${caseId}/work-order/external-approval/preview`,
      { method: 'POST', body: JSON.stringify(payload), signal, cache: 'no-store' },
    );
  }

  async getExternalWorkOrderApprovalHistory(caseId: number, beforeVersion?: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const query = beforeVersion === undefined ? '' : `?beforeVersion=${beforeVersion}`;
    return this.request<ExternalWorkOrderApprovalHistory>(
      `/v2/cases/${caseId}/work-order/external-approval/history${query}`,
      { signal, cache: 'no-store' },
    );
  }

  async createExternalWorkOrderApproval(caseId: number, payload: ExternalWorkOrderApprovalInput & { expectedPreviewKey?: string }) {
    return this.request<ExternalWorkOrderApprovalStatus>(
      `/v2/cases/${caseId}/work-order/external-approval`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
  }

  async createPublicWorkOrderAttachmentGrant(publicId: string, attachmentPublicId: string, token: string, signal?: AbortSignal) {
    return this.request<{ grantToken: string; expiresAt: string }>(
      `/public/work-order-approvals/${encodeURIComponent(publicId)}/attachments/${encodeURIComponent(attachmentPublicId)}/grant`,
      {
        method: 'POST',
        body: JSON.stringify({ token }),
        suppressAuthSessionExpired: true,
        signal,
      },
    );
  }

  async downloadPublicWorkOrderAttachment(publicId: string, attachmentPublicId: string, grantToken: string, signal?: AbortSignal) {
    const response = await fetch(
      `${API_BASE_URL}/public/work-order-approvals/${encodeURIComponent(publicId)}/attachments/${encodeURIComponent(attachmentPublicId)}/download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grantToken }),
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      },
    );
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }
    return response.blob();
  }

  async revokeExternalWorkOrderApproval(caseId: number, expectedPublicId: string, signal?: AbortSignal) {
    return this.request<void>(
      `/v2/cases/${caseId}/work-order/external-approval?expectedPublicId=${encodeURIComponent(expectedPublicId)}`,
      { method: 'DELETE', signal },
    );
  }

  async openPublicWorkOrderApproval(publicId: string, token: string, signal?: AbortSignal) {
    return this.request<PublicWorkOrderApproval>(
      `/public/work-order-approvals/${encodeURIComponent(publicId)}/open`,
      {
        method: 'POST',
        body: JSON.stringify({ token }),
        suppressAuthSessionExpired: true,
        signal,
      },
    );
  }

  async decidePublicWorkOrderApproval(publicId: string, payload: {
    token: string;
    otp: string;
    decision: WorkOrderApprovalDecision;
    comment?: string;
  }, signal?: AbortSignal) {
    return this.request<PublicWorkOrderApprovalDecision>(
      `/public/work-order-approvals/${encodeURIComponent(publicId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
        suppressAuthSessionExpired: true,
        signal,
      },
    );
  }

  async previewClientPortalLogin(challengeId: string, token: string) {
    return this.request<ClientPortalLoginPreview>(
      `/portal/auth/${encodeURIComponent(challengeId)}/preview`,
      { method: 'POST', body: JSON.stringify({ token }), suppressAuthSessionExpired: true },
    );
  }

  async verifyClientPortalLogin(challengeId: string, token: string, otp: string) {
    return this.request<{ expiresAt: string }>(
      `/portal/auth/${encodeURIComponent(challengeId)}/verify`,
      { method: 'POST', body: JSON.stringify({ token, otp }), suppressAuthSessionExpired: true },
    );
  }

  async getClientPortalHome(page = 1, pageSize = 20, search = '', status = '') {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) params.set('search', search.trim());
    if (status.trim()) params.set('status', status.trim());
    return this.request<ClientPortalHome>(
      `/portal/home?${params.toString()}`,
      { suppressAuthSessionExpired: true },
    );
  }

  async getClientPortalProfile() {
    return this.request<ClientPortalProfile>('/portal/profile', { suppressAuthSessionExpired: true });
  }

  async createClientPortalMaxLink() {
    return this.request<{ linkId: string; payload: string; deepLinkUrl?: string | null; expiresAt: string }>(
      '/portal/max/link',
      { method: 'POST', headers: { 'X-Portal-Request': '1' }, suppressAuthSessionExpired: true },
    );
  }

  async deleteClientPortalMaxLink() {
    return this.request<void>('/portal/max/link', {
      method: 'DELETE', headers: { 'X-Portal-Request': '1' }, suppressAuthSessionExpired: true,
    });
  }

  async getClientPortalCase(publicId: string) {
    return this.request<ClientPortalCase>(
      `/portal/cases/${encodeURIComponent(publicId)}`,
      { suppressAuthSessionExpired: true },
    );
  }

  async createClientPortalDocumentGrant(publicId: string) {
    return this.request<{ grantToken: string; expiresAt: string }>(
      `/portal/documents/${encodeURIComponent(publicId)}/grant`,
      {
        method: 'POST',
        headers: { 'X-Portal-Request': '1' },
        suppressAuthSessionExpired: true,
      },
    );
  }

  async downloadClientPortalDocument(publicId: string, grantToken: string) {
    const response = await fetch(`${API_BASE_URL}/portal/documents/${encodeURIComponent(publicId)}/download`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Portal-Request': '1' },
      body: JSON.stringify({ grantToken }),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new ApiHttpFailure(response.status, `HTTP ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`);
    }
    return response.blob();
  }

  async logoutClientPortal(all = false) {
    return this.request<void>(
      `/portal/logout?all=${all}`,
      { method: 'POST', headers: { 'X-Portal-Request': '1' }, suppressAuthSessionExpired: true },
    );
  }

  async getClientPortalCaseAccess(caseId: number) {
    return this.request<ClientPortalCaseAccess[]>(`/portal/admin/cases/${caseId}/accounts`);
  }

  async previewClientPortalCase(caseId: number, payload: ClientPortalCasePreviewRequest) {
    return this.request<ClientPortalCase>(`/portal/admin/cases/${caseId}/preview`, {
      method: 'POST',
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
  }

  async getClientPortalAudit(caseId: number) {
    return this.request<ClientPortalAudit[]>(`/portal/admin/cases/${caseId}/audit`);
  }

  async saveClientPortalAccess(payload: ClientPortalAccessRequest) {
    return this.request<{ id: number }>('/portal/admin/access', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async sendClientPortalLogin(accountId: number, caseId: number) {
    return this.request<{ challengeId: string; expiresAt: string; emailHint: string }>(
      `/portal/admin/accounts/${accountId}/login?caseId=${caseId}`,
      { method: 'POST' },
    );
  }

  async createClientPortalLoginInvitation(caseId: number, accountId: number) {
    return this.request<ClientPortalLoginInvitation>(
      `/portal/admin/cases/${caseId}/accounts/${accountId}/login-invitation`,
      { method: 'POST', cache: 'no-store' },
    );
  }

  async revokeClientPortalCaseAccess(accountId: number, caseId: number, reason?: string) {
    return this.request<void>(`/portal/admin/accounts/${accountId}/cases/${caseId}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    });
  }

  async getCaseWorkOrderPrintHtml(caseId: number, signal?: AbortSignal) {
    return this.request<string>(`/v2/cases/${caseId}/work-order/print`, { signal, cache: 'no-store', expectedStatus: 200 });
  }

  async generateCaseWorkOrderDocument(caseId: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const token = getAuthToken();
    const attempt = beginCaseDocumentGeneration(JSON.stringify(['work-order', API_BASE_URL, caseId]), token);
    const saved = await this.request<ClientCaseDocument>(`/v2/cases/${caseId}/work-order/generate-document`, {
      method: 'POST', headers: { 'X-Upload-Key': attempt.key }, expectedStatus: 201,
      caseGenerationKey: attempt.key, caseUploadActorToken: token ?? undefined, signal,
    });
    signal?.throwIfAborted();
    if (!saved || !Number.isSafeInteger(saved.id) || saved.id <= 0 || saved.clientCaseId !== caseId
      || !Number.isSafeInteger(saved.version) || saved.version <= 0 || !/^work-order-[1-9]\d*$/.test(saved.documentKey ?? '')
      || saved.documentType !== 'Заказ-наряд' || !['Подготовлен', 'Согласован'].includes(saved.status))
      throw new Error('Результат формирования заказ-наряда ещё не подтверждён. Повторите исходный запрос.');
    confirmCaseDocumentUpload(attempt);
    return saved;
  }

  async runCaseCourtSync(caseId: number, payload?: ClientCaseCourtSyncRunRequest, signal?: AbortSignal) {
    return this.request<ClientCaseCourtSyncRun>(`/v2/cases/${caseId}/court-sync/run`, {
      method: 'POST', signal,
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  }

  async searchCaseCourtSyncCases(caseId: number, payload: ClientCaseCourtSyncSearchRequest) {
    return this.request<ClientCaseCourtSyncSearchResult[]>(`/v2/cases/${caseId}/court-sync/search`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async bindCaseCourtSyncCase(caseId: number, payload: ClientCaseCourtSyncBindRequest) {
    return this.request<ClientCaseCourtSyncBinding>(`/v2/cases/${caseId}/court-sync/bind`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async detachCaseCourtSyncCase(caseId: number, payload: {
    expectedCaseUrl: string;
    instanceId: number | null;
    instanceType: string | null;
    expectedInstanceUrl: string | null;
  }) {
    return this.request<{
      caseId: number;
      instanceId: number | null;
      caseDetached: boolean;
      instanceDetached: boolean;
      monitoringEnabled: boolean;
    }>(`/v2/cases/${caseId}/court-sync/detach`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getCaseCourtSyncLogs(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseCourtSyncLog[]>(`/v2/cases/${caseId}/court-sync/logs`, { signal: options?.signal, cache: 'no-store' });
  }

  async getCourtSyncHealth(status: 'failed' | 'paused' = 'failed', page = 1, options?: { signal?: AbortSignal }) {
    return this.request<CourtSyncHealthPage>(`/v2/cases/court-sync/health?status=${status}&page=${page}`, { signal: options?.signal });
  }

  async setCourtSyncMonitoring(caseId: number, enabled: boolean, expectedCourtUrl: string) {
    return this.request<{ caseId: number; monitoringEnabled: boolean }>(`/v2/cases/${caseId}/court-sync/monitoring`, {
      method: 'PATCH', body: JSON.stringify({ enabled, expectedCourtUrl }),
    });
  }

  async updateCourtSyncCaseNumber(caseId: number, courtCaseNumber: string, courtUrl: string, expectedCourtUrl: string) {
    return this.request<{ caseId: number; courtCaseNumber: string; courtUrl: string }>(`/v2/cases/${caseId}/court-sync/case-number`, {
      method: 'PATCH', body: JSON.stringify({ courtCaseNumber, courtUrl, expectedCourtUrl }),
    });
  }

  async getCourtSyncJournal(params: {
    take?: number;
    status?: string;
    search?: string;
    provider?: string;
    hasError?: boolean;
    maxAgeDays?: number;
    minAgeDays?: number;
  } = {}) {
    const query = new URLSearchParams();
    if (params.take) query.set('take', String(params.take));
    if (params.status) query.set('status', params.status);
    if (params.search) query.set('search', params.search);
    if (params.provider) query.set('provider', params.provider);
    if (params.hasError !== undefined) query.set('hasError', String(params.hasError));
    if (params.maxAgeDays !== undefined) query.set('maxAgeDays', String(params.maxAgeDays));
    if (params.minAgeDays !== undefined) query.set('minAgeDays', String(params.minAgeDays));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return this.request<ClientCaseCourtSyncJournalEntry[]>(`/v2/cases/court-sync/logs${suffix}`);
  }

  async getCourtSyncSettings() {
    return this.request<ClientCaseCourtSyncSettings>('/v2/cases/court-sync/settings');
  }

  async getCourtMonitoringStatus(caseId: number, signal?: AbortSignal) {
    return this.request<CourtMonitoringStatus>(`/v2/cases/${caseId}/court-sync/status`, { signal, cache: 'no-store' });
  }

  async getCourtSchedulerOverview(signal?: AbortSignal) {
    return this.request<CourtSchedulerOverview>('/v2/cases/court-sync/status', { signal, cache: 'no-store' });
  }

  async getCourtSyncProviders() {
    return this.request<ClientCaseCourtSyncProvider[]>('/v2/cases/court-sync/providers');
  }

  async updateCourtSyncSettings(payload: Pick<ClientCaseCourtSyncSettings, 'isEnabled' | 'intervalMinutes' | 'batchSize'>) {
    return this.request<ClientCaseCourtSyncSettings>('/v2/cases/court-sync/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCaseCourtDirectory(includeInactive = false, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const query = includeInactive ? '?includeInactive=true' : '';
    return this.request<ClientCaseCourt[]>(`/v2/cases/court-directory${query}`, { signal: options?.signal, cache: 'no-store' });
  }

  async createCaseCourtDirectoryItem(payload: UpsertClientCaseCourtPayload) {
    return this.request<ClientCaseCourt>('/v2/cases/court-directory', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseCourtDirectoryItem(courtId: number, payload: UpsertClientCaseCourtPayload) {
    return this.request<ClientCaseCourt>(`/v2/cases/court-directory/${courtId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCaseCourtInstances(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseCourtInstance[]>(`/v2/cases/${caseId}/court-instances`, { signal: options?.signal, cache: 'no-store' });
  }

  async updateCaseCourtInstance(caseId: number, instance: string, payload: UpsertClientCaseCourtInstancePayload) {
    return this.request<ClientCaseCourtInstance>(`/v2/cases/${caseId}/court-instances/${encodeURIComponent(instance)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createCaseCourtComplaint(caseId: number, instance: string, payload: UpsertClientCaseCourtComplaintPayload) {
    return this.request<ClientCaseCourtComplaint>(`/v2/cases/${caseId}/court-instances/${encodeURIComponent(instance)}/complaints`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseCourtComplaint(caseId: number, instance: string, complaintId: number, payload: UpsertClientCaseCourtComplaintPayload) {
    return this.request<ClientCaseCourtComplaint>(`/v2/cases/${caseId}/court-instances/${encodeURIComponent(instance)}/complaints/${complaintId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async archiveCaseCourtComplaint(caseId: number, instance: string, complaintId: number) {
    return this.request<void>(`/v2/cases/${caseId}/court-instances/${encodeURIComponent(instance)}/complaints/${complaintId}`, { method: 'DELETE' });
  }

  async getCaseCourtEvents(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseCourtEvent[]>(`/v2/cases/${caseId}/court-events`, { signal: options?.signal, cache: 'no-store' });
  }

  async getCaseHearingPreparation(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseHearingPreparation>(`/v2/cases/${caseId}/hearing-preparation`, { signal: options?.signal, cache: 'no-store' });
  }

  async updateCaseHearingPreparation(caseId: number, payload: {
    hearingAt: string;
    checkKind: 'contract' | 'authority' | 'materials';
    checked: boolean;
    documentIds?: number[];
  }) {
    return this.request<ClientCaseHearingPreparation>(`/v2/cases/${caseId}/hearing-preparation`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async createCaseCourtEvent(caseId: number, payload: UpsertClientCaseCourtEventPayload) {
    return this.request<ClientCaseCourtEvent>(`/v2/cases/${caseId}/court-events`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseCourtEvent(caseId: number, courtEventId: number, payload: UpsertClientCaseCourtEventPayload) {
    return this.request<ClientCaseCourtEvent>(`/v2/cases/${caseId}/court-events/${courtEventId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async recordCaseHearingOutcome(caseId: number, courtEventId: number, payload: { outcome: 'postponed' | 'considered' | 'interim'; note?: string }) {
    return this.request<ClientCaseCourtEvent>(`/v2/cases/${caseId}/court-events/${courtEventId}/hearing-outcome`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCaseCourtEventHistory(caseId: number, courtEventId: number) {
    return this.request<ClientCaseCourtEventHistory[]>(`/v2/cases/${caseId}/court-events/${courtEventId}/history`);
  }

  async getCaseCourtParties(caseId: number, includeArchived = false, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const query = includeArchived ? '?includeArchived=true' : '';
    return this.request<ClientCaseCourtParty[]>(`/v2/cases/${caseId}/court-parties${query}`, { signal: options?.signal, cache: 'no-store' });
  }

  async createCaseCourtParty(caseId: number, payload: UpsertClientCaseCourtPartyPayload) {
    return this.request<ClientCaseCourtParty>(`/v2/cases/${caseId}/court-parties`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async archiveCaseCourtParty(caseId: number, courtPartyId: number) {
    return this.request<void>(`/v2/cases/${caseId}/court-parties/${courtPartyId}`, { method: 'DELETE' });
  }

  async getCaseRelatedParties(caseId: number, includeArchived = false, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const query = includeArchived ? '?includeArchived=true' : '';
    return this.request<ClientCaseRelatedParty[]>(`/v2/cases/${caseId}/related-parties${query}`, { signal: options?.signal, cache: 'no-store' });
  }

  async addCaseRelatedParty(caseId: number, payload: { sourceType: string; sourceId: number; role?: string; notes?: string }) {
    return this.request<ClientCaseRelatedParty>(`/v2/cases/${caseId}/related-parties`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async deleteCaseRelatedParty(caseId: number, relatedPartyId: number) {
    return this.request<void>(`/v2/cases/${caseId}/related-parties/${relatedPartyId}`, { method: 'DELETE' });
  }

  async getCaseJournal<K extends CaseJournalKind>(caseId: number, kind: K, query: CaseJournalQuery, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const params = buildQuery({ ...query });
    return this.request<CaseJournalPage<CaseJournalRow<K>>>(`/v2/cases/${caseId}/journals/${kind}${params}`, {
      signal, cache: 'no-store', expectedStatus: 200,
    });
  }

  async saveCaseJournal<K extends CaseJournalKind>(caseId: number, kind: K, payload: CaseJournalDraft<K> & { operationId: string }, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return this.request<CaseJournalRow<K>>(`/v2/cases/${caseId}/journals/${kind}`, {
      method: 'POST', body: JSON.stringify(journalCommand(kind, payload)), signal, cache: 'no-store', expectedStatus: 200,
    });
  }

  async getCaseDocuments(caseId: number, signal?: AbortSignal) {
    return this.request<ClientCaseDocument[]>(`/v2/cases/${caseId}/documents`, { signal, cache: 'no-store' });
  }

  async getCaseDocumentRegistry(params?: {
    clientCaseId?: number;
    search?: string;
    documentType?: string;
    status?: string;
    sourceTaskId?: number;
    sourceEventId?: number;
    sourceWorkOrderId?: number;
    sourceInvoiceId?: number;
    sourceStage?: string;
    latestOnly?: boolean;
    page?: number;
    pageSize?: number;
  }, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const q = buildQuery({
      clientCaseId: params?.clientCaseId,
      search: params?.search,
      documentType: params?.documentType,
      status: params?.status,
      sourceTaskId: params?.sourceTaskId,
      sourceEventId: params?.sourceEventId,
      sourceWorkOrderId: params?.sourceWorkOrderId,
      sourceInvoiceId: params?.sourceInvoiceId,
      sourceStage: params?.sourceStage,
      latestOnly: params?.latestOnly,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
    });
    return this.request<PagedResult<ClientCaseDocument>>(`/case-documents${q}`, { signal, cache: 'no-store' });
  }

  async getCaseDocumentTemplates(options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseDocumentTemplate[]>('/v2/cases/document-templates', { signal: options?.signal, cache: 'no-store' });
  }

  async getCaseDocumentTemplateTokens() {
    return this.request<ClientCaseDocumentTemplateToken[]>('/v2/cases/document-template-tokens');
  }

  async getCaseDocumentTemplateHistory() {
    return this.request<DocumentTemplateVersionDto[]>('/v2/cases/document-templates/history');
  }

  async getCaseDocumentTemplateVersion(versionId: number) {
    return this.request<ClientCaseDocumentTemplate[]>(`/v2/cases/document-templates/history/${versionId}`);
  }

  async restoreCaseDocumentTemplateVersion(versionId: number) {
    return this.request<ClientCaseDocumentTemplate[]>(`/v2/cases/document-templates/history/${versionId}/restore`, {
      method: 'POST',
    });
  }

  async createCaseDocumentTemplate(payload: Partial<ClientCaseDocumentTemplate> & { key?: string; label?: string; name?: string; content?: string; html?: string }) {
    return this.request<ClientCaseDocumentTemplate>('/document-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseDocumentTemplate(templateKey: string, payload: Partial<ClientCaseDocumentTemplate> & { label?: string; name?: string; content?: string; html?: string }) {
    return this.request<ClientCaseDocumentTemplate>(`/document-templates/${encodeURIComponent(templateKey)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async renderCaseDocumentTemplate(templateKey: string, payload: { clientCaseId: number; documentType?: string }) {
    return this.request<RenderedCaseDocumentTemplate>(`/document-templates/${encodeURIComponent(templateKey)}/render`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getCaseDocumentTypes(options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<string[]>('/v2/cases/document-types', { signal: options?.signal, cache: 'no-store' });
  }

  async getCaseCalendarEvents(params?: {
    from?: string;
    to?: string;
    clientCaseId?: number;
    responsibleUserId?: number;
    responsibleUserIds?: number[];
    timeZoneId?: string;
    includeTasks?: boolean;
    reminderMinutes?: number[];
    search?: string;
    scope?: string;
    caseType?: string;
    courtState?: string;
    courtInstance?: string;
    ourCourtRole?: string;
    minClaimAmount?: number;
    maxClaimAmount?: number;
  }) {
    const q = buildQuery({
      from: params?.from,
      to: params?.to,
      clientCaseId: params?.clientCaseId,
      responsibleUserId: params?.responsibleUserId,
      responsibleUserIds: params?.responsibleUserIds,
      timeZoneId: params?.timeZoneId,
      includeTasks: params?.includeTasks,
      reminderMinutes: params?.reminderMinutes,
      search: params?.search,
      scope: params?.scope,
      caseType: params?.caseType,
      courtState: params?.courtState,
      courtInstance: params?.courtInstance,
      ourCourtRole: params?.ourCourtRole,
      minClaimAmount: params?.minClaimAmount,
      maxClaimAmount: params?.maxClaimAmount,
    });
    return this.request<CaseCalendarEvent[]>(`/case-calendar/events${q}`);
  }

  async getCaseCalendarSummary(params?: {
    from?: string;
    to?: string;
    clientCaseId?: number;
    responsibleUserId?: number;
    responsibleUserIds?: number[];
    timeZoneId?: string;
    includeTasks?: boolean;
  }) {
    const q = buildQuery({
      from: params?.from,
      to: params?.to,
      clientCaseId: params?.clientCaseId,
      responsibleUserId: params?.responsibleUserId,
      responsibleUserIds: params?.responsibleUserIds,
      timeZoneId: params?.timeZoneId,
      includeTasks: params?.includeTasks,
    });
    return this.request<CaseCalendarSummary>(`/case-calendar/summary${q}`);
  }

  async downloadCaseCalendarIcs(params?: {
    from?: string;
    to?: string;
    clientCaseId?: number;
    responsibleUserId?: number;
    responsibleUserIds?: number[];
    timeZoneId?: string;
    includeTasks?: boolean;
    reminderMinutes?: number[];
  }) {
    const q = buildQuery({
      from: params?.from,
      to: params?.to,
      clientCaseId: params?.clientCaseId,
      responsibleUserId: params?.responsibleUserId,
      responsibleUserIds: params?.responsibleUserIds,
      timeZoneId: params?.timeZoneId,
      includeTasks: params?.includeTasks,
      reminderMinutes: params?.reminderMinutes,
    });
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/case-calendar/events.ics${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || 'case-calendar.ics',
    };
  }

  async getCaseProceduralDeadlines(caseId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    return this.request<ClientCaseProceduralDeadline[]>(`/v2/cases/${caseId}/procedural-deadlines`, { signal: options?.signal, cache: 'no-store' });
  }

  async createCaseProceduralDeadline(caseId: number, payload: UpsertClientCaseProceduralDeadlinePayload) {
    return this.request<ClientCaseProceduralDeadline>(`/v2/cases/${caseId}/procedural-deadlines`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseProceduralDeadline(caseId: number, deadlineId: number, payload: UpsertClientCaseProceduralDeadlinePayload) {
    return this.request<ClientCaseProceduralDeadline>(`/v2/cases/${caseId}/procedural-deadlines/${deadlineId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async closeCaseProceduralDeadline(caseId: number, deadlineId: number, reason?: string) {
    return this.request<ClientCaseProceduralDeadline>(`/v2/cases/${caseId}/procedural-deadlines/${deadlineId}/close`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async calculateCaseProceduralDeadline(payload: ProceduralDeadlineCalculationPayload) {
    return this.request<ProceduralDeadlineCalculationResult>('/v2/cases/procedural-deadlines/calculate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getProceduralDeadlineCalendarSettings() {
    return this.request<ProceduralDeadlineCalendarSettings>('/v2/cases/procedural-deadlines/calendar-settings');
  }

  async updateProceduralDeadlineCalendarSettings(payload: ProceduralDeadlineCalendarSettings) {
    return this.request<ProceduralDeadlineCalendarSettings>('/v2/cases/procedural-deadlines/calendar-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCaseDocument(documentId: number, signal?: AbortSignal) {
    return this.request<ClientCaseDocument>(`/case-documents/${documentId}`, signal ? { signal, cache: 'no-store' } : undefined);
  }

  async getMessengerDocumentDeliveryConfiguration() {
    return this.request<MessengerDocumentDeliveryConfiguration>('/messenger-document-deliveries/configuration');
  }

  async getMessengerRecipients(clientId: number) {
    const query = buildQuery({ clientId });
    return this.request<MessengerRecipientBindingDto[]>(`/messenger-document-deliveries/recipients${query}`);
  }

  async createMessengerRecipient(payload: {
    clientId: number;
    clientPortalAccountId?: number | null;
    channel: string;
    provider: string;
    displayName: string;
    address: string;
    verificationMethod: string;
    confirmContactOwnership: boolean;
  }) {
    return this.request<MessengerRecipientBindingDto>('/messenger-document-deliveries/recipients', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async prepareCaseDocumentMessengerDelivery(documentId: number, payload: {
    recipientBindingId: number;
    message?: string;
    confirmRecipientAndDocument: boolean;
  }) {
    return this.request<PreparedMessengerDocumentDeliveryDto>(
      `/messenger-document-deliveries/case-documents/${documentId}/prepare`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
  }

  async prepareFinancialDocumentMessengerDelivery(
    documentType: 'invoice' | 'act' | 'contract',
    documentId: number,
    pdf: Blob,
    payload: {
      recipientBindingId: number;
      message?: string;
      confirmRecipientAndDocument: boolean;
    },
  ) {
    const form = new FormData();
    form.append('file', pdf, `${documentType}-${documentId}.pdf`);
    form.append('recipientBindingId', String(payload.recipientBindingId));
    form.append('confirmRecipientAndDocument', String(payload.confirmRecipientAndDocument));
    if (payload.message) form.append('message', payload.message);
    return this.request<PreparedMessengerDocumentDeliveryDto>(
      `/messenger-document-deliveries/financial-documents/${documentType}/${documentId}/prepare`,
      { method: 'POST', body: form },
    );
  }

  async queueMessengerDocumentDelivery(deliveryId: number) {
    return this.request<{ id: number; status: string; queuedAt?: string | null; nextAttemptAt?: string | null }>(
      `/messenger-document-deliveries/${deliveryId}/queue`,
      { method: 'POST' },
    );
  }

  async getMessengerDocumentDeliveryHistory(clientId: number) {
    const query = buildQuery({ clientId });
    return this.request<MessengerDocumentDeliveryDto[]>(`/messenger-document-deliveries${query}`);
  }

  /**
   * Скачивает одноразовый публичный документ. Секрет передаётся только в теле
   * POST и не попадает в адресную строку, referrer или журналы веб-сервера.
   */
  async downloadPublicMessengerDocument(publicId: string, token: string) {
    const response = await fetch(
      `${API_BASE_URL}/public/messenger-document-deliveries/${encodeURIComponent(publicId)}/download`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      },
    );
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')) || 'document.pdf',
    };
  }

  async getElectronicSignatureConfiguration(signal?: AbortSignal) {
    return this.request<ElectronicSignatureConfigurationDto>('/electronic-signatures/configuration', { signal });
  }

  async getElectronicSignatureRecipients(clientId: number, signal?: AbortSignal) {
    const query = buildQuery({ clientId });
    return this.request<ElectronicSignatureRecipientDto[]>(`/electronic-signatures/recipients${query}`, { signal });
  }

  async getElectronicSignatureHistory(documentType: 'invoice' | 'act' | 'contract', documentId: number, signal?: AbortSignal) {
    return this.request<ElectronicSignatureEnvelopeDto[]>(`/electronic-signatures/financial-documents/${documentType}/${documentId}`, { signal, cache: 'no-store' });
  }

  async prepareElectronicSignatureEnvelope(
    documentType: 'invoice' | 'act' | 'contract',
    documentId: number,
    pdf: Blob,
    payload: {
      clientId: number;
      signerAccountIds: number[];
      signatureType: string;
      signingOrder: string;
      provider: string;
      archiveRetentionYears: number;
      requiresMachineReadablePowerOfAttorney: boolean;
      powerOfAttorneyReference?: string;
      confirmSnapshotAndSigners: boolean;
    },
    signal?: AbortSignal,
  ) {
    const form = new FormData();
    form.append('file', pdf, `${documentType}-${documentId}.pdf`);
    form.append('clientId', String(payload.clientId));
    payload.signerAccountIds.forEach((id) => form.append('signerAccountIds', String(id)));
    form.append('signatureType', payload.signatureType);
    form.append('signingOrder', payload.signingOrder);
    form.append('provider', payload.provider);
    form.append('archiveRetentionYears', String(payload.archiveRetentionYears));
    form.append('requiresMachineReadablePowerOfAttorney', String(payload.requiresMachineReadablePowerOfAttorney));
    form.append('confirmSnapshotAndSigners', String(payload.confirmSnapshotAndSigners));
    if (payload.powerOfAttorneyReference) form.append('powerOfAttorneyReference', payload.powerOfAttorneyReference);
    return this.request<ElectronicSignatureEnvelopeDto>(
      `/electronic-signatures/financial-documents/${documentType}/${documentId}/prepare`,
      { method: 'POST', body: form, signal, expectedStatus: 200 },
    );
  }

  async cancelElectronicSignatureEnvelope(publicId: string, reason?: string, signal?: AbortSignal) {
    return this.request<ElectronicSignatureEnvelopeDto>(`/electronic-signatures/${publicId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || null }),
      signal,
    });
  }

  async downloadElectronicSignatureEvidencePackage(publicId: string, signal?: AbortSignal) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/electronic-signatures/${encodeURIComponent(publicId)}/evidence-package`, {
      method: 'GET',
      signal,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }
    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')),
    };
  }

  async uploadCaseDocument(caseId: number, file: File,
    payload?: { documentType?: string; status?: string; documentKey?: string; caseFolderBindingVersion?: string }) {
    const form = new FormData();
    form.append('file', file);
    if (payload?.documentType) {
      form.append('documentType', payload.documentType);
    }
    if (payload?.status) {
      form.append('status', payload.status);
    }
    if (payload?.documentKey) {
      form.append('documentKey', payload.documentKey);
    }
    const bindingVersion = payload?.caseFolderBindingVersion?.toLowerCase();
    if (bindingVersion !== undefined) {
      if (!isCaseFolderBindingVersion(bindingVersion)) throw new Error('Откройте папку дела заново перед загрузкой.');
      form.append('caseFolderBindingVersion', bindingVersion);
    }
    const attempt = beginCaseDocumentUpload(JSON.stringify([bindingVersion ? 'case-folder' : 'case', API_BASE_URL, caseId, payload?.documentKey ?? '',
      payload?.documentType?.trim() || 'Документ', payload?.status?.trim() || 'Подготовлен', ...(bindingVersion ? [bindingVersion] : [])]), file, getAuthToken());
    return this.submitCaseDocumentUpload(`/v2/cases/${caseId}/documents`, form, attempt, file, caseId, {
      documentKey: payload?.documentKey?.trim() || null,
      documentType: payload?.documentType?.trim() || 'Документ', status: payload?.status?.trim() || 'Подготовлен',
      caseFolderBindingVersion: bindingVersion,
    });
  }

  async retireCaseDocumentUpload(caseId: number, uploadKey: string, signal?: AbortSignal,
    requestToken: string | null = getAuthToken()): Promise<CaseDocumentUploadState> {
    if (!Number.isSafeInteger(caseId) || caseId <= 0 || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uploadKey))
      throw new Error('Некорректный идентификатор попытки загрузки.');
    const session = captureAuthSessionIdentity();
    const guard = () => {
      if (signal?.aborted) throw new DOMException('Запрос отменён.', 'AbortError');
      if (!isCaseDocumentUploadActorCurrent(requestToken, getAuthToken()))
        throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
      assertAuthSessionIdentity(session);
    };
    guard();
    const perform = async <T>(path: string, method: 'POST' | 'GET', timeoutMs: number): Promise<T> => {
      const controller = new AbortController();
      const relay = () => controller.abort();
      signal?.addEventListener('abort', relay, { once: true });
      const timeout = globalThis.setTimeout(relay, timeoutMs);
      let rejectAbort!: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = () => reject(new DOMException('Проверка результата прервана.', 'AbortError'));
        controller.signal.addEventListener('abort', rejectAbort, { once: true });
      });
      try {
        guard();
        const result = await Promise.race([this.request<T>(path, { method, signal: controller.signal, cache: 'no-store',
          expectedStatus: 200, caseUploadActorToken: requestToken }), aborted]);
        guard();
        if (controller.signal.aborted) throw new DOMException('Проверка результата прервана.', 'AbortError');
        return result;
      } finally {
        globalThis.clearTimeout(timeout); signal?.removeEventListener('abort', relay);
        controller.signal.removeEventListener('abort', rejectAbort);
      }
    };
    let state: CaseDocumentUploadState;
    try {
      state = await perform(`/v2/cases/${caseId}/documents/uploads/${encodeURIComponent(uploadKey)}/retire`, 'POST', 10000);
    } catch (cause) {
      guard();
      // Lost ACK/temporary failure can be proved by one read; never replay POST
      // automatically. A definitive denial leaves the old identity intact.
      if (cause instanceof ApiHttpFailure && cause.status < 500 && cause.status !== 202) throw cause;
      const query = new URLSearchParams({ uploadKeys: uploadKey });
      const states = await perform<CaseDocumentUploadState[]>(`/v2/cases/${caseId}/documents/uploads?${query}`, 'GET', 5000);
      if (!Array.isArray(states) || states.length !== 1) throw new Error('Результат прекращения не подтверждён. Обновите загрузки.');
      state = states[0];
    }
    guard();
    if (!state || typeof state.uploadKey !== 'string' || state.uploadKey.toLowerCase() !== uploadKey.toLowerCase()
      || (state.status !== 'retired' && state.status !== 'uploaded')
      || (state.status === 'uploaded' && (!Number.isSafeInteger(state.documentId) || state.documentId! <= 0
        || !Number.isSafeInteger(state.version) || state.version! <= 0 || !state.sha256?.match(/^[a-f0-9]{64}$/i)
        || !state.documentKey))) throw new Error('Результат прекращения не подтверждён. Обновите загрузки.');
    const released = state.status === 'retired'
      ? confirmRetiredCaseDocumentUpload(caseId, API_BASE_URL, state, requestToken, getAuthToken())
      : confirmCompletedCaseDocumentUpload(caseId, API_BASE_URL, state, requestToken, getAuthToken());
    if (!released) throw new Error('Результат прежней попытки подтверждён, но данные вкладки недоступны. Восстановите доступ и повторите проверку перед новой загрузкой.');
    return state;
  }

  async getPendingCaseDocumentUploads(caseId: number, after?: string | null, signal?: AbortSignal)
    : Promise<CaseDocumentUploadPage & { localPublicationConfirmed?: boolean }> {
    const session = captureAuthSessionIdentity();
    const requestToken = getAuthToken();
    const requireCurrentToken = () => {
      assertAuthSessionIdentity(session);
      const token = getAuthToken();
      if (requestToken !== token && !isCaseDocumentUploadActorCurrent(requestToken, token))
        throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
      return token;
    };
    const query = new URLSearchParams();
    if (after != null) query.set('after', after);
    const page = await this.request<CaseDocumentUploadPage>(`/v2/cases/${caseId}/documents/uploads/pending${query.size ? `?${query}` : ''}`,
      { signal, cache: 'no-store' });
    let currentToken = requireCurrentToken();
    if (signal?.aborted) return page;
    const exactReceipts = new Map<string, CaseDocumentUploadState>();
    if (after == null) {
      const keys = getUnconfirmedCaseDocumentUploadKeys(caseId, API_BASE_URL, requestToken, page.items.map((item) => item.uploadKey));
      // The registry contains at most 64 attempts. Read at most two bounded
      // batches, never upload again or turn discovery into published history.
      for (let offset = 0; offset < keys.length; offset += 50) {
        const batch = keys.slice(offset, offset + 50);
        const requested = new Set(batch);
        const receipts = await this.getCaseDocumentUploadStates(caseId, batch, signal);
        currentToken = requireCurrentToken();
        if (signal?.aborted) return page;
        for (const receipt of receipts) {
          if (typeof receipt.uploadKey !== 'string' || !requested.has(receipt.uploadKey.toLowerCase())
            || receipt.status !== 'uploaded' || !receipt.sha256?.match(/^[a-f0-9]{64}$/i)
            || typeof receipt.documentKey !== 'string' || !receipt.documentKey.trim()) continue;
          exactReceipts.set(receipt.uploadKey.toLowerCase(), receipt);
        }
      }
    }
    // A later read can fail before the caller sees publication proof. Preserve
    // every local retry identity until the full discovery result can be returned.
    confirmPublishedCaseDocumentUploads(caseId, API_BASE_URL, page.items, requestToken, currentToken);
    let localPublicationConfirmed = false;
    for (const receipt of exactReceipts.values()) {
      if (confirmCompletedCaseDocumentUpload(caseId, API_BASE_URL, receipt, requestToken, currentToken))
        localPublicationConfirmed = true;
    }
    if (localPublicationConfirmed) return { ...page, localPublicationConfirmed: true };
    return page;
  }

  async getCaseDocumentUploadStates(caseId: number, uploadKeys: string[], signal?: AbortSignal,
    options?: { acknowledgePublishedAttempts?: boolean }) {
    if (uploadKeys.length < 1 || uploadKeys.length > 50) throw new Error('Укажите от 1 до 50 идентификаторов загрузки.');
    const query = new URLSearchParams();
    [...new Set(uploadKeys)].forEach((key) => query.append('uploadKeys', key));
    const requestToken = getAuthToken();
    const states = await this.request<CaseDocumentUploadState[]>(`/v2/cases/${caseId}/documents/uploads?${query}`, { signal, cache: 'no-store' });
    if (requestToken !== getAuthToken() && !isCaseDocumentUploadActorCurrent(requestToken, getAuthToken()))
      throw new ApiHttpFailure(403, 'HTTP 403: сессия изменилась. Обновите состояние загрузок.');
    if (options?.acknowledgePublishedAttempts && !signal?.aborted) {
      const requested = new Set(uploadKeys.map((key) => key.toLowerCase()));
      confirmPublishedCaseDocumentUploads(caseId, API_BASE_URL,
        states.filter((item) => requested.has(item.uploadKey.toLowerCase())), requestToken, getAuthToken());
    }
    return states;
  }

  private async recoverCaseDocumentUpload(caseId: number, uploadKey: string, file: File,
    expected: CaseDocumentUploadProof, session: AuthSessionIdentity, signal: AbortSignal) {
    const states = await this.getCaseDocumentUploadStates(caseId, [uploadKey], signal);
    signal.throwIfAborted();
    assertAuthSessionIdentity(session);
    if (!Array.isArray(states) || states.length !== 1) return null;
    const [state] = states;
    if (state?.uploadKey?.toLowerCase() !== uploadKey.toLowerCase() || state.status !== 'uploaded'
      || state.generation != null || !state.documentId || !state.version || !state.sha256?.match(/^[a-f0-9]{64}$/i)) return null;
    if (state.requestedDocumentKey !== expected.documentKey || state.documentType !== expected.documentType
      || state.requestedStatus !== expected.status || state.fileName !== file.name
      || state.caseFolderBindingVersion?.toLowerCase() !== expected.caseFolderBindingVersion
      || state.contentType !== (file.type.trim() || 'application/octet-stream') || !state.documentKey) return null;
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
    if (signal.aborted || sha !== state.sha256.toLowerCase()) return null;
    assertAuthSessionIdentity(session);
    const document = await this.getCaseDocument(state.documentId, signal);
    return document.id === state.documentId && document.clientCaseId === caseId
      && document.documentKey === state.documentKey && document.version === state.version && document.sizeBytes === file.size ? document : null;
  }

  private async submitCaseDocumentUpload(endpoint: string, form: FormData,
    attempt: ReturnType<typeof beginCaseDocumentUpload>, file: File, caseId: number | undefined,
    expected: CaseDocumentUploadProof | null) {
    const session = captureAuthSessionIdentity();
    let saved: ClientCaseDocument;
    try {
      saved = await awaitAbortableRequest(new AbortController(), (signal) =>
        this.request<ClientCaseDocument>(endpoint, { method: 'POST', body: form, headers: { 'X-Upload-Key': attempt.key }, signal }),
        CASE_DOCUMENT_UPLOAD_TIMEOUT_MS, CASE_DOCUMENT_UPLOAD_TIMEOUT_MESSAGE);
    } catch (error) {
      assertAuthSessionIdentity(session);
      // An uncertain outcome needs exact proof. A definitive rejection retains the attempt.
      if (!caseId || !expected || file.size > 25 * 1024 * 1024 || (error instanceof ApiHttpFailure && error.status < 500)) throw error;
      const recovered = await awaitAbortableRequest(new AbortController(),
        (signal) => this.recoverCaseDocumentUpload(caseId, attempt.key, file, expected, session, signal),
        5_000, 'Истекло время проверки результата загрузки.',
      ).catch(() => null);
      assertAuthSessionIdentity(session);
      if (!recovered) throw error;
      saved = recovered;
    }
    assertAuthSessionIdentity(session);
    confirmCaseDocumentUpload(attempt);
    return saved;
  }

  async uploadCaseDocumentVersion(documentId: number, file: File,
    payload?: { documentType?: string; status?: string; clientCaseId?: number; documentKey?: string }) {
    const form = new FormData();
    form.append('file', file);
    if (payload?.documentType) {
      form.append('documentType', payload.documentType);
    }
    if (payload?.status) {
      form.append('status', payload.status);
    }

    const attempt = beginCaseDocumentUpload(JSON.stringify(['version', API_BASE_URL, documentId,
      payload?.documentType?.trim() ?? '', payload?.status?.trim() ?? '']), file, getAuthToken());
    return this.submitCaseDocumentUpload(`/case-documents/${documentId}/versions`, form, attempt, file, payload?.clientCaseId,
      payload?.documentKey && payload.documentType && payload.status ? {
        documentKey: payload.documentKey.trim(), documentType: payload.documentType.trim(), status: payload.status.trim(),
      } : null);
  }

  async generateCaseDocumentTemplate(caseId: number, payload: { templateKey?: string; documentType?: string; status?: string }, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const normalized = {
      templateKey: payload.templateKey?.trim() || undefined,
      documentType: payload.documentType?.trim() || undefined,
      status: payload.status?.trim() || 'Подготовлен',
    };
    const token = getAuthToken();
    const attempt = beginCaseDocumentGeneration(JSON.stringify(['template', API_BASE_URL, caseId,
      normalized.templateKey ?? '', normalized.documentType ?? '', normalized.status]), token);
    const saved = await this.request<ClientCaseDocument>(`/v2/cases/${caseId}/documents/generate-template`, {
      method: 'POST', body: JSON.stringify(normalized), headers: { 'X-Upload-Key': attempt.key },
      expectedStatus: 201, caseGenerationKey: attempt.key, caseUploadActorToken: token ?? undefined, signal,
    });
    signal?.throwIfAborted();
    if (!saved || !Number.isSafeInteger(saved.id) || saved.id <= 0 || saved.clientCaseId !== caseId
      || !Number.isSafeInteger(saved.version) || saved.version <= 0 || !saved.documentKey?.startsWith('template-')
      || saved.status !== normalized.status || (normalized.documentType && saved.documentType !== normalized.documentType))
      throw new Error('Результат формирования документа ещё не подтверждён. Повторите исходный запрос.');
    confirmCaseDocumentUpload(attempt);
    return saved;
  }

  async downloadCaseDocument(caseId: number, documentId: number, options?: { signal?: AbortSignal }) {
    options?.signal?.throwIfAborted();
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/v2/cases/${caseId}/documents/${documentId}/download`, {
      method: 'GET', signal: options?.signal, cache: 'no-store',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')),
    };
  }

  async downloadCaseDocumentById(documentId: number) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/case-documents/${documentId}/download`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return {
      blob: await response.blob(),
      fileName: parseContentDispositionFileName(response.headers.get('content-disposition')),
    };
  }

  async updateCaseDocument(caseId: number, documentId: number, payload: { documentType?: string; status?: string }) {
    return this.request<ClientCaseDocument>(`/v2/cases/${caseId}/documents/${documentId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async updateCaseDocumentById(documentId: number, payload: { documentType?: string; status?: string }) {
    return this.request<ClientCaseDocument>(`/case-documents/${documentId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  async deleteCaseDocument(caseId: number, documentId: number) {
    return this.request<void>(`/v2/cases/${caseId}/documents/${documentId}`, { method: 'DELETE' });
  }

  // ===== Dictionaries =====
  // async getDealTypes() {
  //   return this.request<DealType[]>('/dictionaries/deal-types');
  // }

  // async getIncomeTypes() {
  //   return this.request<IncomeType[]>('/dictionaries/income-types');
  // }

  // async getPaymentSources() {
  //   return this.request<PaymentSource[]>('/dictionaries/payment-sources');
  // }

  // async getPaymentStatuses() {
  //   return this.request<PaymentStatusEntity[]>('/dictionaries/payment-statuses');
  // }

  async getDealTypes() {
    return this.getDict('deal-types');
  }
  async getIncomeTypes(): Promise<IncomeType[]>;
  async getIncomeTypes(
    paymentType?: 'Income' | 'Expense',
    isActive?: boolean,
  ): Promise<IncomeType[]>;
  async getIncomeTypes(paymentType: 'Income' | 'Expense' | undefined, isActive: boolean | undefined, options: { signal?: AbortSignal }): Promise<IncomeType[]>;
  async getIncomeTypes(
    paymentType?: 'Income' | 'Expense',
    isActive?: boolean,
    options?: { signal?: AbortSignal },
  ): Promise<IncomeType[]> {
    const q = buildQuery({ paymentType, isActive });
    return this.request<IncomeType[]>(`${pathForKind('income-types')}${q}`, { signal: options?.signal, cache: 'no-store' });
  }

  async getPaymentSources() {
    return this.getDict('payment-sources');
  }
  async getServices() {
    return this.getDict('services');
  }
  async getInvoiceReferenceDictionaries(options?: { signal?: AbortSignal }) {
    return this.request<InvoiceReferenceDictionaries>('/invoices/reference-dictionaries', { signal: options?.signal, cache: 'no-store' });
  }
  async getClientStatuses(options?: { signal?: AbortSignal }) {
    return this.getDict('client-statuses', options);
  }
  async getPaymentStatuses() {
    return this.getDict('payment-statuses');
  }
  async getDocumentStatuses(options?: { signal?: AbortSignal }) {
    return this.getDict('document-statuses', options);
  }

  // ===== Statistics =====
  async getMonthlyStats(year: number, month: number) {
    return this.request<MonthlyStats>(`/stats/month?year=${year}&month=${month}`);
  }

  // Расширенная статистика по диапазону месяцев (если на бэке включено /v2/stats/months)
  async getMonthlyStatsRange(params: {
    startYear: number;
    startMonth: number;
    endYear: number;
    endMonth: number;
  }) {
    const q = buildQuery(params);
    return this.request<{
      isPartial?: boolean;
      start: { year: number; month: number };
      end: { year: number; month: number };
      items: Array<{
        year: number;
        month: number;
        period: string;
        income: number;
        expense: number;
        profit: number;
        completionRate: number;
        counts: { completed: number; pending: number; overdue: number; total: number };
      }>;
    }>(`/v2/stats/months${q}`);
  }

  // ===== Installments =====
  async calculateInstallment(request: InstallmentRequest) {
    return this.request('/installments/calc', { method: 'POST', body: JSON.stringify(request) });
  }

  // Специализированные CRUD для IncomeType (с полем paymentType)
  async createIncomeType(data: Omit<IncomeType, 'id' | 'createdAt'>): Promise<IncomeType> {
    return this.request<IncomeType>(pathForKind('income-types'), {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateIncomeType(
    id: number,
    data: Omit<IncomeType, 'id' | 'createdAt'>,
  ): Promise<IncomeType> {
    return this.request<IncomeType>(`${pathForKind('income-types')}/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  // ===== Dictionaries (универсальный CRUD) =====
  async getDict<K extends DictKind>(kind: K, options?: { signal?: AbortSignal }): Promise<DictItemByKind<K>[]> {
    return this.request<DictItemByKind<K>[]>(pathForKind(kind), { signal: options?.signal, cache: 'no-store' });
  }

  async createDict<K extends DictKind>(
    kind: K,
    data: Omit<BaseDictItem, 'id'>, // можно передавать и description/colorHex
  ): Promise<DictItemByKind<K>> {
    return this.request<DictItemByKind<K>>(pathForKind(kind), {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateDict<K extends DictKind>(
    kind: K,
    id: number,
    data: Partial<Omit<BaseDictItem, 'id'>>,
  ): Promise<DictItemByKind<K>> {
    return this.request<DictItemByKind<K>>(`${pathForKind(kind)}/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteDict(kind: DictKind, id: number): Promise<void> {
    await this.request<void>(`${pathForKind(kind)}/${id}`, { method: 'DELETE' });
  }

  // ===== Accounts (подсказки для поля "Счёт") =====
  async getAccounts(params?: {
    clientId?: number;
    caseId?: number;
    q?: string;
    take?: number;
    withDate?: false;
    dedupe?: boolean;
  }): Promise<string[]>;

  async getAccounts(params: {
    clientId?: number;
    caseId?: number;
    q?: string;
    take?: number;
    withDate: true;
    dedupe?: boolean;
  }): Promise<AccountSuggestion[]>;

  async getAccounts(params?: {
    clientId?: number;
    caseId?: number;
    q?: string;
    take?: number;
    withDate?: boolean;
    dedupe?: boolean;
  }): Promise<string[] | AccountSuggestion[]> {
    const q = buildQuery({
      clientId: params?.clientId,
      caseId: params?.caseId,
      q: params?.q?.trim(),
      take: params?.take,
      withDate: params?.withDate,
      dedupe: params?.dedupe,
    });

    if (params?.withDate) {
      return this.request<AccountSuggestion[]>(`/accounts${q}`);
    }
    return this.request<string[]>(`/accounts${q}`);
  }

  async getAccountSuggestions(
    q?: string,
    opts?: {
      clientId?: number;
      caseId?: number;
      take?: number;
      withDate?: false;
      dedupe?: boolean;
    },
  ): Promise<string[]>;

  async getAccountSuggestions(
    q?: string,
    opts?: { clientId?: number; caseId?: number; take?: number; withDate: true; dedupe?: boolean },
  ): Promise<AccountSuggestion[]>;

  async getAccountSuggestions(
    q?: string,
    opts?: {
      clientId?: number;
      caseId?: number;
      take?: number;
      withDate?: boolean;
      dedupe?: boolean;
    },
  ): Promise<string[] | AccountSuggestion[]> {
    const base = {
      q,
      clientId: opts?.clientId,
      caseId: opts?.caseId,
      take: opts?.take ?? 10,
      dedupe: opts?.dedupe ?? true,
    };

    if (opts?.withDate === false) {
      return this.getAccounts({ ...base, withDate: false });
    }
    return this.getAccounts({ ...base, withDate: true });
  }

  /**
   * Сводная статистика по доходам/расходам с серверными расчётами.
   * Поддерживает фильтры: status и q (поиск).
   * Параметр r — cache-buster (передаём reloadToken).
   */
  async getSummaryStats(params?: {
    contractId?: number;
    invoiceId?: number;
    actId?: number;
    filterScope?: 'calendar' | 'payments';
    clientId?: number;
    caseId?: number;
    from?: string;
    to?: string;
    period?: PeriodKey;
    type?: 'Income' | 'Expense';
    status?: SummaryStatus;
    partialOnly?: boolean;
    clientRole?: ClientRole;
    q?: string;
    r?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<SummaryStats>(`/v2/stats/summary${q}`, { signal: options?.signal });
  }

  async getCashFlowReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CashFlowReport>(`/reports/cash-flow${q}`, { signal: options?.signal });
  }

  async getCashFlowForecastReport(params?: {
    from?: string;
    to?: string;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CashFlowForecastReport>(`/reports/cash-flow-forecast${q}`, { signal: options?.signal });
  }

  async getMoneyCategoryReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyCategoryReport>(`/reports/categories${q}`, { signal: options?.signal });
  }

  async getCounterpartyReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CounterpartyReport>(`/reports/counterparties${q}`, { signal: options?.signal });
  }

  async getProjectReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<ProjectReport>(`/reports/projects${q}`, { signal: options?.signal });
  }

  async getLegalWorkReport(params?: {
    from?: string;
    to?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<LegalWorkReport>(`/reports/legal-work${q}`, { signal: options?.signal });
  }

  async downloadLegalWorkReport(params?: {
    format?: 'csv' | 'excel' | 'pdf';
    from?: string;
    to?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
  }) {
    const { format = 'csv', ...filters } = params ?? {};
    const extension = format === 'excel' ? 'xls' : format;
    const q = buildQuery(filters);
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/reports/legal-work.${extension}${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/reports/legal-work.${extension} ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        `legal-work-report.${extension}`,
    };
  }

  async getLegalWorkReportPrintHtml(params?: {
    from?: string;
    to?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<string>(`/reports/legal-work.print${q}`);
  }

  async downloadManagementReport(params: {
    report: 'case-finance' | 'case-success' | 'current-cases' | 'tasks' | 'lawyer-workload' | 'overdue-deadlines' | 'case-activity' | 'cash-flow' | 'cash-flow-forecast' | 'cash' | 'bank' | 'plan-fact' | 'advances' | 'payment-priorities' | 'paid-accounts' | 'paid-invoices' | 'invoice-statuses' | 'act-statuses' | 'contract-statuses' | 'categories' | 'counterparties' | 'projects' | 'directions' | 'sales-points' | 'vat' | 'payment-orders' | 'payment-purposes' | 'match-statuses' | 'journal-statuses' | 'currencies' | 'cash-orders' | 'bank-statement-imports' | 'spreadsheet-imports';
    format: 'csv' | 'excel' | 'pdf';
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
    asOf?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
    lawyerUserId?: number;
    horizonDays?: number;
    deadlineType?: string;
    activity?: 'all' | 'inactive' | 'active' | 'escalated' | 'disabled';
    inactiveDays?: number;
    escalationDays?: number;
    limit?: number;
  }) {
    const { format, ...filters } = params;
    const extension = format === 'excel' ? 'xls' : format;
    const q = buildQuery(filters);
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/reports/management.${extension}${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/reports/management.${extension} ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        `${filters.report}-report.${extension}`,
    };
  }

  async getManagementReportPrintHtml(params: {
    report: 'case-finance' | 'case-success' | 'current-cases' | 'tasks' | 'lawyer-workload' | 'overdue-deadlines' | 'case-activity' | 'cash-flow' | 'cash-flow-forecast' | 'cash' | 'bank' | 'plan-fact' | 'advances' | 'payment-priorities' | 'paid-accounts' | 'paid-invoices' | 'invoice-statuses' | 'act-statuses' | 'contract-statuses' | 'categories' | 'counterparties' | 'projects' | 'directions' | 'sales-points' | 'vat' | 'payment-orders' | 'payment-purposes' | 'match-statuses' | 'journal-statuses' | 'currencies' | 'cash-orders' | 'bank-statement-imports' | 'spreadsheet-imports';
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
    asOf?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
    lawyerUserId?: number;
    horizonDays?: number;
    deadlineType?: string;
    activity?: 'all' | 'inactive' | 'active' | 'escalated' | 'disabled';
    inactiveDays?: number;
    escalationDays?: number;
    limit?: number;
  }) {
    const q = buildQuery(params);
    return this.request<string>(`/reports/management.print${q}`);
  }

  async getCaseActivityReport(params?: {
    inactiveDays?: number;
    escalationDays?: number;
    activity?: 'all' | 'inactive' | 'active' | 'escalated' | 'disabled';
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CaseActivityReport>(`/reports/case-activity${q}`, { signal: options?.signal });
  }

  async getCurrentCasesReport(params?: {
    asOf?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CurrentCasesReport>(`/reports/current-cases${q}`, { signal: options?.signal });
  }

  async getCaseFinanceReport(params?: {
    from?: string;
    to?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CaseFinanceReport>(`/reports/case-finance${q}`, { signal: options?.signal });
  }

  async getCaseSuccessReport(params?: {
    from?: string;
    to?: string;
    status?: string;
    responsibleUserId?: number;
    caseType?: string;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CaseSuccessReport>(`/reports/case-success${q}`, { signal: options?.signal });
  }

  async getLawyerWorkloadReport(params?: {
    asOf?: string;
    horizonDays?: number;
    lawyerUserId?: number;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<LawyerWorkloadReport>(`/reports/lawyer-workload${q}`, { signal: options?.signal });
  }

  async getOverdueProceduralDeadlinesReport(params?: {
    asOf?: string;
    deadlineType?: string;
    responsibleUserId?: number;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<OverdueProceduralDeadlinesReport>(`/reports/overdue-deadlines${q}`, { signal: options?.signal });
  }

  async getTaskReport(params?: {
    asOf?: string;
    scope?: 'open' | 'closed' | 'all';
    assigneeUserId?: number;
    limit?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<TaskReport>(`/reports/tasks${q}`, { signal: options?.signal });
  }

  async getDirectionReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<DirectionReport>(`/reports/directions${q}`, { signal: options?.signal });
  }

  async getSalesPointReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<SalesPointReport>(`/reports/sales-points${q}`, { signal: options?.signal });
  }

  async getVatReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<VatReport>(`/reports/vat${q}`, { signal: options?.signal });
  }

  async getPlanFactReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PlanFactReport>(`/reports/plan-fact${q}`, { signal: options?.signal });
  }

  async getAdvanceReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<AdvanceReport>(`/reports/advances${q}`, { signal: options?.signal });
  }

  async getPaymentPriorityReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PaymentPriorityReport>(`/reports/payment-priorities${q}`, { signal: options?.signal });
  }

  async getPaidAccountReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PaidAccountReport>(`/reports/paid-accounts${q}`, { signal: options?.signal });
  }

  async getPaidInvoiceReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PaidInvoiceReport>(`/reports/paid-invoices${q}`, { signal: options?.signal });
  }

  async getInvoiceStatusReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<InvoiceStatusReport>(`/reports/invoice-statuses${q}`, { signal: options?.signal });
  }

  async getActStatusReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<ActStatusReport>(`/reports/act-statuses${q}`, { signal: options?.signal });
  }

  async getContractStatusReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<ContractStatusReport>(`/reports/contract-statuses${q}`, { signal: options?.signal });
  }

  async getPaymentOrderReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PaymentOrderReport>(`/reports/payment-orders${q}`, { signal: options?.signal });
  }

  async getPaymentPurposeReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<PaymentPurposeReport>(`/reports/payment-purposes${q}`, { signal: options?.signal });
  }

  async getMatchStatusReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<MatchStatusReport>(`/reports/match-statuses${q}`, { signal: options?.signal });
  }

  async getJournalStatusReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<JournalStatusReport>(`/reports/journal-statuses${q}`, { signal: options?.signal });
  }

  async getCurrencyReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CurrencyReport>(`/reports/currencies${q}`, { signal: options?.signal });
  }

  async getCashOrderReport(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<CashOrderReport>(`/reports/cash-orders${q}`, { signal: options?.signal });
  }

  async getBankStatementImportReport(params?: {
    from?: string;
    to?: string;
    accountName?: string;
    counterpartyName?: string;
    clientId?: number;
    caseId?: number;
    contractId?: number;
    incomeTypeId?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<BankStatementImportReport>(`/reports/bank-statement-imports${q}`, { signal: options?.signal });
  }

  async getSpreadsheetImportReport(params?: {
    from?: string;
    to?: string;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery(params ?? {});
    return this.request<SpreadsheetImportReport>(`/reports/spreadsheet-imports${q}`, { signal: options?.signal });
  }

  /** Упрощённый вызов: сводка по клиенту. */
  async getClientSummaryStats(
    clientId: number,
    opts?: {
      contractId?: number;
      invoiceId?: number;
      actId?: number;
      filterScope?: 'calendar' | 'payments';
      from?: string;
      to?: string;
      period?: PeriodKey;
      type?: 'Income' | 'Expense';
      status?: SummaryStatus;
      clientRole?: ClientRole;
      q?: string;
    },
  ) {
    const q = buildQuery({ clientId, ...opts });
    return this.request<SummaryStats>(`/v2/stats/summary${q}`);
  }

  /** Упрощённый вызов: сводка по делу. */
  async getCaseSummaryStats(
    caseId: number,
    opts?: {
      contractId?: number;
      invoiceId?: number;
      actId?: number;
      filterScope?: 'calendar' | 'payments';
      from?: string;
      to?: string;
      period?: PeriodKey;
      type?: 'Income' | 'Expense';
      status?: SummaryStatus;
      clientRole?: ClientRole;
      q?: string;
    },
  ) {
    const q = buildQuery({ caseId, ...opts });
    return this.request<SummaryStats>(`/v2/stats/summary${q}`);
  }

  // ===== Money operations =====
  async getMoneyOperations(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    direction?: MoneyOperationDirection;
    accountingType?: MoneyOperationAccountingType;
    moneyAccountId?: number;
    accountName?: string;
    categoryName?: string;
    linkedInvoiceId?: number;
    search?: string;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyOperation[]>(`/money-operations${q}`);
  }

  async getMoneyOperationsPaged(
    params?: {
      from?: string;
      to?: string;
      source?: MoneyOperationSource;
      direction?: MoneyOperationDirection;
      accountingType?: MoneyOperationAccountingType;
      moneyAccountId?: number;
      accountName?: string;
      categoryName?: string;
      linkedInvoiceId?: number;
      search?: string;
      page?: number;
      pageSize?: number;
      balanceScope?: boolean;
      companyId?: number;
      currency?: string;
      rowsOnly?: boolean;
    },
    options?: { signal?: AbortSignal; cache?: RequestCache; expectedStatus?: number },
  ) {
    const { balanceScope, ...filters } = params ?? {};
    const q = buildQuery(filters);
    const path = balanceScope ? '/money-operations/balance/paged' : '/money-operations/paged';
    return this.request<PagedResult<MoneyOperation> & { summary: MoneyOperationsSummary }>(
      `${path}${q}`,
      { signal: options?.signal, cache: options?.cache, expectedStatus: options?.expectedStatus, headers: { 'X-PayPlanner-Currency-Contract': '1' } },
    );
  }

  async exportMoneyOperationsCsv(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    direction?: MoneyOperationDirection;
    accountingType?: MoneyOperationAccountingType;
    moneyAccountId?: number;
    accountName?: string;
    categoryName?: string;
    linkedInvoiceId?: number;
    search?: string;
    balanceScope?: boolean;
    companyId?: number;
    currency?: string;
  }, options?: { signal?: AbortSignal }) {
    const { balanceScope, ...filters } = params ?? {};
    const q = buildQuery(filters);
    const token = getAuthToken();
    const path = balanceScope ? '/money-operations/balance/export.csv' : '/money-operations/export.csv';
    const response = await fetch(`${API_BASE_URL}${path}${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      ...(options?.signal ? { signal: options.signal } : {}),
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/money-operations/export.csv ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'money-operations.csv',
    };
  }

  async exportMoneyOperationsPdf(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    direction?: MoneyOperationDirection;
    accountingType?: MoneyOperationAccountingType;
    moneyAccountId?: number;
    accountName?: string;
    categoryName?: string;
    linkedInvoiceId?: number;
    search?: string;
  }) {
    const q = buildQuery(params ?? {});
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/money-operations/export.pdf${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/money-operations/export.pdf ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'money-operations.pdf',
    };
  }

  async exportMoneyOperationsExcel(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    direction?: MoneyOperationDirection;
    accountingType?: MoneyOperationAccountingType;
    moneyAccountId?: number;
    accountName?: string;
    categoryName?: string;
    linkedInvoiceId?: number;
    search?: string;
  }) {
    const q = buildQuery(params ?? {});
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/money-operations/export.xls${q}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(
        `HTTP ${response.status} ${response.statusText} at ${API_BASE_URL}/money-operations/export.xls ${text ? `- ${text}` : ''}`,
      );
    }

    return {
      blob: await response.blob(),
      fileName:
        parseContentDispositionFileName(response.headers.get('content-disposition')) ??
        'money-operations.xls',
    };
  }

  async getMoneyOperationsPrintHtml(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    direction?: MoneyOperationDirection;
    accountingType?: MoneyOperationAccountingType;
    moneyAccountId?: number;
    accountName?: string;
    categoryName?: string;
    linkedInvoiceId?: number;
    search?: string;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<string>(`/money-operations/print${q}`);
  }

  async getMoneyOperationAccounts(params?: { source?: MoneyOperationSource }) {
    const q = buildQuery(params ?? {});
    return this.request<string[]>(`/money-operations/accounts${q}`);
  }

  async getMoneyAccounts(params?: { source?: MoneyOperationSource; activeOnly?: boolean; companyId?: number }, signal?: AbortSignal) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyAccount[]>(`/money-accounts${q}`, { signal, cache: 'no-store' });
  }

  async createMoneyAccount(payload: MoneyAccount) {
    return this.request<MoneyAccount>('/money-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateMoneyAccount(id: number, payload: MoneyAccount) {
    return this.request<MoneyAccount>(`/money-accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async deleteMoneyAccount(id: number) {
    return this.request<void>(`/money-accounts/${id}`, { method: 'DELETE' });
  }

  async getMoneyOperationAccountSummaries(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyOperationAccountSummary[]>(`/money-operations/account-summaries${q}`, {
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async getMoneyOperationDailyBalances(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyOperationDailyBalance[]>(`/money-operations/daily-balances${q}`, {
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async getMoneyBalanceReconciliationResults(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyBalanceReconciliationResult[]>(`/money-operations/balance-reconciliation${q}`, {
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async runMoneyBalanceReconciliation(params?: {
    from?: string;
    to?: string;
    source?: MoneyOperationSource;
    accountName?: string;
    moneyAccountId?: number;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<MoneyBalanceReconciliationRunResult>(`/money-operations/balance-reconciliation/run${q}`, {
      method: 'POST',
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async getMoneyInvoiceVat(invoiceId: number, moneyAccountId: number, direction: 'Income' | 'Expense', source: 'Bank' | 'Cash', signal?: AbortSignal) {
    const query = new URLSearchParams({ invoiceId: String(invoiceId), moneyAccountId: String(moneyAccountId), direction, source });
    return this.request<{
      invoiceId: number;
      moneyAccountId: number;
      companyId: number;
      direction: 'Income' | 'Expense';
      source: 'Bank' | 'Cash';
      state: 'single' | 'mixed' | 'unspecified';
      rate: string | null;
    }>(`/money-operations/invoice-vat?${query}`, { signal, cache: 'no-store' });
  }

  async getMoneyOperation(id: number, signal?: AbortSignal) {
    return this.request<MoneyOperation>(`/money-operations/${id}`, { signal, cache: 'no-store' });
  }

  async getMoneyOperationInvoiceCandidates(id: number, search?: string, signal?: AbortSignal) {
    const term = search?.trim();
    const suffix = term ? `/search?${new URLSearchParams({ search: term })}` : '';
    return this.request<MoneyOperationInvoiceCandidate[]>(`/money-operations/${id}/invoice-candidates${suffix}`, { signal, cache: 'no-store' });
  }

  async getMoneyOperationInvoiceCandidatePage(id: number, search?: string, cursor?: string, signal?: AbortSignal) {
    const query = new URLSearchParams();
    if (search?.trim()) query.set('search', search.trim());
    if (cursor) query.set('cursor', cursor);
    const suffix = query.size ? `?${query}` : '';
    return this.request<MoneyOperationInvoiceCandidatePage>(`/money-operations/${id}/invoice-candidates/pages${suffix}`, { signal, cache: 'no-store' });
  }

  async createMoneyOperation(payload: MoneyOperation) {
    return this.request<MoneyOperation>('/money-operations', {
      method: 'POST',
      body: JSON.stringify({ ...payload, isBankImportProtected: undefined }),
    });
  }

  async createMoneyOperationTransfer(payload: MoneyOperationTransferRequest) {
    return this.request<MoneyOperationTransferResponse>('/money-operations/transfer', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async updateMoneyOperation(id: number, payload: MoneyOperation) {
    return this.request<MoneyOperation>(`/money-operations/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...payload, isBankImportProtected: undefined }),
    });
  }

  async ignoreMoneyOperation(id: number) {
    return this.request<MoneyOperation>(`/money-operations/${id}/ignore`, { method: 'POST' });
  }

  async linkMoneyOperationInvoice(id: number, payload: { invoiceId: number; comment?: string | null }) {
    return this.request<MoneyOperation>(`/money-operations/${id}/link-invoice`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getLateReceiptCreditEvidence(id: number, signal: AbortSignal) {
    return this.request<{ caseId: number; documents: { id: number; version: number; fileName: string }[] }>(
      `/money-operations/${id}/late-receipt/credit-evidence`, { signal, cache: 'no-store' },
    );
  }

  async creditLateReceipt(id: number, payload: { consentDocumentId: number; consentVersion: number; confirmedConsent: boolean }) {
    return this.request<{ alreadyCredited: boolean }>(`/money-operations/${id}/late-receipt/credit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async requestLateReceiptRefund(id: number, reason: string) {
    return this.request<{ alreadyRequested: boolean }>(`/money-operations/${id}/late-receipt/refund-request`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async deleteMoneyOperation(id: number) {
    return this.request<void>(`/money-operations/${id}`, { method: 'DELETE' });
  }

  async importBankStatement(file: File, context: { companyId: number; moneyAccountId: number }) {
    const payload = new FormData();
    payload.append('file', file);
    payload.append('companyId', String(context.companyId));
    payload.append('moneyAccountId', String(context.moneyAccountId));
    return this.request<BankStatementImportResult>('/money-operations/bank-statement/import', {
      method: 'POST',
      body: payload,
    });
  }

  async runBankStatementAutoImport(context: { companyId: number; moneyAccountId: number }) {
    return this.request<BankStatementAutoImportRunResult>(`/money-operations/bank-statement/auto-import/run${buildQuery(context)}`, {
      method: 'POST',
    });
  }

  async getBankStatementImports(params?: { page?: number; pageSize?: number }, signal?: AbortSignal) {
    const q = buildQuery(params ?? {});
    return this.request<PagedResult<BankStatementImportBatch>>(`/money-operations/bank-statement/imports${q}`, signal ? { signal } : undefined);
  }

  async getPendingBankStatementImports(signal?: AbortSignal) {
    return this.request<{ batchIds: number[] }>('/money-operations/bank-statement/imports/pending', {
      cache: 'no-store', signal,
    });
  }

  async claimBankStatementImport(id: number, signal?: AbortSignal) {
    return this.request<{ claimId: string; expiresAt: string }>(`/money-operations/bank-statement/imports/${id}/claim`, {
      method: 'POST', signal,
    });
  }

  async markBankStatementImportSeen(id: number, claimId: string, signal?: AbortSignal) {
    return this.request<{ seen: boolean }>(`/money-operations/bank-statement/imports/${id}/seen`, {
      method: 'POST', body: JSON.stringify({ claimId }), signal,
    });
  }

  async getBankStatementImport(id: number, page?: number, search?: string, signal?: AbortSignal) {
    const parameters = new URLSearchParams();
    if (page !== undefined) parameters.set('page', String(page));
    if (search?.trim()) parameters.set('search', search.trim());
    const query = parameters.size ? `?${parameters}` : '';
    return this.request<BankStatementImportBatchDetail>(`/money-operations/bank-statement/imports/${id}${query}`, signal ? { signal } : undefined);
  }

  async rollbackBankStatementImport(id: number) {
    return this.request<BankStatementImportRollbackResult>(`/money-operations/bank-statement/imports/${id}/rollback`, {
      method: 'POST',
    });
  }

  async reprocessBankStatementImport(id: number) {
    return this.request<BankStatementImportResult>(`/money-operations/bank-statement/imports/${id}/reprocess`, {
      method: 'POST',
    });
  }

  async createCashOrderFromPayment(paymentId: number) {
    return this.request<CashOrder>(`/cash-orders/from-payment/${paymentId}`, { method: 'POST' });
  }

  async createCashOrderFromMoneyOperation(operationId: number) {
    return this.request<CashOrder>(`/cash-orders/from-money-operation/${operationId}`, { method: 'POST' });
  }

  async getNextCashOrderNumber(type: CashOrder['type'], date: string) {
    const q = buildQuery({ type, date });
    return this.request<NextCashOrderNumber>(`/cash-orders/next-number${q}`);
  }

  async createCashOrder(payload: CashOrder) {
    return this.request<CashOrder>('/cash-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getCashOrdersPaged(params?: {
    from?: string;
    to?: string;
    type?: 'Incoming' | 'Outgoing';
    status?: 'Draft' | 'Posted' | 'Cancelled';
    search?: string;
    accountName?: string;
    moneyAccountId?: number;
    page?: number;
    pageSize?: number;
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 25,
    });
    return this.request<PagedResult<CashOrder>>(`/cash-orders/paged${q}`, options);
  }

  async getCashBookSettings(options?: Pick<RequestInit, 'signal'>) {
    return this.request<{ showVatSummary: boolean }>('/cash-orders/cashbook/settings', {
      signal: options?.signal,
      cache: 'no-store',
    });
  }

  async updateCashBookSettings(payload: { showVatSummary: boolean }) {
    return this.request<{ showVatSummary: boolean }>('/cash-orders/cashbook/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async getCashBook(
    params?: {
      from?: string;
      to?: string;
      accountName?: string;
      moneyAccountId?: number;
      counterpartyName?: string;
      clientId?: number;
      caseId?: number;
      contractId?: number;
      incomeTypeId?: number;
    },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery(params ?? {});
    return this.request<CashBookSummary>(`/cash-orders/cashbook${q}`, {
      signal: options?.signal,
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async getCashBookPrintHtml(params?: { from?: string; to?: string; accountName?: string; moneyAccountId?: number }) {
    const q = buildQuery(params ?? {});
    return this.request<string>(`/cash-orders/cashbook/print${q}`);
  }

  async getCashOrderRegister(
    params?: {
      from?: string;
      to?: string;
      type?: 'Incoming' | 'Outgoing';
      status?: 'Draft' | 'Posted' | 'Cancelled';
      search?: string;
      accountName?: string;
      moneyAccountId?: number;
      page?: number;
      pageSize?: number;
    },
    options?: { signal?: AbortSignal },
  ) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 25,
    });
    return this.request<CashOrderRegister>(`/cash-orders/register${q}`, {
      signal: options?.signal,
      headers: { 'X-PayPlanner-Currency-Contract': '1' },
    });
  }

  async getCashOrderRegisterPrintHtml(params?: {
    from?: string;
    to?: string;
    type?: 'Incoming' | 'Outgoing';
    status?: 'Draft' | 'Posted' | 'Cancelled';
    search?: string;
    accountName?: string;
    moneyAccountId?: number;
  }) {
    const q = buildQuery(params ?? {});
    return this.request<string>(`/cash-orders/register/print${q}`);
  }

  async getCashInventories(params?: {
    from?: string;
    to?: string;
    accountName?: string;
    moneyAccountId?: number;
    page?: number;
    pageSize?: number;
  }) {
    const q = buildQuery({
      ...(params ?? {}),
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 10,
    });
    return this.request<PagedResult<CashInventory> & { moneyAccountId?: number | null }>(`/cash-orders/inventories${q}`);
  }

  async createCashInventory(payload: CashInventoryCreateRequest) {
    return this.request<CashInventory>('/cash-orders/inventories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getCashOrder(id: number) {
    return this.request<CashOrder>(`/cash-orders/${id}`);
  }

  async updateCashOrder(id: number, payload: CashOrder) {
    return this.request<CashOrder>(`/cash-orders/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async cancelCashOrder(id: number, reason?: string) {
    return this.request<CashOrder>(`/cash-orders/${id}/cancel`, {
      method: 'POST',
      body: reason ? JSON.stringify({ reason }) : undefined,
    });
  }

  async postCashOrder(id: number) {
    return this.request<CashOrder>(`/cash-orders/${id}/post`, { method: 'POST' });
  }

  async deleteCashOrder(id: number) {
    return this.request<void>(`/cash-orders/${id}`, { method: 'DELETE' });
  }

  async copyCashOrder(id: number) {
    return this.request<CashOrder>(`/cash-orders/${id}/copy`, { method: 'POST' });
  }

  async getCashOrderPrintHtml(id: number) {
    return this.request<string>(`/cash-orders/${id}/print`);
  }

  async getCashOrderPrintHtmlForPayment(paymentId: number) {
    return this.request<string>(`/cash-orders/payment/${paymentId}/print`);
  }

  async downloadCashOrderPdf(id: number) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/cash-orders/${id}/pdf`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async downloadCashOrderWord(id: number) {
    const token = getAuthToken();
    const response = await fetch(`${API_BASE_URL}/cash-orders/${id}/word`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });

    if (!response.ok) {
      const text = await extractResponseErrorMessage(response);
      throw new Error(text || `HTTP ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  getCashOrderPrintUrl(id: number) {
    return `${API_BASE_URL}/cash-orders/${id}/print`;
  }

  async getUserActivityLogs(params?: {
    page?: number;
    pageSize?: number;
    from?: string;
    to?: string;
    fromUtc?: string;
    toUtc?: string;
    userId?: number;
    category?: string;
    action?: string;
    section?: string;
    httpMethod?: string;
    status?: UserActivityStatus;
    search?: string;
    searchAliases?: readonly string[];
  }, options?: { signal?: AbortSignal }) {
    const q = buildQuery({
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 50,
      from: params?.from,
      to: params?.to,
      fromUtc: params?.fromUtc,
      toUtc: params?.toUtc,
      userId: params?.userId,
      category: params?.category,
      action: params?.action,
      section: params?.section,
      httpMethod: params?.httpMethod,
      status: params?.status,
      search: params?.search,
      searchAliases: params?.searchAliases,
    });
    return this.request<UserActivityLogResponse>(`/user-activity${q}`, {
      signal: options?.signal,
    });
  }

  async getUserActivityFilters() {
    return this.request<UserActivityFiltersResponse>('/user-activity/filters');
  }

  async getUsersOnline() {
    return this.request<UserOnlineResponse>('/user-activity/online');
  }

  async sendUserActivityHeartbeat() {
    return this.request<void>('/user-activity/heartbeat', {
      method: 'POST',
    });
  }

  async getUserActivityMaintenance() {
    return this.request<UserActivityMaintenanceDto>('/user-activity/admin/maintenance');
  }

  async updateUserActivitySettings(payload: { isEnabled: boolean; retentionDays?: number | null }) {
    return this.request<UserActivityMaintenanceDto>('/user-activity/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async logUserActivity(payload: CreateUserActivityInput) {
    return this.request<UserActivityLogItem>('/user-activity', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async deleteUserActivityLogs() {
    return this.request<UserActivityCleanupResultDto>('/user-activity/admin/cleanup', {
      method: 'POST',
    });
  }

  async compactUserActivityDatabase() {
    return this.request<UserActivityCompactionResultDto>('/user-activity/admin/compact', {
      method: 'POST',
    });
  }
}

export const apiService = new ApiService();

// ---- types import ----
import type {
  AccountRegistryRow,
  AccountsSummary,
  PayablesDashboard,
  Act,
  ActInput,
  ActResponsible,
  ActStatus,
  ActWorkflowStatus,
  ActsSummary,
  Contract,
  ContractInput,
  ContractStatus,
  ContractTerminationCheck,
  ContractTerminationCase,
  ContractTerminationInstallmentDecision,
  ContractTerminationScheduleState,
  ContractTerminationSettlementPreview,
  ContractTerminationReconciliation,
  ContractTerminationReconciliationVersion,
  ContractTerminationReconciliationObjection,
  ContractTerminationReconciliationAcceptance,
  ContractTerminationReconciliationSignatureException,
  ContractTerminationWorkCalculation,
  ContractTerminationWorkResult,
  ContractTerminationWorkReview,
  ContractTerminationServiceAct,
  ContractTerminationWorkDisputeAction,
  ContractTerminationWorkDisputeMutation,
  ContractTerminationDebt,
  ContractTerminationRemainderInvoice,
  ContractTerminationScheduleReceipt,
  ContractTerminationReconciliationDisputeFiles,
  ContractTerminationDisputeProtocolInput,
  ContractTerminationReconciliationRejection,
  InvoiceAccrualReversal,
  ContractTerminationConfirmation,
  ContractTerminationConfirmationPreview,
  ContractTerminationConfirmationRequest,
  SavedContractTerminationDraft,
  ClientRole,
  Payment,
  PaymentKind,
  PaymentPayload,
  Invoice,
  InvoiceClientRole,
  InvoiceInput,
  InvoiceWorkflowStatus,
  InvoiceSummary,
  PaymentStatus,
  Client,
  ClientInput,
  ClientCaseFinanceSummary,
  ClientCaseExpenseDetail,
  BankAccountItem,
  BankConnectionItem,
  BankStatementRun,
  BankStatementPeriodRequest,
  BankSyncLogPage,
  TaxRegisterBook,
  SalesRequestClientCasePage,
  SalesRequestClientOption,
  SalesRequestCreateInput,
  SalesRequestDetail,
  SalesRequestItem,
  SalesRequestPage,
  SalesRequestReport,
  SalesRequestStatusItem,
  TaxRegisterEntryInput,
  TaxRegisterEntryItem,
  TaxRegisterEntryPage,
  TaxRegisterJournalPage,
  CompanyBranch,
  CompanyBranchInput,
  DocumentSellerSelection,
  OwnCompanyOption,
  RequisitesCheck,
  LegalEntityDetail,
  LegalEntityInput,
  LegalEntityDadataDetails,
  LegalEntitySuggestion,
  LegalEntitySummary,
  InstallmentRequest,
  ClientStats,
  DealType,
  IncomeType,
  PaymentSource,
  ServiceDictionaryItem,
  ServiceCategoryDictionaryItem,
  PaymentStatusEntity,
  DocumentStatusEntity,
  CaseCalendarEvent,
  CaseCalendarSummary,
  ClientCaseCourt,
  ClientCaseCourtComplaint,
  ClientCaseCourtEvent,
  ClientCaseCourtEventHistory,
  ClientCaseCourtInstance,
  ClientCaseCourtParty,
  ClientCaseProceduralDeadline,
  ProceduralDeadlineCalendarSettings,
  ProceduralDeadlineCalculationPayload,
  ProceduralDeadlineCalculationResult,
  UpsertClientCaseCourtComplaintPayload,
  UpsertClientCaseCourtEventPayload,
  UpsertClientCaseCourtInstancePayload,
  UpsertClientCaseCourtPayload,
  UpsertClientCaseCourtPartyPayload,
  UpsertClientCaseProceduralDeadlinePayload,
  ClientStatus,
  MonthlyStats,
  ClientCase,
  CourtCasesRegistrySummary,
  CourtReportOverview,
  CourtWorkload,
  CourtTomorrowHearing,
  ExpiringCaseAppeal,
  CaseAppealDecision,
  CaseAppealReminder,
  ClientCaseAccessRequest,
  ClientCaseAccessRequestResolution,
  ClientCaseActivity,
  ClientCaseConversationEntry,
  ClientCaseCourtSyncJournalEntry,
  ClientCaseCourtSyncBinding,
  ClientCaseCourtSyncBindRequest,
  ClientCaseCourtSyncLog,
  CourtSyncHealthPage,
  ClientCaseCourtSyncProvider,
  ClientCaseCourtSyncRun,
  ClientCaseCourtSyncRunRequest,
  ClientCaseCourtSyncSearchRequest,
  ClientCaseCourtSyncSearchResult,
  ClientCaseCourtSyncSettings,
  ClientCaseDocument,
  ClientCaseHearingPreparation,
  ClientCaseDocumentTemplate,
  ClientCaseDocumentTemplateToken,
  RenderedCaseDocumentTemplate,
  CaseFinanceFilters,
  ClientCaseFinanceDetail,
  CaseFinanceRegistryPage,
  CaseFinanceRegistryQuery,
  CourtRecoveryOverview,
  ClientCaseRelatedParty,
  ClientCaseSummary,
  ClientCaseTimelineEntry,
  ClientCaseWorkOrder,
  ClientCaseWorkOrderAct,
  ClientCaseWorkOrderContract,
  ClientCaseWorkOrderInvoice,
  ExternalWorkOrderApprovalStatus,
  ExternalWorkOrderApprovalInput,
  ExternalWorkOrderApprovalPreview,
  ExternalWorkOrderApprovalHistory,
  PublicWorkOrderApproval,
  PublicWorkOrderApprovalDecision,
  WorkOrderApprovalDecision,
  AccountSuggestion,
  SummaryStats,
  PeriodKey,
  SummaryStatus,
  BankStatementAutoImportRunResult,
  BankStatementImportResult,
  BankStatementImportReport,
  SpreadsheetImportReport,
  CashBookSummary,
  CashInventory,
  CashInventoryCreateRequest,
  CashOrder,
  CashOrderRegister,
  NextCashOrderNumber,
  BankStatementImportBatch,
  BankStatementImportBatchDetail,
  BankStatementImportRollbackResult,
  MoneyAccount,
  MoneyOperation,
  MoneyOperationAccountingType,
  MoneyOperationDirection,
  MoneyOperationSource,
  MoneyOperationTransferRequest,
  MoneyOperationTransferResponse,
  CashFlowReport,
  CashFlowForecastReport,
  MoneyCategoryReport,
  CounterpartyReport,
  ProjectReport,
  LegalWorkReport,
  CaseFinanceReport,
  CaseSuccessReport,
  CaseActivityReport,
  CurrentCasesReport,
  LawyerWorkloadReport,
  OverdueProceduralDeadlinesReport,
  TaskReport,
  DirectionReport,
  SalesPointReport,
  VatReport,
  PlanFactReport,
  AdvanceReport,
  PaymentPriorityReport,
  PaidAccountReport,
  PaidInvoiceReport,
  InvoiceStatusReport,
  ActStatusReport,
  ContractStatusReport,
  PaymentOrderReport,
  PaymentPurposeReport,
  MatchStatusReport,
  JournalStatusReport,
  CurrencyReport,
  CashOrderReport,
  MoneyOperationAccountSummary,
  MoneyBalanceReconciliationResult,
  MoneyBalanceReconciliationRunResult,
  MoneyOperationDailyBalance,
  MoneyOperationInvoiceCandidate,
  MoneyOperationInvoiceCandidatePage,
  MoneyOperationsSummary,
  PaymentsListSummary,
  PaymentAdvanceReviewDiagnosticsResponse,
  PaymentAdvanceReviewStatus,
  ClientBalanceSummary,
  ClientBalanceTransaction,
  ApplyClientBalanceResult,
  BalanceApplicationCommand,
  TransferPaymentRemainderResponse,
  RollbackPaymentRemainderTransferResponse,
  PartialPaymentRemainderCandidatesResponse,
  PaymentRemainderConfirmation,
  CleanedAddress,
  DadataAddressSuggestion,
  ClientReferenceItem,
  ClientPassport,
  ClientPassportInput,
  PowerOfAttorney,
  PowerOfAttorneyInput,
} from '../types';
import { BaseDictItem } from '../types/dictionaries';
import type { RolePermissions } from '../types/permissions';
import type { CreateUserActivityInput, UserActivityFiltersResponse, UserActivityLogItem, UserActivityLogResponse, UserActivityStatus, UserOnlineResponse } from '../types/userActivity';
import type {
  TaskJournalAssignee,
  TaskJournalAutomationCreateResult,
  TaskJournalCaseAutomationCandidate,
  TaskJournalCaseAutomationSummary,
  TaskBillingContext,
  TaskBillingInvoiceOption,
  TaskJournalComment,
  TaskJournalDeadlineChangeRequest,
  TaskJournalFile,
  TaskJournalBulkUpdatePayload,
  TaskJournalBulkUpdateResult,
  TaskJournalItem,
  TaskJournalNotification,
  TaskJournalStatus,
  TaskJournalTemplate,
  TaskJournalTemplateBindingType,
  TaskJournalTemplateUpsertPayload,
  TaskJournalUpsertPayload,
} from '../utils/taskJournalStore';
