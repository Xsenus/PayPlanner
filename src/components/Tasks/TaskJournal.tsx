import { TaskObserverPicker } from './TaskObserverPicker';
import type { TaskObserverCandidate } from '../../services/api';
import { calendarVisibleRange } from './calendarVisibleRange';
import { TaskCalendarMoveDialog } from './TaskCalendarMoveDialog';
import { TaskCalendarSelection } from './TaskCalendarSelection';
import { useTaskCalendarComments } from './useTaskCalendarComments';
import { labelCalendarEmployees, normalizeCalendarSelection, resolveCalendarSelection, type CalendarSelection } from './taskCalendarSelectionPreferences';
import { TaskBillingAnalysisPanel } from './TaskBillingAnalysisPanel';
import { TaskBillingReconciliation } from './TaskBillingReconciliation';
import { loadAllTaskJournalItems } from './loadAllTaskJournalItems';
import { subscribeOnPermissionsChange } from '../../services/permissionsService';
import { taskStatusClass as statusClass, taskStatusOptions as STATUS_OPTIONS } from '../../utils/taskStatusClass';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { CALENDAR_TASK_VISIBILITY_SETTINGS_HREF } from '../../utils/calendarSettingsNavigation';
import { TaskUploadStatusPanel } from './TaskUploadStatusPanel';
import { TaskTimerPanel } from './TaskTimerPanel';
import { TASK_TYPE_OPTIONS as TYPE_OPTIONS } from './taskTypeOptions';
import { submitTaskFileUpload, TaskFileUploadWaitingError } from '../../services/taskFileUpload';
import { SystemDateInput } from '../ui/SystemDateInput';
import { SystemSelect } from '../ui/SystemSelect';
import { useTaskBulkBilling } from './useTaskBulkBilling';
import { hasTaskBillingContract, isCaseFreeTaskGroup } from './taskBulkBilling';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import {
  AlarmClock,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Bell,
  Bookmark,
  CalendarDays,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Copy,
  Download,
  Eye,
  ExternalLink,
  FileText,
  History,
  Inbox,
  LayoutGrid,
  ListFilter,
  Loader2,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Paperclip,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Search,
  Send,
  ShieldAlert,
  Scale,
  TimerReset,
  Trash2,
  UploadCloud,
  UsersRound,
  WalletCards,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useDialog } from '../../hooks/useDialog';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { useClients } from '../../hooks/useClients';
import { useClientCases } from '../../hooks/useClientCases';
import { useDocumentDeliveryOwner, type DocumentReadOwner, type DocumentDeliveryRead } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
import { useDictionarySnapshot } from '../../hooks/useDictionarySnapshot';
import { useLegalEntities } from '../../hooks/useLegalEntities';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useToast } from '../../hooks/useToast';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { usePersistedTableSettings } from '../../hooks/usePersistedTableSettings';
import {
  apiService,
  type TaskCompletionRoute,
  type TaskJournalListParams,
  type TaskJournalListSummary,
  type TaskJournalSettingsDto,
} from '../../services/api';
import { TablePagination } from '../ui/TablePagination';
import { loadTaskWeekSchedule } from '../../services/taskWeekSchedule';
import {
  clearOfflineCalendarSnapshot,
  getOfflineCalendarTrustedDevice,
  loadOfflineCalendarSnapshot,
  revokeOfflineCalendarSnapshot,
  OFFLINE_CALENDAR_DENIED_KEY_PREFIX,
  OFFLINE_CALENDAR_OWNER_KEY,
  restoreOfflineCalendarAccess,
  saveOfflineCalendarSnapshot,
  setOfflineCalendarTrustedDevice,
  type OfflineCalendarSnapshot,
} from '../../services/offlineCalendarStore';
import {
  TaskStickerBadge,
  TaskStickerStylesProvider,
} from './TaskStickerBadge';
import {
  cloneDefaultTaskStickerStyles,
  normalizeTaskStickerStyles,
  taskPriorityStickerKey,
  type TaskStickerKey,
} from '../../utils/taskStickerStyles';
import type { CaseCalendarEvent, CaseCalendarSummary, Client, ClientCase, LegalEntitySummary } from '../../types';
import type { MenuSectionPermissions, TaskSectionPermissions } from '../../types/permissions';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { createClientRequestId } from '../../utils/clientRequestId';
import { formatCurrencySmart } from '../../utils/formatters';
import {
  parseInstant,
  formatDateHeadingInTimeZone,
  formatDateTimeInTimeZone,
  fromTimeZoneDateTimeInput,
  getZonedParts,
  toTimeZoneDateKey,
  toTimeZoneDateTimeInput,
} from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_OPTIONS, USER_TIME_ZONE_SETTING_KEY } from '../../utils/timeZoneOptions';
import {
  TASK_JOURNAL_REALTIME_EVENT,
} from '../../services/realtimeNotifications';
import {
  emitUserNotificationsChanged,
  isTaskJournalRealtimeChange,
  USER_NOTIFICATIONS_EVENT,
  type UserNotificationsChangedDetail,
} from '../../utils/userNotifications';
import {
  isTaskJournalActive,
  DEADLINE_REVIEWER_UNAVAILABLE_HINT,
  isTaskOverdue,
  TASK_JOURNAL_EVENT,
  type TaskJournalAssignee,
  type TaskJournalCaseAutomationCandidate,
  type TaskJournalCaseAutomationSummary,
  type TaskBillingContext,
  type TaskBillingInvoiceOption,
  type TaskJournalChannel,
  type TaskJournalComment,
  type TaskJournalDeadlineChangeRequest,
  type TaskJournalFile,
  type TaskJournalItem,
  type TaskJournalBulkUpdatePayload,
  type TaskJournalParticipant,
  type TaskJournalParticipantRole,
  type TaskJournalPriority,
  type TaskJournalReminder,
  type TaskRecurrenceFrequency,
  type TaskJournalStatus,
  type TaskJournalType,
  type TaskJournalUpsertPayload,
} from '../../utils/taskJournalStore';
import { taskInvoiceDescription, type InvoiceEditorDraftState } from '../../utils/invoiceEditorBridge';
import {
  DEFAULT_TASK_NOTIFICATION_DEFAULTS,
  parseTaskNotificationDefaults,
  TASK_NOTIFICATION_DEFAULTS_SETTING_KEY,
  TASK_REMINDER_DEFAULT_OPTIONS,
  type TaskNotificationDefaults,
} from '../../utils/taskNotificationDefaults';
import { applyTaskTemplateDefaults, type TaskTemplateField } from '../../utils/taskTemplateApplication';
import {
  FORCED_TASK_SNOOZE_OPTIONS,
  FORCED_TASK_SNOOZES_EVENT,
  getForcedTaskSnoozeStorageKey,
  getForcedTaskApprovalSnoozeKey,
  getForcedTaskDeadlineChangeSnoozeKey,
  readForcedTaskSnoozes,
  snoozeForcedTaskActions,
} from '../../utils/forcedTaskActionSnoozes';
import { LookupSelect, type LookupSelectOption } from '../ui/LookupSelect';
import { TaskTemplatesPanel } from './TaskTemplatesPanel';
import { TaskChatPanel } from '../Messenger/InternalMessenger';
import { TaskJournalColumnSettings, TaskTableColumns } from './TaskJournalColumnSettings';
import { TASK_JOURNAL_TABLE_COLUMNS, type TaskJournalSortKey, type TaskTableColumnKey } from '../../utils/taskJournalColumns';

const EMPTY_TASK_ASSIGNEES: TaskJournalAssignee[] = [];

type ViewMode = 'list' | 'board' | 'calendar' | 'timeline';
type TaskCardLayoutMode = 'compact' | 'expanded';
type PeriodMode = 'day' | 'week' | 'month' | 'all';
type QuickFilter = 'all' | 'assignedToMe' | 'authoredByMe' | 'untriaged' | 'observer' | 'approver' | 'underControl';
type MetricFilter = 'none' | 'active' | 'overdue' | 'today' | 'highPriority';
type TaskStatusFilter = TaskJournalStatus | 'active' | 'all' | 'overdue';
type TaskCalendarColorMode = 'smart' | 'priority' | 'status';
type TaskCalendarConflictPolicy = 'warn' | 'block';
type TaskCalendarLoadWarningMode = 'strict' | 'standard' | 'relaxed';
type IcsReminderPreset = 'default' | 'hour' | 'twoHours' | 'day';
type TaskPlanningReportFormat = 'html' | 'word' | 'pdf';
const TASK_COLUMN_MIN_WIDTH = 96;
type TaskTableLayoutSettings = {
  setColumnWidths: ReturnType<typeof usePersistedTableSettings<TaskTableColumnKey>>['setColumnWidths'];
  orderedVisibleColumns: TaskTableColumnKey[];
  getTableWidth: (extraWidth?: number, minimumWidth?: number) => number;
  getColumnWidth: (key: TaskTableColumnKey) => number;
  handleResizeStart: (key: TaskTableColumnKey, event: ReactMouseEvent<HTMLDivElement>) => void;
};
type TaskJournalContextFilter = {
  clientId?: number | null;
  legalEntityId?: number | null;
  objectName?: string | null;
  title?: string | null;
};
type TaskCommentDraft = { text: string; external: boolean; clientRequestId?: string };
type ModalState = {
  mode: 'create' | 'edit' | 'view';
  task?: TaskJournalItem;
  failedComment?: { taskId: number; userId: number | null; draft: TaskCommentDraft };
  recoveredApproval?: boolean;
  approvalSource?: TaskJournalItem;
  dueAt?: string;
  defaults?: Partial<TaskJournalUpsertPayload>;
} | null;
type DeadlineChangeDecisionPromptState = {
  task: TaskJournalItem;
  request: TaskJournalDeadlineChangeRequest;
} | null;
type ApprovalDecisionPromptState = {
  task: TaskJournalItem;
  participant: TaskJournalParticipant;
} | null;
type TaskJournalMode = 'journal' | 'approvals' | 'untriaged' | 'billing' | 'unbilled';
type TaskJournalPreferenceMode = TaskJournalMode | 'counterparty';
type TaskApprovalFinalAction = 'complete' | 'returnToAssignee';
type ApprovalDecisionOutcome = 'saved' | 'failed' | 'conflict';
const APPROVAL_VERSION_CONFLICT = 'Задача изменилась. Откройте её заново и перечитайте результат перед решением.';
type TaskJournalProps = {
  initialView?: ViewMode;
  billingAnalysisMode?: boolean;
  initialBillingFilter?: 'unbilled';
  mode?: TaskJournalMode;
  embedded?: boolean;
  contextFilter?: TaskJournalContextFilter;
  underControlOnly?: boolean;
  routeTaskId?: number | null;
  openRouteTaskChat?: boolean;
  routeTaskChatMessageId?: number;
  onRouteTaskChange?: (taskId: number | null) => void;
  onOpenClient?: (clientId: number, caseId?: number | null) => void | Promise<void>;
  onOpenCase?: (caseId: number, clientId?: number | null) => void | Promise<void>;
  onOpenLegalEntity?: (legalEntityId: number) => void | Promise<void>;
  onCreateInvoiceDraft?: (draft: InvoiceEditorDraftState) => void;
  overdueFilterSignal?: number;
};

type TaskCreationWizardState = {
  defaults: Partial<TaskJournalUpsertPayload>;
  dueAt?: string;
  autoLoadBilling?: boolean;
} | null;

type TaskForm = TaskJournalUpsertPayload & { dueAt: string; approvalDueAt: string | null };
type TaskCreationSchedule =
  | { confirmed: true }
  | { confirmed: false; confirmConflict: () => Promise<boolean> };
type TaskCreationMaterials = {
  commentDraft: TaskCommentDraft;
  owner: DocumentDeliveryRead | null;
  files: File[];
  schedule?: TaskCreationSchedule;
};

const EXTERNAL_CALENDAR_COMMENT_HELP =
  'Без отметки комментарий останется только в CRM. С отметкой его смогут прочитать все, у кого есть доступ к описанию события в Google или Яндекс Календаре. Если места не хватит, комментарий не попадёт в событие. После отзыва разрешения описание обновится при следующей успешной синхронизации.';

function isKeyword(value: string | null | undefined): value is string {
  return Boolean(value);
}

type TaskJournalFilterPreferences = {
  viewMode: ViewMode;
  calendarColorMode: TaskCalendarColorMode;
  calendarConflictPolicy: TaskCalendarConflictPolicy;
  calendarLoadWarningMode: TaskCalendarLoadWarningMode;
  icsReminderPreset: IcsReminderPreset;
  quickFilter: QuickFilter;
  metricFilter: MetricFilter;
  search: string;
  dateFrom: string;
  dateTo: string;
  statusFilter: TaskStatusFilter;
  counterpartyFilter: string;
  caseFilter: string;
  assigneeFilter: string;
  calendarSelection: CalendarSelection;
  typeFilter: TaskJournalType | 'all';
  priorityFilter: TaskJournalPriority | 'all';
  periodMode: PeriodMode;
  sortBy: TaskJournalSortKey;
  sortDir: 'asc' | 'desc';
};
type TaskJournalListPosition = { filterKey: string; page: number };
type TaskJournalPreferences = TaskJournalFilterPreferences & { listPosition?: TaskJournalListPosition };
type TaskJournalSavedView = {
  id: string;
  name: string;
  filters: TaskJournalFilterPreferences;
  updatedAt: string;
};

const DEFAULT_TASK_JOURNAL_SETTINGS: TaskJournalSettingsDto = {
  restrictExecutorEditing: true,
  allowExecutorDeadlineChangeRequests: true,
  restrictExecutorDeadlineChanges: false,
  executorCompletionAllowedUserIds: [],
  requireCompletionResult: true,
  dailyOverdueReminderEnabled: true,
  birthdayTaskAutomationEnabled: false,
  employeeBirthdayTaskAutomationEnabled: false,
  birthdayTaskLeadDays: 7,
  birthdayClientUseSelectedAssignee: false,
  birthdayTaskAssigneeUserId: null,
  birthdayTaskAssigneeUserName: '',
  allowAdminCompleteAnyTask: true,
  financialDocumentsResponsibleUserId: null,
  financialDocumentsResponsibleUserName: '',
  approvalDueDays: 5,
  taskCardWindowMode: 'legacy',
  approvalQuickActionMode: 'completionButton',
  caseInactivityAutomationEnabled: true,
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

const TASK_JOURNAL_TABLE_SETTINGS_KEY = 'task_journal_table_settings_v1';

type AutomationCandidateStateFilter = 'all' | 'critical' | 'ready' | 'waiting' | 'paused';

const EMPTY_AUTOMATION_SUMMARY: TaskJournalCaseAutomationSummary = {
  totalCount: 0,
  readyCount: 0,
  criticalCount: 0,
  waitingCount: 0,
  pausedCount: 0,
};
const AUTOMATION_LOAD_ERROR_MESSAGE = 'Не удалось загрузить очередь автоконтроля. Проверьте соединение и повторите попытку.';
const AUTOMATION_REFRESH_ERROR_MESSAGE = 'Не удалось обновить очередь автоконтроля. Показаны ранее загруженные данные.';
const AUTOMATION_SUMMARY_LOAD_ERROR_MESSAGE = 'Карточки доступны, но точные общие счётчики временно не получены. Показаны значения загруженной части очереди.';
const AUTOMATION_STATE_REFRESH_GRACE_MS = 1_000;
const REALTIME_TASK_REFRESH_DEBOUNCE_MS = 200;
const MAX_BROWSER_TIMEOUT_MS = 2_000_000_000;
const AUTOMATION_VISIBILITY_REFRESH_MIN_AGE_MS = 60_000;

function buildAutomationCandidatesRequestKey(
  settings: TaskJournalSettingsDto,
  automationState: AutomationCandidateStateFilter,
  search: string,
) {
  return [
    settings.caseInactivityDays,
    100,
    settings.caseInactivityEscalationDays,
    automationState,
    search.trim().toLowerCase(),
  ].join('|');
}

function buildAutomationSummaryRequestKey(settings: TaskJournalSettingsDto, search: string) {
  return [
    settings.caseInactivityAutomationEnabled,
    settings.caseInactivityDays,
    settings.caseInactivityEscalationDays,
    search.trim().toLowerCase(),
  ].join('|');
}

const PRIORITY_OPTIONS: Array<{ value: TaskJournalPriority; label: string }> = [
  { value: 'low', label: 'Низкий' },
  { value: 'normal', label: 'Обычный' },
  { value: 'high', label: 'Высокий' },
  { value: 'urgent', label: 'Срочно' },
];

const TASK_CALENDAR_COLOR_MODE_OPTIONS: Array<{ value: TaskCalendarColorMode; label: string }> = [
  { value: 'smart', label: 'Риски' },
  { value: 'priority', label: 'Приоритет' },
  { value: 'status', label: 'Статус' },
];

const TASK_CALENDAR_CONFLICT_POLICY_OPTIONS: Array<{ value: TaskCalendarConflictPolicy; label: string }> = [
  { value: 'warn', label: 'Предупреждать' },
  { value: 'block', label: 'Запрещать' },
];

const TASK_CALENDAR_LOAD_WARNING_MODE_OPTIONS: Array<{ value: TaskCalendarLoadWarningMode; label: string }> = [
  { value: 'strict', label: 'Строго' },
  { value: 'standard', label: 'Обычно' },
  { value: 'relaxed', label: 'Мягко' },
];

const ICS_REMINDER_PRESET_OPTIONS: Array<{ value: IcsReminderPreset; label: string; minutes: number[] }> = [
  { value: 'default', label: '1 ч + 15 мин', minutes: [60, 15] },
  { value: 'hour', label: '1 час', minutes: [60] },
  { value: 'twoHours', label: '2 ч + 30 мин', minutes: [120, 30] },
  { value: 'day', label: '1 день', minutes: [1440] },
];

const BULK_STATUS_OPTIONS = STATUS_OPTIONS.filter((option) => option.value !== 'approved');

const REMINDER_OPTIONS: Array<{ value: TaskJournalReminder; label: string }> = TASK_REMINDER_DEFAULT_OPTIONS;

const CHANNEL_OPTIONS: Array<{ value: TaskJournalChannel; label: string; icon: typeof Bell }> = [
  { value: 'inApp', label: 'В системе', icon: Bell },
  { value: 'email', label: 'Email', icon: Mail },
  { value: 'telegram', label: 'Telegram', icon: Send },
];

const TASK_JOURNAL_FILTERS_STORAGE_PREFIX = 'pp.task_journal.filters.v1';
const TASK_JOURNAL_SAVED_VIEWS_STORAGE_PREFIX = 'pp.task_journal.views.v1';
const TASK_CARD_LAYOUT_STORAGE_PREFIX = 'pp.task_journal.card_layout.v1';
const TASK_AUTOMATION_PANEL_STORAGE_PREFIX = 'pp.task_journal.automation_panel.v1';
const TASK_FILTERS_PANEL_STORAGE_PREFIX = 'pp.task_journal.filters_panel.v1';
const TASK_TABLE_HEADER_STORAGE_PREFIX = 'pp.task_journal.table_header.v1';

const QUICK_FILTER_OPTIONS: Array<{ value: QuickFilter; label: string; description: string; icon: typeof ClipboardList }> = [
  { value: 'all', label: 'Все', description: 'Все доступные вам задачи.', icon: ListFilter },
  { value: 'assignedToMe', label: 'Поручено мне', description: 'Задачи, где вы основной или дополнительный исполнитель.', icon: CheckCircle2 },
  { value: 'authoredByMe', label: 'Я поручил', description: 'Задачи, которые вы создали или поручили другим сотрудникам.', icon: Send },
  { value: 'untriaged', label: 'Неразобранные', description: 'Быстрые задачи без клиента и исполнителя, которые нужно распределить.', icon: Inbox },
  { value: 'observer', label: 'Я наблюдатель', description: 'Задачи, где вы следите за ходом работы и получаете общие уведомления, но не принимаете решение по согласованию.', icon: Eye },
  { value: 'approver', label: 'Я согласую', description: 'Задачи, где вы включены в маршрут согласования. Когда наступит ваша очередь, CRM попросит принять решение.', icon: Scale },
  { value: 'underControl', label: 'На контроле', description: 'Все задачи, отмеченные для дополнительного контроля.', icon: ShieldAlert },
];

const METRIC_FILTER_LABELS: Record<MetricFilter, string> = {
  none: 'Без быстрого фильтра',
  active: 'Активные',
  overdue: 'Просрочены',
  today: 'Сегодня',
  highPriority: 'Высокий приоритет',
};

const PARTICIPANT_ROLE_LABELS: Record<TaskJournalParticipantRole, string> = {
  assignee: 'Дополнительные исполнители',
  approver: 'Согласующие',
  observer: 'Наблюдатели',
};

function getTaskJournalFilterStorageKey(userId: number | null, mode: TaskJournalPreferenceMode = 'journal') {
  const ownerKey = userId ? `user:${userId}` : 'guest';
  return mode === 'journal'
    ? `${TASK_JOURNAL_FILTERS_STORAGE_PREFIX}.${ownerKey}`
    : `${TASK_JOURNAL_FILTERS_STORAGE_PREFIX}.${mode}.${ownerKey}`;
}

function getTaskJournalSavedViewsStorageKey(userId: number | null, mode: TaskJournalPreferenceMode = 'journal') {
  const ownerKey = userId ? `user:${userId}` : 'guest';
  return mode === 'journal'
    ? `${TASK_JOURNAL_SAVED_VIEWS_STORAGE_PREFIX}.${ownerKey}`
    : `${TASK_JOURNAL_SAVED_VIEWS_STORAGE_PREFIX}.${mode}.${ownerKey}`;
}

function getTaskCardLayoutStorageKey(userId: number | null) {
  return `${TASK_CARD_LAYOUT_STORAGE_PREFIX}.${userId ? `user:${userId}` : 'guest'}`;
}

function getTaskFiltersPanelStorageKey(userId: number | null) {
  return `${TASK_FILTERS_PANEL_STORAGE_PREFIX}.${userId ? `user:${userId}` : 'guest'}`;
}

function readTaskFiltersPanelCollapsed(userId: number | null) {
  if (typeof window === 'undefined') return false;

  try {
    return window.localStorage.getItem(getTaskFiltersPanelStorageKey(userId)) === 'collapsed';
  } catch {
    return false;
  }
}

function writeTaskFiltersPanelCollapsed(userId: number | null, collapsed: boolean) {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(getTaskFiltersPanelStorageKey(userId), collapsed ? 'collapsed' : 'expanded');
  } catch {
    // Панель всё равно сворачивается в текущем сеансе, если браузер запретил localStorage.
  }
}

function getTaskTableHeaderStorageKey(userId: number | null) {
  return `${TASK_TABLE_HEADER_STORAGE_PREFIX}.${userId ? `user:${userId}` : 'guest'}`;
}

function readTaskTableHeaderPinned(userId: number | null) {
  try {
    return window.localStorage.getItem(getTaskTableHeaderStorageKey(userId)) === 'pinned';
  } catch {
    return false;
  }
}

function getTaskAutomationPanelStorageKey(userId: number | null) {
  return `${TASK_AUTOMATION_PANEL_STORAGE_PREFIX}.${userId ? `user:${userId}` : 'guest'}`;
}

function readTaskAutomationPanelCollapsed(userId: number | null) {
  if (typeof window === 'undefined') return false;

  try {
    return window.localStorage.getItem(getTaskAutomationPanelStorageKey(userId)) === 'collapsed';
  } catch {
    return false;
  }
}

function writeTaskAutomationPanelCollapsed(userId: number | null, collapsed: boolean) {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(getTaskAutomationPanelStorageKey(userId), collapsed ? 'collapsed' : 'expanded');
  } catch {
    // The panel still collapses for the current session when browser storage is unavailable.
  }
}

function readTaskCardLayoutMode(userId: number | null): TaskCardLayoutMode {
  if (typeof window === 'undefined') return 'compact';

  try {
    return window.localStorage.getItem(getTaskCardLayoutStorageKey(userId)) === 'expanded'
      ? 'expanded'
      : 'compact';
  } catch {
    return 'compact';
  }
}

function writeTaskCardLayoutMode(userId: number | null, mode: TaskCardLayoutMode) {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(getTaskCardLayoutStorageKey(userId), mode);
  } catch {
    // The layout still switches for the current card when browser storage is unavailable.
  }
}

function getDefaultQuickFilter(_userId: number | null, mode: TaskJournalPreferenceMode = 'journal'): QuickFilter {
  if (mode === 'untriaged') {
    return 'untriaged';
  }
  if (mode === 'approvals') {
    return 'all';
  }

  return 'all';
}

function createDefaultFilterPreferences(userId: number | null, mode: TaskJournalPreferenceMode = 'journal', viewMode: ViewMode = 'list'): TaskJournalFilterPreferences {
  return {
    viewMode,
    calendarColorMode: 'smart',
    calendarConflictPolicy: 'warn',
    calendarLoadWarningMode: 'standard',
    icsReminderPreset: 'default',
    quickFilter: getDefaultQuickFilter(userId, mode),
    metricFilter: 'none',
    search: '',
    dateFrom: '',
    dateTo: '',
    statusFilter: mode === 'counterparty' ? 'all' : 'active',
    counterpartyFilter: 'all',
    caseFilter: 'all',
    assigneeFilter: 'all',
    calendarSelection: normalizeCalendarSelection(),
    typeFilter: 'all',
    priorityFilter: 'all',
    periodMode: mode === 'untriaged' || mode === 'unbilled' || mode === 'counterparty' ? 'all' : 'day',
    sortBy: 'dueAt',
    sortDir: 'asc',
  };
}

function isQuickFilter(value: unknown): value is QuickFilter {
  return value === 'all'
    || value === 'assignedToMe'
    || value === 'authoredByMe'
    || value === 'untriaged'
    || value === 'observer'
    || value === 'approver'
    || value === 'underControl';
}

function isViewMode(value: unknown): value is ViewMode {
  return value === 'list' || value === 'board' || value === 'calendar' || value === 'timeline';
}

function isTaskCalendarColorMode(value: unknown): value is TaskCalendarColorMode {
  return value === 'smart' || value === 'priority' || value === 'status';
}

function isTaskCalendarConflictPolicy(value: unknown): value is TaskCalendarConflictPolicy {
  return value === 'warn' || value === 'block';
}

function isTaskCalendarLoadWarningMode(value: unknown): value is TaskCalendarLoadWarningMode {
  return value === 'strict' || value === 'standard' || value === 'relaxed';
}

function isIcsReminderPreset(value: unknown): value is IcsReminderPreset {
  return ICS_REMINDER_PRESET_OPTIONS.some((option) => option.value === value);
}

function isMetricFilter(value: unknown): value is MetricFilter {
  return value === 'none' || value === 'active' || value === 'overdue' || value === 'today' || value === 'highPriority';
}

function isStatusFilter(value: unknown): value is TaskStatusFilter {
  return value === 'active' || value === 'all' || value === 'overdue' || STATUS_OPTIONS.some((option) => option.value === value);
}

function isTypeFilter(value: unknown): value is TaskJournalType | 'all' {
  return value === 'all' || TYPE_OPTIONS.some((option) => option.value === value);
}

function isPriorityFilter(value: unknown): value is TaskJournalPriority | 'all' {
  return value === 'all' || PRIORITY_OPTIONS.some((option) => option.value === value);
}

function isPeriodMode(value: unknown): value is PeriodMode {
  return value === 'day' || value === 'week' || value === 'month' || value === 'all';
}

function isTaskJournalSortKey(value: unknown): value is TaskJournalSortKey {
  return value === 'counterparty'
    || value === 'title'
    || value === 'assignee'
    || value === 'author'
    || value === 'dueAt'
    || value === 'type'
    || value === 'result'
    || value === 'status';
}

function isDateFilterValue(value: unknown): value is string {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isJournalFilterId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2_147_483_647;
}

function getNextDateFilterKey(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function parseDateFilterValue(value: string, boundary: 'start' | 'end', timeZoneId = activeTaskJournalTimeZoneId) {
  if (!isDateFilterValue(value) || !value) {
    return null;
  }

  if (boundary === 'start') {
    return new Date(fromTimeZoneDateTimeInput(`${value}T00:00`, timeZoneId));
  }

  return new Date(new Date(fromTimeZoneDateTimeInput(`${getNextDateFilterKey(value)}T00:00`, timeZoneId)).getTime() - 1);
}

function getTaskDateRangeBounds(dateFrom: string, dateTo: string, timeZoneId = activeTaskJournalTimeZoneId) {
  const from = parseDateFilterValue(dateFrom, 'start', timeZoneId);
  const to = parseDateFilterValue(dateTo, 'end', timeZoneId);

  if (from && to && from.getTime() > to.getTime()) {
    return {
      from: parseDateFilterValue(dateTo, 'start', timeZoneId),
      to: parseDateFilterValue(dateFrom, 'end', timeZoneId),
    };
  }

  return { from, to };
}

function normalizeTaskJournalFilterPreferences(
  parsed: Partial<TaskJournalFilterPreferences> | null | undefined,
  defaults: TaskJournalFilterPreferences,
): TaskJournalFilterPreferences {
  return {
    viewMode: isViewMode(parsed?.viewMode) ? parsed.viewMode : defaults.viewMode,
    calendarColorMode: isTaskCalendarColorMode(parsed?.calendarColorMode) ? parsed.calendarColorMode : defaults.calendarColorMode,
    calendarConflictPolicy: isTaskCalendarConflictPolicy(parsed?.calendarConflictPolicy) ? parsed.calendarConflictPolicy : defaults.calendarConflictPolicy,
    calendarLoadWarningMode: isTaskCalendarLoadWarningMode(parsed?.calendarLoadWarningMode) ? parsed.calendarLoadWarningMode : defaults.calendarLoadWarningMode,
    icsReminderPreset: isIcsReminderPreset(parsed?.icsReminderPreset) ? parsed.icsReminderPreset : defaults.icsReminderPreset,
    quickFilter: isQuickFilter(parsed?.quickFilter) ? parsed.quickFilter : defaults.quickFilter,
    metricFilter: isMetricFilter(parsed?.metricFilter) ? parsed.metricFilter : defaults.metricFilter,
    search: typeof parsed?.search === 'string' ? parsed.search : defaults.search,
    dateFrom: isDateFilterValue(parsed?.dateFrom) ? parsed.dateFrom : defaults.dateFrom,
    dateTo: isDateFilterValue(parsed?.dateTo) ? parsed.dateTo : defaults.dateTo,
    statusFilter: isStatusFilter(parsed?.statusFilter) ? parsed.statusFilter : defaults.statusFilter,
    counterpartyFilter: typeof parsed?.counterpartyFilter === 'string'
      && (parsed.counterpartyFilter === 'all' || isJournalFilterId(/^(?:client|legal):(\d+)$/.exec(parsed.counterpartyFilter)?.[1]))
      ? parsed.counterpartyFilter
      : defaults.counterpartyFilter,
    caseFilter: parsed?.caseFilter === 'all' || isJournalFilterId(parsed?.caseFilter)
      ? parsed.caseFilter
      : defaults.caseFilter,
    assigneeFilter: parsed?.assigneeFilter === 'all' || isJournalFilterId(parsed?.assigneeFilter) ? parsed.assigneeFilter : defaults.assigneeFilter,
    calendarSelection: normalizeCalendarSelection(parsed?.calendarSelection),
    typeFilter: isTypeFilter(parsed?.typeFilter) ? parsed.typeFilter : defaults.typeFilter,
    priorityFilter: isPriorityFilter(parsed?.priorityFilter) ? parsed.priorityFilter : defaults.priorityFilter,
    periodMode: isPeriodMode(parsed?.periodMode) ? parsed.periodMode : defaults.periodMode,
    sortBy: isTaskJournalSortKey(parsed?.sortBy) ? parsed.sortBy : defaults.sortBy,
    sortDir: parsed?.sortDir === 'desc' ? 'desc' : defaults.sortDir,
  };
}

function readTaskJournalFilterPreferences(userId: number | null, mode: TaskJournalPreferenceMode = 'journal', viewMode: ViewMode = 'list'): TaskJournalPreferences {
  const defaults = createDefaultFilterPreferences(userId, mode, viewMode);
  if (!userId || typeof window === 'undefined') {
    return defaults;
  }

  try {
    const raw = window.localStorage.getItem(getTaskJournalFilterStorageKey(userId, mode));
    if (!raw) {
      return defaults;
    }

    const parsed = JSON.parse(raw) as Partial<TaskJournalPreferences>;
    const position = parsed?.listPosition;
    // The API uses an Int32 offset and accepts at most 200 rows per page.
    const listPosition = position && typeof position.filterKey === 'string'
      && Number.isSafeInteger(position.page) && position.page > 1 && (position.page - 1) * 200 <= 2_147_483_647
      ? position : undefined;
    // A previously selected column is only a temporary table sort. Every fresh
    // journal visit starts with the nearest execution date; saved views retain
    // their own explicit sorting when the user selects one.
    return {
      ...normalizeTaskJournalFilterPreferences(parsed, defaults),
      ...(mode === 'unbilled' ? { viewMode: 'list' as const, metricFilter: 'none' as const } : {}),
      listPosition,
      sortBy: defaults.sortBy,
      sortDir: defaults.sortDir,
    };
  } catch {
    return defaults;
  }
}

function writeTaskJournalFilterPreferences(userId: number | null, preferences: TaskJournalPreferences, mode: TaskJournalPreferenceMode = 'journal') {
  if (!userId || typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(getTaskJournalFilterStorageKey(userId, mode), JSON.stringify(preferences));
  } catch {
    // Если браузер запретил localStorage, журнал продолжит работать без сохранения фильтров.
  }
}

function readTaskJournalSavedViews(userId: number | null, mode: TaskJournalPreferenceMode = 'journal', viewMode: ViewMode = 'list'): TaskJournalSavedView[] {
  if (typeof window === 'undefined') {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(getTaskJournalSavedViewsStorageKey(userId, mode));
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    const defaults = createDefaultFilterPreferences(userId, mode, viewMode);
    return parsed
      .filter((item): item is TaskJournalSavedView => (
        Boolean(item)
        && typeof item === 'object'
        && typeof (item as TaskJournalSavedView).id === 'string'
        && typeof (item as TaskJournalSavedView).name === 'string'
        && Boolean((item as TaskJournalSavedView).filters)
      ))
      .map((item) => ({
        id: item.id,
        name: item.name,
        filters: normalizeTaskJournalFilterPreferences(item.filters, defaults),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      }))
      .slice(0, 20);
  } catch {
    return [];
  }
}

function writeTaskJournalSavedViews(userId: number | null, mode: TaskJournalPreferenceMode, views: TaskJournalSavedView[]) {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(getTaskJournalSavedViewsStorageKey(userId, mode), JSON.stringify(views.slice(0, 20)));
  } catch {
    // Если браузер запретил localStorage, журнал продолжит работать без сохраненных представлений.
  }
}

const INTERNAL_TASK_OBJECT_NAME = 'Внутренняя задача';
const TASK_COMPLETION_RESULT_HINT = 'Опишите подробно, что было сделано и какой результат был достигнут.';
const TASK_COMPLETION_RESULT_REQUIRED_MESSAGE = 'Добавьте результат по задаче перед завершением.';
const MAX_TASK_COMPLETION_FILE_BYTES = 25 * 1024 * 1024;
const TASK_APPROVAL_RESULT_REQUIRED_MESSAGE = 'Добавьте результат по задаче перед отправкой на согласование.';
let activeTaskJournalTimeZoneId = normalizeUserTimeZoneId();

function setActiveTaskJournalTimeZoneId(value?: string | null) {
  activeTaskJournalTimeZoneId = normalizeUserTimeZoneId(value);
}

const emptyForm = (
  assigneeName: string,
  assigneeUserId?: number | null,
  notificationDefaults: TaskNotificationDefaults = DEFAULT_TASK_NOTIFICATION_DEFAULTS,
): TaskForm => {
  const dueAt = new Date();
  dueAt.setHours(dueAt.getHours() + 2);
  const defaults = {
    reminders: [...notificationDefaults.reminders],
    channels: [...notificationDefaults.channels],
  };

  return {
    isInternal: false,
    clientId: null,
    legalEntityId: null,
    clientCaseId: null,
    objectName: '',
    title: '',
    description: '',
    assigneeUserId,
    assigneeName,
    authorUserId: assigneeUserId ?? null,
    dueAt: toLocalInputValue(dueAt.toISOString()),
    approvalDueAt: null,
    plannedDurationMinutes: 60,
    contractorPaymentEnabled: false,
    contractorPaymentAmount: null,
    contractorPaymentDueDate: null,
    contractorPaymentOnResult: false,
    contractorPaymentResultDelayDays: null,
    type: 'task',
    priority: 'normal',
    status: 'new',
    isUnderControl: false,
    result: '',
    reminders: defaults.reminders,
    channels: defaults.channels,
    tags: [],
    recurrenceEnabled: false,
    recurrenceFrequency: 'monthly',
    recurrenceInterval: 1,
    recurrenceDayOfWeek: dueAt.getDay(),
    recurrenceDayOfMonth: dueAt.getDate(),
    recurrenceMonth: dueAt.getMonth() + 1,
    recurrenceTimeMinutes: dueAt.getHours() * 60 + dueAt.getMinutes(),
    recurrenceSkipWeekends: true,
    recurrenceTimeZoneId: activeTaskJournalTimeZoneId,
    participants: assigneeName
      ? [{
          userId: assigneeUserId ?? null,
          role: 'assignee',
          displayName: assigneeName,
          sortOrder: 0,
          approvalStatus: 'pending',
        }]
      : [],
  };
};

function toLocalInputValue(value: string) {
  return toTimeZoneDateTimeInput(value, activeTaskJournalTimeZoneId);
}

function fromLocalInputValue(value: string) {
  return value ? fromTimeZoneDateTimeInput(value, activeTaskJournalTimeZoneId) : new Date().toISOString();
}

function getDefaultRevisionDueAtInput(task: TaskJournalItem) {
  const currentDueAt = new Date(task.dueAt);
  const now = new Date();
  if (!Number.isNaN(currentDueAt.getTime()) && currentDueAt.getTime() > now.getTime()) {
    return toLocalInputValue(currentDueAt.toISOString());
  }

  const nextDueAt = new Date(now);
  nextDueAt.setDate(nextDueAt.getDate() + 1);
  nextDueAt.setMinutes(0, 0, 0);
  return toLocalInputValue(nextDueAt.toISOString());
}

function normalizeApprovalDueDays(value: number | null | undefined) {
  const days = Number.isFinite(value ?? NaN) ? Number(value) : 5;
  return Math.min(365, Math.max(1, Math.round(days)));
}

function getDefaultApprovalDueAtInput(settings: TaskJournalSettingsDto) {
  const approvalDueAt = new Date();
  approvalDueAt.setDate(approvalDueAt.getDate() + normalizeApprovalDueDays(settings.approvalDueDays));
  return toLocalInputValue(approvalDueAt.toISOString());
}

function isFutureDateTime(value: string) {
  return new Date(value).getTime() > Date.now();
}

function fromLocalDateInputValue(value: string) {
  return fromTimeZoneDateTimeInput(`${value}T00:00`, activeTaskJournalTimeZoneId);
}

function formatDateTime(value: string) {
  return formatDateTimeInTimeZone(value, activeTaskJournalTimeZoneId);
}

function getDeadlineChangeRequestStatusLabel(status: string) {
  switch (status) {
    case 'pending':
      return 'Ожидает решения';
    case 'approved':
      return 'Согласовано';
    case 'rejected':
      return 'Отклонено';
    case 'cancelled':
      return 'Отменено';
    case 'superseded':
      return 'Заменено';
    default:
      return status || 'Неизвестно';
  }
}

function getDeadlineChangeRequestStatusClass(status: string) {
  switch (status) {
    case 'pending':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'approved':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'rejected':
      return 'border-rose-200 bg-rose-50 text-rose-700';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-600';
  }
}

function getDeadlineChangeRequestActionLabel(request: TaskJournalDeadlineChangeRequest) {
  if (request.status === 'superseded') {
    return 'Срок изменён напрямую, без решения по запросу';
  }

  if (request.status === 'pending') {
    return request.reviewerName
      ? `Ожидает решения: ${request.reviewerName}`
      : request.requiresIndependentReviewer ? 'Нужен руководитель с доступом к задаче' : 'Ожидает решения постановщика';
  }

  if (request.decidedByName) {
    return `Обработал: ${request.decidedByName}`;
  }

  return 'Решение зафиксировано';
}

function formatRelative(value: string) {
  const ms = new Date(value).getTime() - Date.now();
  const absHours = Math.ceil(Math.abs(ms) / 36e5);
  if (ms < 0) return `просрочено на ${absHours} ч.`;
  if (absHours < 24) return `через ${absHours} ч.`;
  return `через ${Math.ceil(absHours / 24)} дн.`;
}

function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

function completionErrorWithFiles(message: string, published: boolean) {
  return published
    ? `${message} Вложения уже могли прикрепиться к задаче. Перед повторной отправкой проверьте раздел «Файлы».`
    : message;
}

async function uploadTaskCompletionFiles(taskId: number, files: readonly File[], onPublished: () => void) {
  // A retry with several published attachments needs one fresh files read, not one per file.
  let publishedFiles: Promise<TaskJournalFile[]> | undefined;
  const readPublishedFiles = () => publishedFiles ??= apiService.getTaskJournalFiles(taskId);
  for (const file of files) {
    const result = await submitTaskFileUpload(taskId, file, undefined, readPublishedFiles);
    if (result.status === 'waiting') {
      throw new TaskFileUploadWaitingError(result.state);
    }
    onPublished();
  }
}

const MAX_TASK_DURATION_MINUTES = 8 * 60;

function normalizeTaskDuration(value: number | null | undefined) {
  const minutes = Number.isFinite(value ?? NaN) ? Number(value) : 60;
  const clamped = Math.min(MAX_TASK_DURATION_MINUTES, Math.max(15, minutes));
  return Math.round(clamped / 15) * 15;
}

// Existing external events can have off-grid durations and run past the editor limit.
function storedTaskDuration(value: number | null | undefined) {
  return Number.isFinite(value ?? NaN) ? Math.max(15, Number(value)) : 60;
}

function formatDuration(minutes: number | null | undefined) {
  return formatTotalDuration(storedTaskDuration(minutes));
}

function formatTotalDuration(minutes: number) {
  const normalized = Math.max(0, minutes);
  const hours = Math.floor(normalized / 60);
  const rest = normalized % 60;
  if (hours > 0 && rest > 0) return `${hours} ч ${rest} мин`;
  if (hours > 0) return `${hours} ч`;
  return `${rest} мин`;
}

const TASK_DURATION_PRESETS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480];

function editorDuration(value: number | null | undefined, original?: TaskJournalItem) {
  // A change of date or title must not resize an imported event to the editor grid.
  if (original && value === storedTaskDuration(original.plannedDurationMinutes)) return value;
  return normalizeTaskDuration(value);
}

function taskDurationOptions(minutes: number, original?: TaskJournalItem) {
  const saved = original ? [storedTaskDuration(original.plannedDurationMinutes)] : [];
  return [...new Set([...TASK_DURATION_PRESETS, ...saved, minutes])].sort((a, b) => a - b);
}

function formatRecurrenceTime(minutes: number | null | undefined) {
  const normalized = Math.min(24 * 60 - 1, Math.max(0, Number(minutes) || 0));
  return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
}

function parseRecurrenceTime(value: string) {
  const [hours, minutes] = value.split(':').map(Number);
  return Math.min(24 * 60 - 1, Math.max(0, (hours || 0) * 60 + (minutes || 0)));
}

function calculateRecurrencePreview(form: TaskForm) {
  if (!form.recurrenceEnabled) return null;
  const frequency = form.recurrenceFrequency ?? 'monthly';
  const interval = Math.min(365, Math.max(1, Number(form.recurrenceInterval) || 1));
  const timeMinutes = form.recurrenceTimeMinutes ?? 9 * 60;
  const recurrenceTimeZoneId = normalizeUserTimeZoneId(form.recurrenceTimeZoneId ?? activeTaskJournalTimeZoneId);
  const nowLocal = toTimeZoneDateTimeInput(new Date().toISOString(), recurrenceTimeZoneId);
  const afterLocal = form.dueAt > nowLocal ? form.dueAt : nowLocal;
  const [datePart] = afterLocal.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const base = new Date(Date.UTC(year, month - 1, day));

  for (let attempt = 0; attempt < 3700; attempt += 1) {
    let candidate: Date;
    if (frequency === 'daily') {
      candidate = new Date(base);
      candidate.setUTCDate(candidate.getUTCDate() + attempt * interval);
    } else if (frequency === 'weekly') {
      candidate = new Date(base);
      const targetDay = form.recurrenceDayOfWeek ?? candidate.getUTCDay();
      const delta = (targetDay - candidate.getUTCDay() + 7) % 7;
      candidate.setUTCDate(candidate.getUTCDate() + delta + attempt * 7 * interval);
    } else if (frequency === 'yearly') {
      const candidateYear = year + attempt * interval;
      const candidateMonth = form.recurrenceMonth ?? month;
      const lastDay = new Date(Date.UTC(candidateYear, candidateMonth, 0)).getUTCDate();
      candidate = new Date(Date.UTC(candidateYear, candidateMonth - 1, Math.min(form.recurrenceDayOfMonth ?? day, lastDay)));
    } else {
      const monthStart = new Date(Date.UTC(year, month - 1 + attempt * interval, 1));
      const lastDay = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)).getUTCDate();
      candidate = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), Math.min(form.recurrenceDayOfMonth ?? day, lastDay)));
    }

    if (form.recurrenceSkipWeekends && candidate.getUTCDay() === 6) candidate.setUTCDate(candidate.getUTCDate() + 2);
    if (form.recurrenceSkipWeekends && candidate.getUTCDay() === 0) candidate.setUTCDate(candidate.getUTCDate() + 1);
    const localInput = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, '0')}-${String(candidate.getUTCDate()).padStart(2, '0')}T${formatRecurrenceTime(timeMinutes)}`;
    if (localInput > afterLocal) {
      return fromTimeZoneDateTimeInput(localInput, recurrenceTimeZoneId);
    }
  }

  return null;
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number) {
  return aStart < bEnd && bStart < aEnd;
}

function buildDefaultDueAtForDate(date: Date) {
  return fromTimeZoneDateTimeInput(`${toLocalDateKey(date)}T09:00`, activeTaskJournalTimeZoneId);
}

function moveDueAtToDate(currentDueAt: string, targetDate: Date, timeZoneId: string) {
  const current = getZonedParts(currentDueAt, timeZoneId);
  const time = current
    ? `${String(current.hour).padStart(2, '0')}:${String(current.minute).padStart(2, '0')}`
    : '09:00';
  return fromTimeZoneDateTimeInput(`${toLocalDateKey(targetDate)}T${time}`, timeZoneId);
}

function originalSchedule(task: TaskJournalItem) {
  return {
    expectedDueAt: task.dueAt,
    expectedPlannedDurationMinutes: storedTaskDuration(task.plannedDurationMinutes),
    expectedScheduleVersion: task.updatedAt ?? task.createdAt,
  };
}

function scheduleConflictToken(error: unknown): string | null {
  const conflict = error as { status?: number; details?: { code?: string; scheduleConfirmationToken?: unknown } } | null;
  const token = conflict?.details?.scheduleConfirmationToken;
  return conflict?.status === 409 && conflict.details?.code === 'scheduleConflict'
    && typeof token === 'string' && token.trim() && token.length <= 1024 ? token : null;
}

function taskToPayload(task: TaskJournalItem, overrides: Partial<TaskJournalUpsertPayload> = {}): TaskJournalUpsertPayload {
  return {
    isInternal: task.isInternal ?? (!task.clientId && !task.legalEntityId),
    isUntriaged: !task.clientId && !task.legalEntityId && !task.assigneeUserId && !task.assigneeName,
    clientId: task.clientId ?? null,
    legalEntityId: task.legalEntityId ?? null,
    clientCaseId: task.clientCaseId ?? null,
    objectName: task.objectName,
    title: task.title,
    description: task.description,
    assigneeUserId: task.assigneeUserId ?? null,
    assigneeName: task.assigneeName,
    authorUserId: task.authorUserId ?? null,
    dueAt: task.dueAt,
    approvalDueAt: task.approvalDueAt ?? null,
    contractorPaymentEnabled: task.contractorPaymentEnabled,
    contractorPaymentAmount: task.contractorPaymentAmount,
    contractorPaymentDueDate: task.contractorPaymentDueDate,
    contractorPaymentOnResult: task.contractorPaymentOnResult,
    contractorPaymentResultDelayDays: task.contractorPaymentResultDelayDays,
    plannedDurationMinutes: normalizeTaskDuration(task.plannedDurationMinutes),
    type: task.type,
    priority: task.priority,
    status: task.status,
    isUnderControl: Boolean(task.isUnderControl),
    result: task.result,
    reminders: task.reminders,
    channels: task.channels,
    tags: task.tags,
    recurrenceEnabled: Boolean(task.recurrenceEnabled),
    recurrenceFrequency: task.recurrenceFrequency ?? 'monthly',
    recurrenceInterval: task.recurrenceInterval ?? 1,
    recurrenceDayOfWeek: task.recurrenceDayOfWeek ?? null,
    recurrenceDayOfMonth: task.recurrenceDayOfMonth ?? null,
    recurrenceMonth: task.recurrenceMonth ?? null,
    recurrenceTimeMinutes: task.recurrenceTimeMinutes ?? null,
    recurrenceSkipWeekends: Boolean(task.recurrenceSkipWeekends),
    recurrenceTimeZoneId: task.recurrenceTimeZoneId ?? activeTaskJournalTimeZoneId,
    participants: task.participants ?? [],
    ...overrides,
  };
}

function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function addMonths(date: Date, months: number) {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

function startOfWeek(date: Date) {
  const next = new Date(date);
  const day = next.getDay() || 7;
  next.setDate(next.getDate() - day + 1);
  next.setHours(0, 0, 0, 0);
  return next;
}

function startOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function isSameMonth(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

function toDateKey(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function dateKeyToCalendarDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function toLocalDateKey(date: Date) {
  return toDateKey(date);
}

function getTaskDateKey(value: string | Date, timeZoneId = activeTaskJournalTimeZoneId) {
  return toTimeZoneDateKey(value, timeZoneId);
}

function getCurrentCalendarDate(now = new Date(), timeZoneId = activeTaskJournalTimeZoneId) {
  const key = getTaskDateKey(now, timeZoneId);
  return key ? dateKeyToCalendarDate(key) : new Date(now);
}

function getCalendarDateForTaskValue(value: string | Date) {
  const key = getTaskDateKey(value);
  return key ? dateKeyToCalendarDate(key) : (value instanceof Date ? new Date(value) : new Date(value));
}

function isSameTaskDay(value: string | Date, day: Date) {
  return getTaskDateKey(value) === toLocalDateKey(day);
}

function getCurrentTaskDayKey(now = new Date()) {
  return getTaskDateKey(now);
}

function getTaskTimeLabel(value: string | Date, timeZoneId = activeTaskJournalTimeZoneId) {
  const parts = getZonedParts(value, timeZoneId);
  if (!parts) {
    return '';
  }

  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

function getTaskDateLabel(value: string | Date, timeZoneId = activeTaskJournalTimeZoneId) {
  const parts = getZonedParts(value, timeZoneId);
  if (!parts) {
    return '';
  }

  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'UTC',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day)));
}

function formatIsoDateKey(value: string | null | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value?.trim() || '');
  return match ? `${match[3]}.${match[2]}.${match[1]}` : '';
}

function formatDateOnly(value: Date) {
  return value.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

function formatInvoiceTaskDate(value: string | null) {
  const parts = value ? getZonedParts(value, activeTaskJournalTimeZoneId) : null;
  if (!parts) {
    return 'дата не указана';
  }

  return `${String(parts.day).padStart(2, '0')}.${String(parts.month).padStart(2, '0')}.${parts.year}`;
}

function buildInvoiceTaskUrl(taskId: number) {
  return new URL(`/tasks/${taskId}`, window.location.origin).toString();
}

function isAwaitingInvoice(task: TaskJournalItem) {
  return task.status !== 'cancelled' && task.billingStatus === 'unbilled';
}

function invoiceTaskDescription(task: TaskJournalItem) {
  const createdAt = formatInvoiceTaskDate(task.createdAt);
  const completedAt = formatInvoiceTaskDate(task.updatedAt);
  const completionText = task.status === 'done'
    ? `выполнена ${completedAt}`
    : task.status === 'approved'
      ? `выполнена и согласована ${completedAt}`
      : task.status === 'onApproval' || task.status === 'overdueApproval'
        ? `выполнена и направлена на согласование ${completedAt}`
        : `работа учтена ${completedAt}`;
  const normalizedResult = task.result.replace(/\s+/g, ' ').trim();
  const resultText = normalizedResult ? ` Результат: ${normalizedResult}` : '';

  return `Задача №${task.id} от ${createdAt} — ${completionText}. ${task.title}.${resultText}\n${buildInvoiceTaskUrl(task.id)}`;
}

function formatPeriodTitle(date: Date, mode: PeriodMode) {
  if (mode === 'all') {
    return 'Весь период';
  }

  if (mode === 'day') {
    return formatDateOnly(date);
  }

  if (mode === 'week') {
    const start = startOfWeek(date);
    const end = endOfDay(addDays(start, 6));
    return `${start.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })} — ${end.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' })}`;
  }

  return date.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
}

function endOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function getTaskPeriodBounds(date: Date, mode: PeriodMode) {
  if (mode === 'all') {
    return {
      periodStart: new Date(0),
      periodEnd: new Date(8640000000000000),
    };
  }

  const periodStart = mode === 'day'
    ? startOfDay(date)
    : mode === 'week'
      ? startOfWeek(date)
      : startOfMonth(date);
  const periodEndDay = mode === 'day'
    ? date
    : mode === 'week'
      ? addDays(periodStart, 6)
      : new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const periodStartValue = parseDateFilterValue(toLocalDateKey(periodStart), 'start') ?? startOfDay(periodStart);
  const periodEndValue = parseDateFilterValue(toLocalDateKey(periodEndDay), 'end') ?? endOfDay(periodEndDay);

  return { periodStart: periodStartValue, periodEnd: periodEndValue };
}

function getCaseCalendarRange(anchorDate: Date, mode: PeriodMode) {
  if (mode === 'all') {
    const from = startOfMonth(anchorDate);
    return { from, to: endOfDay(addDays(addMonths(from, 1), -1)) };
  }

  if (mode === 'day') {
    return { from: startOfDay(anchorDate), to: endOfDay(anchorDate) };
  }

  if (mode === 'week') {
    const from = startOfWeek(anchorDate);
    return { from, to: endOfDay(addDays(from, 6)) };
  }

  const from = startOfMonth(anchorDate);
  return { from, to: endOfDay(addDays(addMonths(from, 1), -1)) };
}

function getTypeMeta(type: TaskJournalType) {
  return TYPE_OPTIONS.find((item) => item.value === type) ?? TYPE_OPTIONS[0];
}

function getStatusLabel(status: TaskJournalStatus) {
  return STATUS_OPTIONS.find((item) => item.value === status)?.label ?? status;
}

function getPriorityLabel(priority: TaskJournalPriority) {
  return PRIORITY_OPTIONS.find((item) => item.value === priority)?.label ?? priority;
}

function getTaskClientName(task: TaskJournalItem) {
  return task.clientName?.trim() || task.legalEntityName?.trim() || task.objectName;
}

function getTaskCaseTitle(task: TaskJournalItem) {
  return task.clientCaseTitle?.trim() || '';
}

function getTaskAuthorName(task: Pick<TaskJournalItem, 'authorName'>) {
  return task.authorName?.trim() || 'Не указан';
}

function buildTaskTooltipLines(task: TaskJournalItem) {
  const due = new Date(task.dueAt);
  const duration = storedTaskDuration(task.plannedDurationMinutes);
  const end = new Date(due.getTime() + duration * 60 * 1000);
  const dueDateLabel = getTaskDateLabel(due);
  const dueTimeLabel = getTaskTimeLabel(due);
  const endTimeLabel = getTaskTimeLabel(end);
  const caseTitle = getTaskCaseTitle(task);
  const assignees = getTaskAssigneeNames(task).join(', ') || task.assigneeName || 'Не назначен';
  const lines = [
    task.title,
    `Контрагент: ${getTaskClientName(task) || 'не указан'}`,
  ];

  if (caseTitle) {
    lines.push(`Дело: ${caseTitle}`);
  }

  if (task.salesRequestId) {
    lines.push(`Заявка: №${task.salesRequestId}`);
  }

  lines.push(
    `Время: ${dueDateLabel || formatDateOnly(due)} ${dueTimeLabel || formatTimeOnly(due)}-${endTimeLabel || formatTimeOnly(end)}`,
    `Исполнитель: ${assignees}`,
    `Поручил: ${getTaskAuthorName(task)}`,
    `Статус: ${getStatusLabel(task.status)}`,
    `Приоритет: ${getPriorityLabel(task.priority)}`,
    `Длительность: ${formatDuration(duration)}`,
  );

  return lines;
}

function isClosedClientCase(clientCase: ClientCase) {
  const status = String(clientCase.status ?? '').trim().toLowerCase();
  const normalized = status.replace(/ё/g, 'е');
  return normalized === '2'
    || normalized.includes('closed')
    || normalized.includes('lost')
    || normalized.includes('complete')
    || normalized.includes('archiv')
    || normalized.includes('cancel')
    || normalized.includes('done')
    || normalized.includes('закры')
    || normalized.includes('заверш')
    || normalized.includes('проигр')
    || normalized.includes('оконч')
    || normalized.includes('архив')
    || normalized.includes('отмен');
}

function getLegalEntityDisplayName(entity: Pick<LegalEntitySummary, 'id' | 'shortName' | 'fullName'> | null | undefined) {
  if (!entity) return '';
  return entity.shortName?.trim() || entity.fullName?.trim() || `Юрлицо #${entity.id}`;
}

function getLegalEntityRoleLabels(entity: Pick<LegalEntitySummary, 'clientStatus' | 'isClientAndSupplier'> | null | undefined) {
  const statusName = entity?.clientStatus?.name?.trim();
  if (entity?.isClientAndSupplier) {
    return statusName && !/клиент|поставщик/i.test(statusName)
      ? ['Клиент', 'Поставщик', statusName]
      : ['Клиент', 'Поставщик'];
  }

  return statusName ? [statusName] : [];
}

function getAutomationCandidateOwnerName(candidate: TaskJournalCaseAutomationCandidate) {
  return candidate.clientName?.trim() || candidate.legalEntityName?.trim() || 'Контрагент';
}

function getAutomationCandidateState(candidate: TaskJournalCaseAutomationCandidate): 'ready' | 'waiting' | 'paused' {
  if (candidate.automationState) {
    return candidate.automationState;
  }

  return candidate.isReadyForControl === false ? 'waiting' : 'ready';
}

function formatAutomationDays(value: number) {
  const days = Math.max(0, Math.trunc(value));
  const modulo100 = days % 100;
  const modulo10 = days % 10;
  const unit = modulo100 >= 11 && modulo100 <= 14
    ? 'дней'
    : modulo10 === 1
      ? 'день'
      : modulo10 >= 2 && modulo10 <= 4
        ? 'дня'
        : 'дней';
  return `${days} ${unit}`;
}

function getAutomationCandidateStateLabel(
  candidate: TaskJournalCaseAutomationCandidate,
  state = getAutomationCandidateState(candidate),
) {
  if (state === 'ready') {
    if (candidate.isEscalated) {
      return `Критично · без движения ${formatAutomationDays(candidate.daysWithoutActiveTask)}`;
    }
    return `Пора создать · без движения ${formatAutomationDays(candidate.daysWithoutActiveTask)}`;
  }

  if (state === 'waiting') {
    if (candidate.daysUntilControl == null) {
      return 'Ожидает срока';
    }

    return candidate.daysUntilControl <= 0
      ? 'Ожидает · срок сегодня'
      : `Ожидает · через ${formatAutomationDays(candidate.daysUntilControl)}`;
  }

  return 'Приостановлено';
}

function getAutomationCandidateNextStep(
  candidate: TaskJournalCaseAutomationCandidate,
  state = getAutomationCandidateState(candidate),
) {
  if (state === 'ready') {
    return candidate.isEscalated
      ? 'Срок уже наступил и стал критическим. Создайте контрольную задачу в первую очередь; при массовом действии это дело входит в «Пора создать».'
      : 'Срок уже наступил. Можно создать контрольную задачу сейчас; массовое действие обработает её в пределах дневного лимита.';
  }

  if (state === 'waiting') {
    const controlAt = candidate.nextControlAt ? formatDateTime(candidate.nextControlAt) : '';
    return controlAt
      ? `До ${controlAt} контрольная задача автоматически не создаётся. Затем дело перейдёт в «Пора создать». Обычную задачу можно поставить вручную уже сейчас.`
      : 'Срок контроля ещё не наступил. После его наступления дело перейдёт в «Пора создать». Обычную задачу можно поставить вручную уже сейчас.';
  }

  const vacationUntil = formatIsoDateKey(candidate.responsibleVacationUntilDate);
  return vacationUntil
    ? `Автоконтроль приостановлен до ${vacationUntil} включительно. После возвращения ответственного система пересчитает следующий срок.`
    : 'Автоконтроль временно приостановлен. После возобновления система пересчитает следующий срок.';
}

const AUTOMATION_CANDIDATE_PRESENTATION = {
  critical: {
    card: 'pp-automation-critical-card border-l-4',
    badge: 'pp-automation-critical-badge border',
  },
  ready: {
    card: 'border-rose-300 border-l-4 border-l-rose-500 bg-rose-50',
    badge: 'border border-rose-200 bg-rose-100 text-rose-800',
  },
  waiting: {
    card: 'border-amber-200 border-l-4 border-l-amber-400 bg-white',
    badge: 'border border-amber-200 bg-amber-100 text-amber-800',
  },
  paused: {
    card: 'border-slate-300 border-l-4 border-l-slate-400 bg-slate-50',
    badge: 'border border-slate-200 bg-slate-100 text-slate-700',
  },
} as const;

const AUTOMATION_CANDIDATE_AVATAR_TONES = [
  'bg-amber-100 text-amber-600 ring-amber-200',
  'bg-blue-100 text-blue-600 ring-blue-200',
  'bg-emerald-100 text-emerald-600 ring-emerald-200',
] as const;

const AUTOMATION_CANDIDATE_OVERVIEW: Record<AutomationCandidateStateFilter, {
  title: string;
  description: string;
  countLabel: string;
}> = {
  all: {
    title: 'Все дела без активных задач',
    description: 'Система контролирует каждое дело и показывает, когда наступит срок создания задачи.',
    countLabel: 'Всего дел без активных задач',
  },
  critical: {
    title: 'Критические дела без активных задач',
    description: 'Движения нет дольше критического порога. Эти дела обрабатываются в первую очередь.',
    countLabel: 'Критических дел',
  },
  ready: {
    title: 'Дела с наступившим контролем',
    description: 'Срок создания контрольной задачи уже наступил.',
    countLabel: 'Дел с наступившим контролем',
  },
  waiting: {
    title: 'Дела, ожидающие срока',
    description: 'Контроль рассчитан, но дата создания задачи ещё не наступила.',
    countLabel: 'Дел, ожидающих срока',
  },
  paused: {
    title: 'Приостановленные дела',
    description: 'Автоконтроль временно не создаёт задачи по этим делам.',
    countLabel: 'Приостановленных дел',
  },
};

function getAutomationCandidateStateCount(
  summary: TaskJournalCaseAutomationSummary,
  state: AutomationCandidateStateFilter,
) {
  switch (state) {
    case 'critical':
      return summary.criticalCount ?? 0;
    case 'ready':
      return summary.readyCount;
    case 'waiting':
      return summary.waitingCount;
    case 'paused':
      return summary.pausedCount;
    default:
      return summary.totalCount;
  }
}

function summarizeAutomationCandidates(candidates: TaskJournalCaseAutomationCandidate[]): TaskJournalCaseAutomationSummary {
  return {
    totalCount: candidates.length,
    readyCount: candidates.filter((candidate) => getAutomationCandidateState(candidate) === 'ready').length,
    criticalCount: candidates.filter((candidate) => candidate.isEscalated).length,
    waitingCount: candidates.filter((candidate) => getAutomationCandidateState(candidate) === 'waiting').length,
    pausedCount: candidates.filter((candidate) => getAutomationCandidateState(candidate) === 'paused').length,
  };
}

function getAutomationNextStateChangeLabel(kind?: TaskJournalCaseAutomationSummary['nextStateChangeKind']) {
  switch (kind) {
    case 'ready':
      return 'переход в «Пора создать»';
    case 'critical':
      return 'переход в «Критические»';
    case 'vacationResume':
      return 'возобновление после отпуска';
    default:
      return 'пересчёт очереди';
  }
}

function removeCreatedAutomationCandidates(
  summary: TaskJournalCaseAutomationSummary,
  createdCount: number,
  criticalCreatedCount = 0,
): TaskJournalCaseAutomationSummary {
  const safeCreatedCount = Math.max(0, Math.trunc(createdCount));
  if (safeCreatedCount === 0) {
    return summary;
  }

  return {
    ...summary,
    totalCount: Math.max(0, summary.totalCount - safeCreatedCount),
    readyCount: Math.max(0, summary.readyCount - safeCreatedCount),
    criticalCount: Math.max(0, (summary.criticalCount ?? 0) - Math.max(0, Math.trunc(criticalCreatedCount))),
  };
}

function getAutomationActivitySourceLabel(source?: string | null) {
  switch (source) {
    case 'task':
      return 'задача';
    case 'taskComment':
      return 'комментарий к задаче';
    case 'document':
      return 'документ';
    case 'courtEvent':
      return 'судебное событие';
    case 'responsibleView':
      return 'просмотр ответственным';
    case 'activityConfirmation':
      return 'подтверждение активности';
    case 'caseCreated':
      return 'создание дела';
    default:
      return 'движение по делу';
  }
}

function getTaskParticipants(task: Pick<TaskJournalItem, 'participants'>, role: TaskJournalParticipantRole) {
  return (task.participants ?? []).filter((participant) => participant.role === role);
}

function getParticipantDisplayName(participant: TaskJournalParticipant) {
  return participant.displayName || participant.name || participant.email || '';
}

function hasAssigneeParticipant(task: TaskJournalItem, assigneeFilter: string) {
  return getTaskParticipants(task, 'assignee').some((participant) =>
    String(participant.userId ?? getParticipantDisplayName(participant)) === assigneeFilter);
}

function hasPendingApprovers(task: TaskJournalItem) {
  return getTaskParticipants(task, 'approver').some((participant) => participant.approvalStatus !== 'approved');
}

function getOrderedApprovers(task: TaskJournalItem) {
  return getTaskParticipants(task, 'approver')
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (a.id ?? 0) - (b.id ?? 0));
}

function getCurrentPendingApprover(task: TaskJournalItem) {
  return getOrderedApprovers(task).find((participant) => participant.approvalStatus !== 'approved') ?? null;
}

function getApprovalSummary(task: TaskJournalItem) {
  const approvers = getOrderedApprovers(task);
  if (approvers.length === 0) {
    return null;
  }

  const allNames = approvers.map(getParticipantDisplayName).filter(Boolean).join(', ');
  const currentApprover = getCurrentPendingApprover(task);
  if (!currentApprover) {
    return `Согласовано: ${allNames}`;
  }

  const currentName = getParticipantDisplayName(currentApprover);
  return `Согласует: ${currentName || allNames}`;
}

function isStaleDeadlineRequest(task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest, restricted?: boolean) {
  return request.status === 'pending' && ((request.deadlineRestrictionAppliesToRequester ?? restricted) || request.requiresIndependentReviewer)
    && Date.parse(request.actualDueAt ?? task.dueAt) !== Date.parse(request.currentDueAt);
}

function getPendingDeadlineChangeRequests(task: TaskJournalItem) {
  return (task.activeDeadlineChangeRequests ?? [])
    .filter((request) => request.status === 'pending');
}

function canReviewDeadlineRequest(task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest,
  userId: number | null, isAdminUser: boolean, restricted?: boolean) {
  if (request.status !== 'pending') return false;
  const independent = (request.deadlineRestrictionAppliesToRequester ?? restricted) || request.requiresIndependentReviewer;
  if (!independent && isAdminUser) return true;
  return userId !== null && request.reviewerUserId === userId
    && (!independent || (request.requestedByUserId !== userId && !isTaskExecutorForUser(task, userId)));
}

function getReviewableDeadlineChangeRequest(task: TaskJournalItem, userId: number | null, isAdminUser: boolean, restricted?: boolean) {
  return getPendingDeadlineChangeRequests(task)
    .find((request) => canReviewDeadlineRequest(task, request, userId, isAdminUser, restricted)) ?? null;
}

function getReviewableApprovalParticipant(task: TaskJournalItem, userId: number | null) {
  if (!isTaskAwaitingApproval(task) || isTaskExecutorForUser(task, userId)) {
    return null;
  }

  const participant = getCurrentPendingApprover(task);
  return userId !== null && participant?.userId === userId ? participant : null;
}

function requiresTaskCompletionApproval(
  task: TaskJournalItem | undefined, settings: TaskJournalSettingsDto, currentUserId: number | null,
) {
  const mode = settings.completionApprovalMode ?? (settings.requireCompletionApproval ? 'all' : 'off');
  if (mode !== 'selected') return mode === 'all';
  if (task?.completionApprovalRequired != null) return task.completionApprovalRequired;
  // Non-admin settings omit the selected users. Some task mutation responses omit the per-task flag too.
  if (task && settings.completionApprovalRequiredForCurrentUser && isTaskExecutorForUser(task, currentUserId)) return true;
  return Boolean(task && (settings.completionApprovalRequiredUserIds ?? []).some((id) => isTaskExecutorForUser(task, id)));
}

function shouldRouteTaskCompletion(
  task: TaskJournalItem | undefined, settings: TaskJournalSettingsDto, currentUserId: number | null,
) {
  return task?.status !== 'done' && task?.status !== 'approved' && requiresTaskCompletionApproval(task, settings, currentUserId);
}

type CompletionPreview = null | ({
  retry?: () => void;
  verifyBeforeUpload?: () => Promise<boolean>;
  requiredFirst?: boolean;
  onRevision?: TaskJournalSettingsDto['completionApprovalOnRevision'];
} & (
  | { state: 'loading' | 'failed' | 'denied' | 'draft' }
  | { state: 'ready' | 'blocked' | 'notRequired' | 'active'; route: TaskCompletionRoute }
));
const COMPLETION_PREVIEW_TIMEOUT_MS = 10_000;

type CompletionRouteRead = { route: TaskCompletionRoute | null; denied?: boolean };

async function readCompletionRoute(id: number, lifetime: AbortSignal): Promise<CompletionRouteRead> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  // The initial preview and each confirmed upload attempt run sequentially within this card.
  lifetime.onabort = abort;
  // Settle even if the transport ignores cancellation.
  const cancelled = new Promise<null>((resolve) => controller.signal.addEventListener('abort', () => resolve(null), { once: true }));
  const timer = window.setTimeout(abort, COMPLETION_PREVIEW_TIMEOUT_MS);
  try {
    const route = await Promise.race([apiService.getTaskCompletionRoute(id, controller.signal), cancelled]);
    return { route: typeof route?.required === 'boolean' ? route : null };
  } catch (error) {
    return { route: null, denied: isHttpErrorStatus(error, 403) || isHttpErrorStatus(error, 401) };
  } finally {
    window.clearTimeout(timer);
  }
}

const COMPLETION_REVIEWER_ROLE = {
  author: 'постановщик',
  manager: 'руководитель',
  backup: 'резервный согласующий',
  manual: 'назначен вручную',
};

function completionParticipantsChanged(task: TaskJournalItem, form: TaskForm) {
  if ((task.authorUserId ?? null) !== (form.authorUserId ?? null)
    || (task.assigneeUserId ?? null) !== (form.assigneeUserId ?? null)
    || (!task.assigneeUserId && (task.assigneeName ?? '') !== (form.assigneeName ?? ''))) return true;
  if (task.participants === form.participants) return false;
  const routeMembers = (participants: TaskJournalItem['participants']) => (participants ?? [])
    .filter((entry) => entry.role === 'assignee' || entry.role === 'approver')
    .map((entry) => [entry.role, entry.userId ?? getParticipantDisplayName(entry), entry.sortOrder]);
  return JSON.stringify(routeMembers(task.participants)) !== JSON.stringify(routeMembers(form.participants));
}

function shouldWaitForReviewer(preview: CompletionPreview) {
  return preview?.state === 'loading' || preview?.state === 'blocked' || preview?.state === 'active';
}

function useCompletionPreview(
  task: TaskJournalItem | null | undefined,
  userId: number | null,
  settings: TaskJournalSettingsDto,
  participantsChanged = false,
): CompletionPreview {
  const active = Boolean(task && isTaskAwaitingApproval(task));
  const id = task && userId && isTaskJournalActive(task.status)
    && (active || shouldRouteTaskCompletion(task, settings, userId)) && !participantsChanged ? task.id : null;
  const [revision, setRevision] = useState(0);
  const retry = () => setRevision((value) => value + 1);
  const scope = id && JSON.stringify([id, userId, task?.status, task?.updatedAt, revision, settings.completionApprovalOrder,
    settings.completionApprovalMode, settings.completionApprovalRequiredForCurrentUser, settings.completionApprovalStageOrder,
    settings.completionApprovalOnRevision, settings.completionApprovalReviewerUserId, settings.completionApprovalBackupUserId,
    settings.canCompleteWithoutApproval]);
  const [snapshot, setSnapshot] = useState<(CompletionRouteRead & { scope: string; lifetime: AbortSignal }) | null>(null);

  useEffect(() => {
    if (!id || !scope) {
      setSnapshot(null);
      return;
    }
    const owner = new AbortController();
    void readCompletionRoute(id, owner.signal).then((read) => {
      if (!owner.signal.aborted) setSnapshot({ scope, lifetime: owner.signal, ...read });
    });
    return () => owner.abort();
  }, [id, scope]);

  if (participantsChanged) return { state: 'draft' };
  if (!scope) return null;
  if (snapshot?.scope !== scope) return { state: 'loading' };
  const verifyBeforeUpload = async () => {
    const { lifetime, route: previous } = snapshot;
    if (!id || lifetime.aborted) return false;
    const read = await readCompletionRoute(id, lifetime);
    if (lifetime.aborted) return false;
    setSnapshot({ scope, lifetime, ...read });
    const { route } = read;
    if (!route) throw new Error('Не удалось проверить согласующего перед загрузкой. Файлы не отправлены. Повторите проверку.');
    if (route.active || (route.required && !route.reviewerName?.trim())) return false;
    if (!route.required) {
      throw new Error('Правило согласования изменилось. Файлы не отправлены. Обновите карточку задачи.');
    }
    if (previous?.reviewerName?.trim() !== route.reviewerName?.trim() || previous?.source !== route.source
      || (previous?.reviewerUserId ?? null) !== (route.reviewerUserId ?? null)) {
      throw new Error('Согласующий изменился. Проверьте получателя и подтвердите отправку ещё раз. Файлы пока не загружены.');
    }
    return true;
  };
  if (!snapshot.route) return { state: snapshot.denied ? 'denied' : 'failed', retry, verifyBeforeUpload };
  if (snapshot.route.active) return { state: 'active', route: snapshot.route, retry };
  if (active) return null;
  if (!snapshot.route.required) return { state: 'notRequired', route: snapshot.route, verifyBeforeUpload };
  const returning = task?.participants?.some((entry) => entry.role === 'approver' && entry.approvalStatus === 'revisionRequested');
  return {
    state: snapshot.route.reviewerName?.trim() ? 'ready' : 'blocked', route: snapshot.route, retry, verifyBeforeUpload,
    requiredFirst: settings.completionApprovalStageOrder === 'requiredFirst',
    onRevision: returning ? settings.completionApprovalOnRevision ?? 'resume' : undefined,
  };
}

function CompletionRouteNotice({ preview, exceptionAction, hasManualSteps, saving }: {
  preview: CompletionPreview;
  exceptionAction?: ReactNode;
  hasManualSteps: boolean;
  saving: boolean;
}) {
  if (!preview || preview.state === 'notRequired') return null;
  const source = preview.state === 'ready' ? preview.route.source : null;
  return (
    <div role="status" data-testid="task-completion-route" className={`rounded-xl border p-3 text-sm break-words ${
      preview.state === 'blocked' ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-violet-200 bg-violet-50 text-violet-950'
    }`}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold">{source === 'manual' ? 'Согласующий по очереди' : 'Обязательный согласующий'}</div>
        {preview.retry ? (
          <button type="button" onClick={preview.retry} disabled={saving} aria-label="Проверить маршрут согласования ещё раз"
            title="Проверить маршрут согласования ещё раз" className="shrink-0 rounded-lg p-1 hover:bg-white disabled:opacity-50">
            <RefreshCw className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {preview.state === 'loading' ? <p>Проверяем, кто согласует результат…</p> : null}
      {preview.state === 'failed' ? <p>Не удалось узнать согласующего заранее. Система проверит маршрут при отправке.</p> : null}
      {preview.state === 'denied' ? <p>Нет доступа к предпросмотру. Система проверит маршрут при отправке.</p> : null}
      {preview.state === 'draft' ? <p>Вы изменили участников. Сохраните изменения и откройте задачу снова, чтобы узнать согласующего.</p> : null}
      {preview.state === 'active' ? <p>Результат уже на согласовании. Откройте задачу заново, чтобы увидеть текущий этап.</p> : null}
      {preview.state === 'ready' ? (
        <>
          <p>{preview.route.reviewerName}{source ? ` (${COMPLETION_REVIEWER_ROLE[source]})` : ''}</p>
          <p className="mt-1 text-xs">Завершить задачу напрямую нельзя. Исполнители и отправитель не могут согласовать результат.</p>
          {hasManualSteps ? (
            <p className="mt-1 text-xs">
              {preview.requiredFirst
                ? 'Обязательный этап стоит первым. Порядок остальных этапов сохраняется.'
                : 'Этапы, добавленные вручную, сохранятся. Если обязательный согласующий уже в очереди, его место сохранится.'}
            </p>
          ) : null}
          {preview.onRevision ? (
            <p className="mt-1 text-xs">{preview.onRevision === 'restart'
              ? 'После доработки все этапы согласования начнутся заново.'
              : 'После доработки согласование продолжится с первого непройденного этапа.'}</p>
          ) : null}
        </>
      ) : null}
      {preview.state === 'blocked' ? (
        <>
          <p>{preview.route.message || 'Нет доступного согласующего. Попросите администратора назначить резервного согласующего.'}</p>
          {exceptionAction ? <div className="mt-2">{exceptionAction}</div> : null}
        </>
      ) : null}
    </div>
  );
}

function mayCompleteWithoutApproval(
  task: TaskJournalItem, userId: number | null, settings: TaskJournalSettingsDto, preview: CompletionPreview,
) {
  const allowed = preview && 'route' in preview ? preview.route.canCompleteWithoutApproval : settings.canCompleteWithoutApproval;
  return Boolean(allowed && userId && preview?.state !== 'draft' && preview?.state !== 'loading' && preview?.state !== 'denied'
    && isTaskJournalActive(task.status) && task.status !== 'approved' && !isTaskExecutorForUser(task, userId)
    && (task.assigneeUserId || getTaskParticipants(task, 'assignee').some((entry) => entry.userId != null))
    && (requiresTaskCompletionApproval(task, settings, userId) || hasPendingApprovers(task)));
}

function taskCompletionLabel(
  task: TaskJournalItem, settings: TaskJournalSettingsDto, currentUserId: number | null, completionLabel = 'Завершить',
) {
  return shouldRouteTaskCompletion(task, settings, currentUserId) || hasPendingApprovers(task) ? 'Отправить на согласование' : completionLabel;
}

function taskWorkflowStatusOptions(current: TaskJournalStatus | undefined, requiresApproval: boolean, bulk = false, canComplete = true) {
  const options = bulk ? BULK_STATUS_OPTIONS : STATUS_OPTIONS;
  if (current && isTaskJournalActive(current) && !canComplete) {
    return options.filter(({ value }) => value === current || !['done', 'approved', 'onApproval', 'overdueApproval'].includes(value));
  }
  if (!requiresApproval) return options;
  return options.filter(({ value }) => value === current
    || (value !== 'approved' && value !== 'overdueApproval' && (value !== 'done' || current === 'approved')));
}

function isTaskAwaitingApproval(task: Pick<TaskJournalItem, 'status'>) {
  return task.status === 'onApproval' || task.status === 'overdueApproval';
}

function isTaskInApprovalsScope(task: TaskJournalItem, userId: number | null, isAdminUser: boolean, restrictDeadline: boolean) {
  if (getReviewableDeadlineChangeRequest(task, userId, isAdminUser, restrictDeadline)) {
    return true;
  }

  if (task.status !== 'onApproval' && task.status !== 'overdueApproval') {
    return false;
  }

  if (isAdminUser) {
    return true;
  }

  const currentApprover = getCurrentPendingApprover(task);
  return Boolean(userId && currentApprover?.userId === userId);
}

function isTaskExecutorForUser(task: TaskJournalItem, userId: number | null) {
  if (!userId) return false;
  return task.assigneeUserId === userId ||
    getTaskParticipants(task, 'assignee').some((participant) => participant.userId === userId);
}

function isTaskOwnedByUser(task: TaskJournalItem, userId: number | null) {
  return Boolean(userId && (task.authorUserId === userId || isTaskExecutorForUser(task, userId)));
}

function isTaskAuthoredByUser(task: TaskJournalItem, userId: number | null, userName: string) {
  if (!userId) return false;
  return task.authorUserId === userId || (!task.authorUserId && Boolean(userName) && task.authorName === userName);
}

function normalizeTaskCalendarViewScope(viewScope?: MenuSectionPermissions['viewScope']) {
  return viewScope === 'department' || viewScope === 'all' || viewScope === 'specific' ? viewScope : 'own';
}

function normalizeDepartmentName(value?: string | null) {
  return value?.trim().toLowerCase() || '';
}

function isAssigneeInDepartment(assignee: TaskJournalAssignee, departmentId?: number | null, department?: string | null) {
  if (departmentId && assignee.departmentId === departmentId) {
    return true;
  }

  const currentDepartment = normalizeDepartmentName(department);
  return Boolean(currentDepartment && normalizeDepartmentName(assignee.department) === currentDepartment);
}

function taskTouchesCalendarUsers(task: TaskJournalItem, visibleUserIds: Set<number>, currentUserId: number | null, currentUserName: string) {
  if (task.assigneeUserId && visibleUserIds.has(task.assigneeUserId)) return true;
  if (task.authorUserId && visibleUserIds.has(task.authorUserId)) return true;
  if ((task.participants ?? []).some((participant) => participant.userId && visibleUserIds.has(participant.userId))) return true;

  return Boolean(currentUserId && visibleUserIds.has(currentUserId) && isTaskAuthoredByUser(task, currentUserId, currentUserName));
}

function matchesQuickFilter(task: TaskJournalItem, quickFilter: QuickFilter, userId: number | null, userName: string) {
  if (quickFilter === 'untriaged') {
    return !task.clientId && !task.legalEntityId && !task.assigneeUserId && !task.assigneeName;
  }
  if (quickFilter === 'assignedToMe') {
    return isTaskExecutorForUser(task, userId);
  }

  if (quickFilter === 'authoredByMe') {
    return isTaskAuthoredByUser(task, userId, userName);
  }

  if (quickFilter === 'observer' || quickFilter === 'approver') {
    return getTaskParticipants(task, quickFilter).some((participant) => participant.userId === userId);
  }

  if (quickFilter === 'underControl') {
    return task.isUnderControl;
  }

  return true;
}

function matchesMetricFilter(task: TaskJournalItem, metricFilter: MetricFilter, nowDate: Date) {
  const active = isTaskJournalActive(task.status);

  switch (metricFilter) {
    case 'active':
      return active;
    case 'overdue':
      return isTaskOverdue(task);
    case 'today':
      return active && isSameTaskDay(task.dueAt, nowDate);
    case 'highPriority':
      return active && (task.priority === 'high' || task.priority === 'urgent');
    default:
      return true;
  }
}

function matchesStatusFilter(task: TaskJournalItem, statusFilter: TaskStatusFilter) {
  if (statusFilter === 'all') {
    return true;
  }

  if (statusFilter === 'active') {
    return isTaskJournalActive(task.status);
  }

  if (statusFilter === 'overdue') {
    return isTaskOverdue(task);
  }

  return task.status === statusFilter;
}

function isTaskReadOnlyForCurrentUser(
  task: TaskJournalItem,
  currentUserId: number | null,
  isAdminUser: boolean,
  settings: TaskJournalSettingsDto,
  taskPermissions: TaskSectionPermissions,
) {
  if (isAdminUser) {
    return false;
  }

  if (!currentUserId) {
    return true;
  }

  if (!isTaskOwnedByUser(task, currentUserId)) {
    return !taskPermissions.canEditOthers;
  }

  if (!taskPermissions.canEdit) {
    return true;
  }

  return settings.restrictExecutorEditing
    && isTaskExecutorForUser(task, currentUserId)
    && task.authorUserId !== currentUserId;
}

function executorDeadlineRestricted(settings: TaskJournalSettingsDto) {
  return Boolean(settings.executorDeadlineRestrictionApplies ?? settings.restrictExecutorDeadlineChanges);
}

function isDirectDeadlineMoveBlocked(
  task: TaskJournalItem,
  userId: number | null,
  isAdmin: boolean,
  settings: TaskJournalSettingsDto,
  nextAuthorId = task.authorUserId,
  nextIsExecutor?: boolean,
  nextStatus = task.status,
) {
  if (!userId || !executorDeadlineRestricted(settings)) return false;
  const wasExecutor = isTaskExecutorForUser(task, userId);
  const willExecute = nextIsExecutor ?? wasExecutor;
  if (!wasExecutor && !willExecute) return false;
  if (!isAdmin || !wasExecutor || !willExecute || !task.authorUserId || task.authorUserId < 1 || nextAuthorId !== task.authorUserId) return true;
  return task.authorUserId === userId
    ? !settings.canDirectlyMoveSelfAssignedDeadline
    : !settings.canDirectlyMoveOtherAuthorDeadline || !isTaskJournalActive(task.status) || !isTaskJournalActive(nextStatus);
}

function taskDeadlineMoveRestriction(
  task: TaskJournalItem,
  userId: number | null,
  isAdmin: boolean,
  settings: TaskJournalSettingsDto,
  permissions: TaskSectionPermissions,
) {
  if (!isTaskJournalActive(task.status)) return 'Перенос из календаря доступен для активных задач.';
  const executor = isTaskExecutorForUser(task, userId);
  const readOnly = isTaskReadOnlyForCurrentUser(task, userId, isAdmin, settings, permissions);
  if (!readOnly && !isDirectDeadlineMoveBlocked(task, userId, isAdmin, settings)) return null;
  if (!executor || (!executorDeadlineRestricted(settings) && task.authorUserId === userId)) {
    return 'У вас нет права менять срок этой задачи.';
  }
  return settings.allowExecutorDeadlineChangeRequests
    ? 'Откройте карточку задачи и нажмите «Запросить перенос срока».'
    : 'Прямой перенос запрещён. Запросы переноса отключены.';
}

function useTaskCancellationPrompt(scope: string) {
  const { prompt } = useDialog();
  const toast = useToast();
  const { capture } = useDocumentDeliveryOwner(scope);
  return async (description: string) => {
    const owner = capture();
    if (!owner) return null;
    const value = await prompt({
      title: 'Причина отмены',
      description,
      label: 'Причина отмены',
      placeholder: 'Например, задачу поставили по ошибке',
      multiline: true,
      confirmLabel: 'Отменить задачу',
      cancelLabel: 'Вернуться',
    });
    if (!owner.isCurrent() || value === null) return null;
    const reason = value.trim();
    if (reason && reason.length <= 2000) return reason;
    toast.error('Укажите причину отмены задачи (до 2000 символов).', 'Журнал задач');
    return null;
  };
}

function canCompleteTaskForCurrentUser(
  task: TaskJournalItem,
  currentUserId: number | null,
  isAdminUser: boolean,
  settings: TaskJournalSettingsDto,
  taskPermissions: TaskSectionPermissions,
) {
  if (!isTaskJournalActive(task.status)) {
    return false;
  }

  if (!currentUserId) {
    return false;
  }

  if (!isAdminUser && !isTaskOwnedByUser(task, currentUserId)) {
    return taskPermissions.canCompleteOthers;
  }

  if (canExecutorResubmitReturnedTask(task, currentUserId)
    || (shouldRouteTaskCompletion(task, settings, currentUserId) && canExecutorSubmitTaskForApproval(task, currentUserId))) {
    return true;
  }

  if (!isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, settings, taskPermissions)) {
    return true;
  }

  return isTaskExecutorForUser(task, currentUserId)
    && task.authorUserId !== currentUserId
    && settings.executorCompletionAllowedUserIds.includes(currentUserId);
}

function canExecutorSubmitTaskForApproval(
  task: TaskJournalItem,
  currentUserId: number | null,
) {
  return isTaskJournalActive(task.status)
    && task.status !== 'approved'
    && !isTaskAwaitingApproval(task)
    && isTaskExecutorForUser(task, currentUserId);
}

function canSubmitResultForReview(task: TaskJournalItem, userId: number | null, required: boolean) {
  return canExecutorSubmitTaskForApproval(task, userId)
    && (required || hasPendingApprovers(task) || Boolean(task.authorUserId && task.authorUserId !== userId));
}

function isReturnedForResultReview(task: TaskJournalItem) {
  return task.status === 'revision'
    || ((task.status === 'inProgress' || task.status === 'waiting')
      && getTaskParticipants(task, 'approver').some((participant) => participant.approvalStatus === 'revisionRequested'));
}

function canExecutorResubmitReturnedTask(task: TaskJournalItem, currentUserId: number) {
  return isTaskExecutorForUser(task, currentUserId)
    && (task.status === 'revision' || task.status === 'inProgress' || task.status === 'waiting')
    && getTaskParticipants(task, 'approver').some(
      (participant) => participant.approvalStatus === 'revisionRequested',
    );
}

function canDeleteTaskForCurrentUser(
  task: TaskJournalItem,
  currentUserId: number | null,
  isAdminUser: boolean,
  settings: TaskJournalSettingsDto,
  taskPermissions: TaskSectionPermissions,
) {
  if (isAdminUser) {
    return true;
  }

  if (!currentUserId) {
    return false;
  }

  if (!isTaskOwnedByUser(task, currentUserId)) {
    return taskPermissions.canDeleteOthers;
  }

  if (!taskPermissions.canDelete) {
    return false;
  }

  return !(settings.restrictExecutorEditing
    && isTaskExecutorForUser(task, currentUserId)
    && task.authorUserId !== currentUserId);
}

function canPostTaskCommentForCurrentUser(
  task: TaskJournalItem | null | undefined,
  currentUserId: number | null,
  canSwitchToEdit: boolean,
) {
  if (!task) {
    return false;
  }

  if (canSwitchToEdit) {
    return true;
  }

  if (!currentUserId) {
    return false;
  }

  if (task.authorUserId === currentUserId || task.assigneeUserId === currentUserId) {
    return true;
  }

  return (task.participants ?? []).some((participant) =>
    participant.userId === currentUserId &&
    participant.role.toLowerCase() !== 'observer',
  );
}

function TaskPriorityBadge({
  priority,
  compact = false,
}: {
  priority: TaskJournalPriority;
  compact?: boolean;
}) {
  return (
    <TaskStickerBadge
      stickerKey={taskPriorityStickerKey(priority)}
      compact={compact}
    />
  );
}

function taskCalendarPriorityTone(priority: TaskJournalPriority) {
  switch (priority) {
    case 'urgent':
      return 'border-rose-200 bg-rose-50 text-rose-900';
    case 'high':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'low':
      return 'border-slate-200 bg-slate-50 text-slate-700';
    default:
      return 'border-sky-200 bg-sky-50 text-sky-900';
  }
}

function taskCalendarStatusTone(status: TaskJournalStatus) {
  switch (status) {
    case 'done':
    case 'approved':
      return 'border-emerald-200 bg-emerald-50 text-emerald-900';
    case 'cancelled':
      return 'border-slate-200 bg-slate-100 text-slate-600';
    case 'waiting':
      return 'border-amber-200 bg-amber-50 text-amber-900';
    case 'onApproval':
      return 'border-violet-200 bg-violet-50 text-violet-900';
    case 'revision':
      return 'border-orange-200 bg-orange-50 text-orange-900';
    case 'overdueApproval':
      return 'border-rose-200 bg-rose-50 text-rose-900';
    case 'inProgress':
      return 'border-blue-200 bg-blue-50 text-blue-900';
    default:
      return 'border-slate-200 bg-slate-50 text-slate-900';
  }
}

function getTaskCalendarCardTone(
  task: TaskJournalItem,
  colorMode: TaskCalendarColorMode,
  completedTaskCalendarAction: 'color' | 'hide' = 'color',
) {
  if (completedTaskCalendarAction === 'color' && !isTaskJournalActive(task.status)) {
    return 'border-slate-300 bg-slate-200 text-slate-900 ring-1 ring-slate-300';
  }

  if (colorMode === 'priority') {
    return taskCalendarPriorityTone(task.priority);
  }

  if (colorMode === 'status') {
    return taskCalendarStatusTone(task.status);
  }

  return 'border-slate-100 bg-slate-50 text-slate-900';
}

function getTaskCalendarLoadWarningThresholds(mode: TaskCalendarLoadWarningMode) {
  switch (mode) {
    case 'strict':
      return {
        warningTaskCount: 3,
        warningDurationMinutes: 3 * 60,
        criticalTaskCount: 5,
        criticalDurationMinutes: 5 * 60,
        assigneeWarningTaskCount: 3,
        assigneeWarningDurationMinutes: 4 * 60,
      };
    case 'relaxed':
      return {
        warningTaskCount: 8,
        warningDurationMinutes: 7 * 60,
        criticalTaskCount: 10,
        criticalDurationMinutes: 9 * 60,
        assigneeWarningTaskCount: 8,
        assigneeWarningDurationMinutes: 8 * 60,
      };
    default:
      return {
        warningTaskCount: 5,
        warningDurationMinutes: 5 * 60,
        criticalTaskCount: 8,
        criticalDurationMinutes: 8 * 60,
        assigneeWarningTaskCount: 5,
        assigneeWarningDurationMinutes: 6 * 60,
      };
  }
}

function formatTimeOnly(value: Date | string, timeZoneId = activeTaskJournalTimeZoneId) {
  const label = getTaskTimeLabel(value, timeZoneId);
  if (label) {
    return label;
  }

  const date = typeof value === 'string' ? new Date(value) : value;
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function getTimelineHourLabels() {
  return Array.from(
    { length: TIMELINE_END_HOUR - TIMELINE_START_HOUR + 1 },
    (_, index) => TIMELINE_START_HOUR + index,
  );
}

function getTaskStartMinute(task: TaskJournalItem) {
  const parts = getZonedParts(task.dueAt, activeTaskJournalTimeZoneId);
  if (!parts) {
    return TIMELINE_START_MINUTE;
  }

  return parts.hour * 60 + parts.minute;
}

function getTaskEndMinute(task: TaskJournalItem) {
  return getTaskStartMinute(task) + storedTaskDuration(task.plannedDurationMinutes);
}

function getTaskAssigneeNames(task: TaskJournalItem) {
  const participantNames = getTaskParticipants(task, 'assignee').map(getParticipantDisplayName).filter(Boolean);
  return unique(participantNames.length > 0 ? participantNames : [task.assigneeName || 'Без исполнителя']);
}

function getTaskAssigneeConflictKeys(task: Pick<TaskJournalItem, 'assigneeUserId' | 'assigneeName' | 'participants'>) {
  const keys = new Set<string>();
  if (task.assigneeUserId) {
    keys.add(`user:${task.assigneeUserId}`);
  }

  getTaskParticipants(task, 'assignee').forEach((participant) => {
    if (participant.userId) {
      keys.add(`user:${participant.userId}`);
      return;
    }

    const name = getParticipantDisplayName(participant).trim().toLowerCase();
    if (name) {
      keys.add(`name:${name}`);
    }
  });

  if (!task.assigneeUserId && task.assigneeName?.trim()) {
    keys.add(`name:${task.assigneeName.trim().toLowerCase()}`);
  }

  return Array.from(keys);
}

function getTaskWorkloadAssignees(task: TaskJournalItem, workloadUserIds: ReadonlySet<number> | null) {
  const assignees = new Map<string, { key: string; userId: number | null; name: string }>();
  const add = (userId: number | null | undefined, name: string) => {
    if (workloadUserIds && (!userId || !workloadUserIds.has(userId))) return;
    if (!name && !userId) return;
    const key = userId ? `user:${userId}` : `name:${name.toLocaleLowerCase('ru')}`;
    if (assignees.has(key) && !name) return;
    assignees.set(key, { key, userId: userId || null, name: name || `№${userId}` });
  };
  if (task.assigneeUserId) add(task.assigneeUserId, task.assigneeName?.trim() || '');
  getTaskParticipants(task, 'assignee').forEach(person => add(person.userId, getParticipantDisplayName(person).trim()));
  if (!assignees.size) add(null, task.assigneeName?.trim() || 'Без исполнителя');
  return [...assignees.values()];
}

function taskScheduleInterval(task: TaskJournalItem, start = parseInstant(task.dueAt).getTime()) {
  return { id: task.id, start, end: start + storedTaskDuration(task.plannedDurationMinutes) * 60_000 };
}

function buildTaskCalendarPeriod(tasks: TaskJournalItem[], days: Date[], timeZoneId: string) {
  // A local day can be 23 or 25 hours. Resolve each midnight in the displayed
  // calendar, then clip elapsed time rather than subtracting clock readings.
  const keys = days.map(toLocalDateKey);
  const nextDay = toLocalDateKey(addDays(days[days.length - 1], 1));
  const boundaries = [...keys, nextDay].map(key => Date.parse(fromTimeZoneDateTimeInput(`${key}T00:00`, timeZoneId)));
  const from = boundaries[0];
  const to = boundaries[boundaries.length - 1];
  const intervals = tasks.map(task => ({ task, ...taskScheduleInterval(task), active: isTaskJournalActive(task.status) }))
    .filter(({ start, end, active }) => start < to && (active ? end > from : start >= from))
    .sort((a, b) => a.start - b.start || a.id - b.id);

  const clip = (interval: typeof intervals[number], lower: number, upper: number) => {
    const start = Math.max(interval.start, lower);
    const end = Math.min(interval.end, upper);
    const minutes = interval.active ? Math.floor(end / 60_000) - Math.floor(start / 60_000) : 0;
    return { task: interval.task, start, end, minutes, active: interval.active };
  };
  const byDay = new Map(keys.map((key, index) => {
    const lower = boundaries[index];
    const upper = boundaries[index + 1];
    const entries = intervals.filter(({ start, end, active }) => start < upper && (active ? end > lower : start >= lower));
    // Keep a single draggable card at the original start, including overnight tasks in both daily summaries.
    const starts = entries.filter(entry => entry.start >= lower).map(entry => entry.task);
    const slots = entries.map(entry => clip(entry, lower, upper));
    const active = slots.filter(slot => slot.active);
    const minutes = active.reduce((sum, slot) => sum + slot.minutes, 0);
    return [key, { starts, slots, minutes, activeCount: active.length }] as const;
  }));
  return { byDay, period: intervals.map(entry => clip(entry, from, to)) };
}

function buildTaskConflictTaskIds(tasks: TaskJournalItem[]) {
  const conflictIds = new Set<number>();
  const byAssignee = new Map<string, ReturnType<typeof taskScheduleInterval>[]>();

  tasks
    .filter((task) => isTaskJournalActive(task.status))
    .forEach((task) => {
      const interval = taskScheduleInterval(task);
      if (!Number.isFinite(interval.start)) return;
      getTaskAssigneeConflictKeys(task).forEach((key) => {
        const items = byAssignee.get(key) ?? [];
        items.push(interval);
        byAssignee.set(key, items);
      });
    });

  byAssignee.forEach((items) => {
    items.sort((a, b) => a.start - b.start || a.id - b.id);
    let latestEnd = items[0];
    for (let index = 1; index < items.length; index += 1) {
      const candidate = items[index];
      if (candidate.start < latestEnd.end) {
        conflictIds.add(latestEnd.id);
        conflictIds.add(candidate.id);
      }
      if (candidate.end > latestEnd.end) latestEnd = candidate;
    }
  });

  return conflictIds;
}

async function findTaskScheduleConflict(task: TaskJournalItem, dueAt: string, calendarView: boolean, signal: AbortSignal) {
  return findScheduleConflict(taskScheduleInterval(task, parseInstant(dueAt).getTime()), getTaskAssigneeConflictKeys(task), calendarView, signal);
}

async function findScheduleConflict(
  next: ReturnType<typeof taskScheduleInterval>, taskKeys: string[], calendarView: boolean, signal: AbortSignal,
) {
  // The journal can be filtered by case, employee or period. Read the allowed
  // slots independently, including starts before midnight and the week boundary.
  const tasks = await loadTaskWeekSchedule({
    from: new Date(next.start - MAX_TASK_DURATION_MINUTES * 60_000).toISOString(),
    to: new Date(next.end - 1).toISOString(),
    assigneeKeys: taskKeys,
    calendarView,
    signal,
  });
  // Results can span several pages and groups. Pick the first actual
  // overlap, then the closest start if multiple tasks are already in progress.
  let nearest: { task: TaskJournalItem; overlap: number; distance: number } | null = null;
  for (const candidate of tasks) {
    if (candidate.id === next.id || !isTaskJournalActive(candidate.status)) continue;
    if (!getTaskAssigneeConflictKeys(candidate).some((key) => taskKeys.includes(key))) continue;
    const slot = taskScheduleInterval(candidate);
    if (!intervalsOverlap(next.start, next.end, slot.start, slot.end)) continue;
    const overlap = Math.max(next.start, slot.start);
    const distance = Math.abs(next.start - slot.start);
    if (!nearest || overlap < nearest.overlap || (overlap === nearest.overlap &&
      (distance < nearest.distance || (distance === nearest.distance && candidate.id < nearest.task.id)))) {
      nearest = { task: candidate, overlap, distance };
    }
  }
  return nearest?.task ?? null;
}

async function createTaskWithScheduleCheck(payload: TaskForm, materials?: TaskCreationMaterials) {
  const schedule = materials?.schedule;
  const change = payload.calendarChange;
  if (change?.conflictPolicy !== 'warn' || schedule?.confirmed) {
    return apiService.createTaskJournalItem(payload);
  }

  // Только этот отказ гарантирует, что сервер нашёл пересечение до записи задачи.
  try {
    return await apiService.createTaskJournalItem({ ...payload, calendarChange: { ...change, conflictPolicy: 'block' } });
  } catch (error) {
    if (schedule?.confirmed !== false || !error || typeof error !== 'object'
      || !('status' in error) || error.status !== 409
      || !('code' in error) || error.code !== 'calendarConflict') throw error;
    if (!materials?.owner?.isCurrent() || !await schedule.confirmConflict() || !materials.owner.isCurrent()) return null;
    return apiService.createTaskJournalItem(payload);
  }
}

function getTimelineTaskTone(
  task: TaskJournalItem,
  currentUserId: number | null,
  assigneeFilter: string,
  colorMode: TaskCalendarColorMode,
  completedTaskCalendarAction: 'color' | 'hide' = 'color',
) {
  const isOverdue = isTaskOverdue(task);
  const isSelectedAssignee =
    assigneeFilter !== 'all' &&
    (String(task.assigneeUserId ?? '') === assigneeFilter || hasAssigneeParticipant(task, assigneeFilter));
  const isOwnTask = isSelectedAssignee || isTaskExecutorForUser(task, currentUserId);

  if (completedTaskCalendarAction === 'color' && !isTaskJournalActive(task.status)) {
    return { label: task.status.trim().toLowerCase() === 'cancelled' ? 'Отменена' : 'Выполнено', className: 'border-slate-700 bg-slate-600 text-white', dotClassName: 'bg-slate-600' };
  }

  if (colorMode === 'priority') {
    switch (task.priority) {
      case 'urgent':
        return { label: 'Срочный приоритет', className: 'border-rose-600 bg-rose-600 text-white', dotClassName: 'bg-rose-600' };
      case 'high':
        return { label: 'Высокий приоритет', className: 'border-orange-600 bg-orange-500 text-white', dotClassName: 'bg-orange-500' };
      case 'low':
        return { label: 'Низкий приоритет', className: 'border-slate-500 bg-slate-500 text-white', dotClassName: 'bg-slate-500' };
      default:
        return { label: 'Обычный приоритет', className: 'border-sky-600 bg-sky-600 text-white', dotClassName: 'bg-sky-600' };
    }
  }

  if (colorMode === 'status') {
    switch (task.status) {
      case 'done':
      case 'approved':
        return { label: 'Готово/согласовано', className: 'border-emerald-700 bg-emerald-600 text-white', dotClassName: 'bg-emerald-600' };
      case 'cancelled':
        return { label: 'Отменено', className: 'border-slate-500 bg-slate-500 text-white', dotClassName: 'bg-slate-500' };
      case 'waiting':
        return { label: 'Ожидание', className: 'border-amber-600 bg-amber-500 text-white', dotClassName: 'bg-amber-500' };
      case 'onApproval':
      case 'revision':
        return { label: 'Согласование/доработка', className: 'border-violet-600 bg-violet-600 text-white', dotClassName: 'bg-violet-600' };
      case 'overdueApproval':
        return { label: 'Просрочено на согласовании', className: 'border-rose-600 bg-rose-600 text-white', dotClassName: 'bg-rose-600' };
      case 'inProgress':
        return { label: 'В работе', className: 'border-blue-700 bg-blue-600 text-white', dotClassName: 'bg-blue-600' };
      default:
        return { label: 'Новые', className: 'border-sky-600 bg-sky-600 text-white', dotClassName: 'bg-sky-600' };
    }
  }

  if (task.status === 'done' || task.status === 'cancelled') {
    return {
      label: 'Выполненные/отмененные',
      className: 'border-slate-500 bg-slate-500 text-white',
      dotClassName: 'bg-slate-500',
    };
  }

  if (isOverdue || task.status === 'overdueApproval') {
    return {
      label: 'Просроченные',
      className: 'border-rose-600 bg-rose-600 text-white',
      dotClassName: 'bg-rose-600',
    };
  }

  if (isOwnTask) {
    return {
      label: 'Мои / выбранный исполнитель',
      className: 'border-emerald-700 bg-emerald-600 text-white',
      dotClassName: 'bg-emerald-600',
    };
  }

  if (task.priority === 'high' || task.priority === 'urgent') {
    return {
      label: 'Высокий приоритет',
      className: 'border-orange-600 bg-orange-500 text-white',
      dotClassName: 'bg-orange-500',
    };
  }

  if (task.status === 'onApproval' || task.status === 'approved' || task.status === 'revision') {
    return {
      label: 'Согласование/доработка',
      className: 'border-violet-600 bg-violet-600 text-white',
      dotClassName: 'bg-violet-600',
    };
  }

  if (task.status === 'waiting') {
    return {
      label: 'Ожидание',
      className: 'border-amber-600 bg-amber-500 text-white',
      dotClassName: 'bg-amber-500',
    };
  }

  return {
    label: 'Остальные задачи',
    className: 'border-sky-600 bg-sky-600 text-white',
    dotClassName: 'bg-sky-600',
  };
}

function buildTimelineTaskPlacements(tasks: TaskJournalItem[]) {
  const sorted = tasks
    .slice()
    .sort((a, b) => getTaskStartMinute(a) - getTaskStartMinute(b) || a.id - b.id);
  const laneEnds: number[] = [];
  const laneByTask = new Map<number, number>();

  sorted.forEach((task) => {
    const start = getTaskStartMinute(task);
    const end = getTaskEndMinute(task);
    const lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
    const nextLane = lane >= 0 ? lane : laneEnds.length;
    laneEnds[nextLane] = end;
    laneByTask.set(task.id, nextLane);
  });

  const laneCount = Math.max(1, laneEnds.length);
  return sorted.map((task) => {
    const rawStart = getTaskStartMinute(task);
    const rawEnd = getTaskEndMinute(task);
    const clampedStart = Math.min(TIMELINE_END_MINUTE - TIMELINE_SNAP_MINUTES, Math.max(TIMELINE_START_MINUTE, rawStart));
    const clampedEnd = Math.max(clampedStart + TIMELINE_SNAP_MINUTES, Math.min(TIMELINE_END_MINUTE, rawEnd));
    return {
      task,
      lane: laneByTask.get(task.id) ?? 0,
      laneCount,
      top: (clampedStart - TIMELINE_START_MINUTE) * TIMELINE_MINUTE_HEIGHT,
      height: Math.max(36, (clampedEnd - clampedStart) * TIMELINE_MINUTE_HEIGHT),
    };
  });
}

function getTimelineDayMinWidth(laneCount: number) {
  return Math.max(
    TIMELINE_DAY_MIN_WIDTH,
    Math.max(1, laneCount) * (TIMELINE_TASK_MIN_READABLE_WIDTH + TIMELINE_TASK_LANE_GAP),
  );
}

function buildTimelineDropDate(day: Date, relativeY: number) {
  const safeRelativeY = Number.isFinite(relativeY) ? relativeY : 0;
  const minutesFromStart = Math.round((safeRelativeY / TIMELINE_MINUTE_HEIGHT) / TIMELINE_SNAP_MINUTES) * TIMELINE_SNAP_MINUTES;
  const targetMinutes = Math.min(
    TIMELINE_END_MINUTE - TIMELINE_SNAP_MINUTES,
    Math.max(TIMELINE_START_MINUTE, TIMELINE_START_MINUTE + minutesFromStart),
  );
  return new Date(fromTimeZoneDateTimeInput(
    `${toLocalDateKey(day)}T${String(Math.floor(targetMinutes / 60)).padStart(2, '0')}:${String(targetMinutes % 60).padStart(2, '0')}`,
    activeTaskJournalTimeZoneId,
  ));
}

function parseLocalInputDate(value: string) {
  if (!value) {
    return null;
  }

  const date = new Date(fromTimeZoneDateTimeInput(value, activeTaskJournalTimeZoneId));
  return Number.isNaN(date.getTime()) ? null : date;
}

function getMinuteOfDay(date: Date) {
  const parts = getZonedParts(date, activeTaskJournalTimeZoneId);
  return parts ? parts.hour * 60 + parts.minute : date.getHours() * 60 + date.getMinutes();
}

function taskMatchesAssignee(task: TaskJournalItem, assigneeUserId?: number | null, assigneeName?: string) {
  if (assigneeUserId && (task.assigneeUserId === assigneeUserId || hasAssigneeParticipant(task, String(assigneeUserId)))) {
    return true;
  }

  const normalizedName = assigneeName?.trim().toLowerCase();
  if (!normalizedName) {
    return false;
  }

  return [task.assigneeName, ...getTaskAssigneeNames(task)]
    .map((value) => value.trim().toLowerCase())
    .some((value) => value === normalizedName);
}

function formatTimeRange(start: Date, durationMinutes: number) {
  const end = new Date(start.getTime() + storedTaskDuration(durationMinutes) * 60 * 1000);
  return `${formatTimeOnly(start)}-${formatTimeOnly(end)}`;
}

function unique(values: string[]) {
  return Array.from(new Set(values.map((item) => item.trim()).filter(Boolean)));
}

function normalizeParticipants(form: TaskForm, assignees: TaskJournalAssignee[]): TaskJournalParticipant[] {
  const participants = [...(form.participants ?? [])];
  const selectedAssignee = form.assigneeUserId
    ? assignees.find((assignee) => assignee.id === form.assigneeUserId)
    : null;
  const primaryName = selectedAssignee?.name || form.assigneeName.trim();
  const primaryEmail = selectedAssignee?.email ?? '';

  if (primaryName) {
    const hasPrimary = participants.some((participant) =>
      participant.role === 'assignee' &&
      (form.assigneeUserId
        ? participant.userId === form.assigneeUserId
        : getParticipantDisplayName(participant).toLowerCase() === primaryName.toLowerCase()));

    if (!hasPrimary) {
      participants.unshift({
        userId: form.assigneeUserId ?? null,
        role: 'assignee',
        displayName: primaryName,
        email: primaryEmail,
        sortOrder: 0,
        approvalStatus: 'pending',
      });
    }
  }

  const keys = new Set<string>();
  return participants
    .map((participant, index) => ({
      ...participant,
      displayName: getParticipantDisplayName(participant).trim(),
      name: getParticipantDisplayName(participant).trim(),
      email: participant.email ?? '',
      sortOrder: participant.sortOrder ?? index,
      approvalStatus: participant.approvalStatus ?? 'pending',
      resolution: participant.resolution ?? '',
    }))
    .filter((participant) => participant.displayName)
    .filter((participant) => {
      const key = `${participant.role}:${participant.userId ?? participant.displayName.toLowerCase()}`;
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
}

function serializeCsvValue(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const TIMELINE_START_HOUR = 8;
const TIMELINE_END_HOUR = 21;
const TIMELINE_HOUR_HEIGHT = 64;
const TIMELINE_START_MINUTE = TIMELINE_START_HOUR * 60;
const TIMELINE_END_MINUTE = TIMELINE_END_HOUR * 60;
const TIMELINE_MINUTE_HEIGHT = TIMELINE_HOUR_HEIGHT / 60;
const TIMELINE_SNAP_MINUTES = 15;
const TIMELINE_TIME_COLUMN_WIDTH = 72;
const TIMELINE_DAY_MIN_WIDTH = 180;
const TIMELINE_TASK_MIN_READABLE_WIDTH = 116;
const TIMELINE_TASK_LANE_GAP = 8;

export function TaskJournal({
  initialView = 'list',
  billingAnalysisMode = false,
  initialBillingFilter,
  mode = 'journal',
  embedded = false,
  contextFilter,
  underControlOnly = false,
  routeTaskId = null,
  openRouteTaskChat = false,
  routeTaskChatMessageId,
  onRouteTaskChange,
  onOpenClient,
  onOpenCase,
  onOpenLegalEntity,
  onCreateInvoiceDraft,
  overdueFilterSignal = 0,
}: TaskJournalProps) {
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const { confirm, prompt } = useDialog();
  const currentUserName = user?.fullName || user?.email || 'Текущий пользователь';
  const currentUserId = user?.id ?? null;
  const preferenceMode: TaskJournalPreferenceMode = initialBillingFilter ? 'unbilled' : billingAnalysisMode ? 'billing'
    : embedded && contextFilter ? 'counterparty' : mode;
  const [offlineCalendarEnabled, setOfflineCalendarEnabled] = useState(false);
  const [offlineCalendarSnapshot, setOfflineCalendarSnapshot] = useState<OfflineCalendarSnapshot | null>(null);
  const [calendarLoadError, setCalendarLoadError] = useState(false);
  const [taskListLoadError, setTaskListLoadError] = useState(false);
  const [offlineCalendarTrustedDevice, setOfflineCalendarTrustedDeviceState] = useState(false);
  const [currentTimeZoneId, setCurrentTimeZoneId] = useState(() => normalizeUserTimeZoneId());
  const isAdminUser = isAdmin();
  const permissions = useRolePermissions(user?.role?.id);
  const canViewTaskCalendar = isAdminUser || permissions.calendar.canView;
  const canViewClients = isAdminUser || permissions.clients.canView;
  const canViewLegalEntities = isAdminUser || permissions.legalEntities.canView;
  const canViewCases = isAdminUser || permissions.cases.canView;
  const caseReferenceScope = JSON.stringify([currentUserId, user?.role?.id, user?.departmentId, isAdminUser,
    permissions.cases, permissions.clients, permissions.legalEntities]);
  const wizardReferenceScope = JSON.stringify([caseReferenceScope, permissions.tasks, permissions.contracts]);
  const { clients } = useClients({ enabled: canViewClients,
    ownerScope: JSON.stringify([currentUserId, user?.role?.id, isAdminUser, permissions.clients, permissions.cases, permissions.contracts,
      permissions.accounts, permissions.acts, permissions.payments]) });
  const { legalEntities } = useLegalEntities({ enabled: canViewLegalEntities,
    ownerScope: JSON.stringify([currentUserId, user?.role?.id, isAdminUser, permissions.legalEntities]) });
  const canCreateTasks = !offlineCalendarSnapshot && (isAdminUser || permissions.tasks.canCreate);
  const canEditTasks = !offlineCalendarSnapshot && (isAdminUser || permissions.tasks.canEdit);
  const canDeleteTasks = !offlineCalendarSnapshot
    && (isAdminUser || permissions.tasks.canDelete || permissions.tasks.canDeleteOthers);
  const canExportTasks = isAdminUser || permissions.tasks.canExport;
  const canExportCases = isAdminUser || permissions.cases.canExport;
  const canSendTaskFilesToYandexDisk = isAdminUser || (canExportTasks && permissions.yandexDisk?.canCreate === true);
  const taskCalendarViewScope = normalizeTaskCalendarViewScope(permissions.calendar.viewScope);
  const calendarVisibleUserIds = useMemo(
    () => permissions.calendar.visibleUserIds ?? [],
    [permissions.calendar.visibleUserIds],
  );
  const canViewEmployeeTaskCalendars = isAdminUser
    || taskCalendarViewScope === 'department'
    || taskCalendarViewScope === 'all'
    || taskCalendarViewScope === 'specific';
  const isApprovalsMode = mode === 'approvals';
  const isRouteTaskPage = !isApprovalsMode && Boolean(routeTaskId && routeTaskId > 0);
  const untriagedOnly = mode === 'untriaged';
  const taskContextDefaults = useMemo<Partial<TaskJournalUpsertPayload>>(() => {
    if (!contextFilter) {
      return {};
    }

    const clientId = contextFilter.clientId ?? null;
    const legalEntityId = contextFilter.legalEntityId ?? null;
    const objectName = contextFilter.objectName?.trim() || contextFilter.title?.trim() || '';
    return {
      isInternal: false,
      clientId,
      legalEntityId,
      clientCaseId: null,
      objectName,
    };
  }, [contextFilter]);
  const initialPreferencesRef = useRef<TaskJournalPreferences | null>(null);
  if (initialPreferencesRef.current === null) {
    initialPreferencesRef.current = readTaskJournalFilterPreferences(currentUserId, preferenceMode, initialView);
  }

  const initialPreferences = overdueFilterSignal > 0 && mode === 'journal'
    ? {
        ...initialPreferencesRef.current,
        listPosition: undefined,
        viewMode: 'list' as const,
        quickFilter: 'assignedToMe' as const,
        metricFilter: 'none' as const,
        search: '',
        dateFrom: '',
        dateTo: '',
        statusFilter: 'overdue' as const,
        counterpartyFilter: 'all',
        caseFilter: 'all',
        assigneeFilter: 'all',
        typeFilter: 'all' as const,
        priorityFilter: 'all' as const,
        periodMode: 'all' as const,
        sortBy: 'dueAt' as const,
        sortDir: 'asc' as const,
      }
    : initialPreferencesRef.current;
  const [taskPageState, setTaskPageState] = useState(initialPreferences.listPosition);
  const [tasks, setTasks] = useState<TaskJournalItem[]>([]);
  const [offlineSnapshotSource, setOfflineSnapshotSource] = useState<{ userId: number; items: TaskJournalItem[] } | null>(null);
  const offlineSnapshotSourceRef = useRef(offlineSnapshotSource);
  offlineSnapshotSourceRef.current = offlineSnapshotSource;
  const permissionSnapshotRef = useRef({ userId: currentUserId, revision: 0, applied: 0 });
  if (permissionSnapshotRef.current.userId !== currentUserId) {
    permissionSnapshotRef.current = { userId: currentUserId, revision: 0, applied: 0 };
  }
  const [taskListTotal, setTaskListTotal] = useState(0);
  const [taskListSummary, setTaskListSummary] = useState<TaskJournalListSummary | null>(null);
  const [caseCalendarEvents, setCaseCalendarEvents] = useState<CaseCalendarEvent[]>([]);
  const [caseCalendarSummary, setCaseCalendarSummary] = useState<CaseCalendarSummary | null>(null);
  const [caseCalendarResultScope, setCaseCalendarResultScope] = useState('');
  const caseCalendarRequestRef = useRef(0);
  const [caseCalendarLoading, setCaseCalendarLoading] = useState(false);
  const [caseCalendarExporting, setCaseCalendarExporting] = useState(false);
  const [taskSettings, setTaskSettings] = useState<TaskJournalSettingsDto>(DEFAULT_TASK_JOURNAL_SETTINGS);
  const [taskSettingsReady, setTaskSettingsReady] = useState(false);
  const [taskSettingsLoadError, setTaskSettingsLoadError] = useState(false);
  const requireCompletionResult = taskSettings.requireCompletionResult !== false;
  const [completedTaskCalendarAction, setCompletedTaskCalendarAction] = useState<'color' | 'hide'>('color');
  const [taskNotificationDefaults, setTaskNotificationDefaults] = useState<TaskNotificationDefaults>(DEFAULT_TASK_NOTIFICATION_DEFAULTS);
  const [automationCandidates, setAutomationCandidates] = useState<TaskJournalCaseAutomationCandidate[]>([]);
  const [automationSummary, setAutomationSummary] = useState<TaskJournalCaseAutomationSummary>(EMPTY_AUTOMATION_SUMMARY);
  const [automationStateFilter, setAutomationStateFilter] = useState<AutomationCandidateStateFilter>('all');
  const [automationSearch, setAutomationSearch] = useState('');
  const debouncedAutomationSearch = useDebouncedValue(automationSearch, 300);
  const [automationPageLoading, setAutomationPageLoading] = useState(false);
  const [automationLoadingMore, setAutomationLoadingMore] = useState(false);
  const [automationLoadError, setAutomationLoadError] = useState<string | null>(null);
  const [automationSummaryLoadError, setAutomationSummaryLoadError] = useState<string | null>(null);
  const [automationReloadVersion, setAutomationReloadVersion] = useState(0);
  const [automationLastRefreshedAt, setAutomationLastRefreshedAt] = useState<string | null>(null);
  const [creatingAutomationCaseId, setCreatingAutomationCaseId] = useState<number | null>(null);
  const [creatingAutomationAll, setCreatingAutomationAll] = useState(false);
  const automationCandidatesRequestRef = useRef(0);
  const pendingAutomationReadsRef = useRef(new Set<AbortController>());
  const pendingTaskListReadsRef = useRef(new Set<AbortController>());
  const automationReadScopeRef = useRef({ isRouteTaskPage, currentUserId });
  // Observe the committed route before passive cleanup retires a journal read.
  useLayoutEffect(() => {
    automationReadScopeRef.current = { isRouteTaskPage, currentUserId };
  }, [isRouteTaskPage, currentUserId]);
  useEffect(() => {
    const pending = pendingAutomationReadsRef.current;
    const pendingLists = pendingTaskListReadsRef.current;
    return () => {
      // An employee change or leaving this component must still release its reads.
      for (const controller of pending) controller.abort();
      pending.clear();
      for (const controller of pendingLists) controller.abort();
      pendingLists.clear();
    };
  }, [currentUserId]);
  const automationCandidatesInitializedRef = useRef(false);
  const automationCandidatesRequestKeyRef = useRef<string | null>(null);
  const automationSummaryRequestKeyRef = useRef<string | null>(null);
  const automationLoadMoreRequestRef = useRef(0);
  const automationRetryPreserveCandidatesRef = useRef(false);
  const automationLastRefreshedAtRef = useRef(0);
  const automationRefreshRequestedAtRef = useRef(0);
  const taskJournalEventSourceRef = useRef<object>({});
  const [loading, setLoading] = useState(true);
  const [filterOwnerKey, setFilterOwnerKey] = useState(() => getTaskJournalFilterStorageKey(currentUserId, preferenceMode));
  const [savedViewOwnerKey, setSavedViewOwnerKey] = useState(() => getTaskJournalSavedViewsStorageKey(currentUserId, preferenceMode));

  const [quickFilter, setQuickFilter] = useState<QuickFilter>(initialPreferences.quickFilter);
  const activeQuickFilter: QuickFilter = untriagedOnly ? 'untriaged' : quickFilter;
  const [metricFilter, setMetricFilter] = useState<MetricFilter>(initialPreferences.metricFilter);
  const [search, setSearch] = useState(initialPreferences.search);
  const debouncedSearch = useDebouncedValue(search, 300);
  const [dateFromFilter, setDateFromFilter] = useState(initialPreferences.dateFrom);
  const [dateToFilter, setDateToFilter] = useState(initialPreferences.dateTo);
  const [requestedViewMode, setViewMode] = useState<ViewMode>(initialPreferences.viewMode);
  const [boardGroupMode, setBoardGroupMode] = useState<'due' | 'status'>('due');
  const requestedCalendarView = requestedViewMode === 'calendar' || requestedViewMode === 'timeline';
  const calendarViewUnavailable = !canViewTaskCalendar && requestedCalendarView;
  const viewMode = calendarViewUnavailable ? 'list' : requestedViewMode;
  const isTaskCalendarView = viewMode === 'calendar' || viewMode === 'timeline';
  const shouldUseCalendarVisibility = canViewTaskCalendar &&
    (isTaskCalendarView || initialView === 'calendar' || initialView === 'timeline');
  const keepsCompletedInCalendar = completedTaskCalendarAction === 'color'
    && (viewMode === 'calendar' || viewMode === 'timeline');
  const shouldUseOfflineCalendar = shouldUseCalendarVisibility;
  const shouldUseOfflineCalendarRef = useRef(shouldUseOfflineCalendar);
  shouldUseOfflineCalendarRef.current = shouldUseOfflineCalendar;
  const [calendarColorMode, setCalendarColorMode] = useState<TaskCalendarColorMode>(initialPreferences.calendarColorMode);
  const [calendarConflictPolicy, setCalendarConflictPolicy] = useState<TaskCalendarConflictPolicy>(initialPreferences.calendarConflictPolicy);
  const [calendarLoadWarningMode, setCalendarLoadWarningMode] = useState<TaskCalendarLoadWarningMode>(initialPreferences.calendarLoadWarningMode);
  const [icsReminderPreset, setIcsReminderPreset] = useState<IcsReminderPreset>(initialPreferences.icsReminderPreset);
  const [periodMode, setPeriodMode] = useState<PeriodMode>(initialPreferences.periodMode);
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>(initialPreferences.statusFilter);
  const [counterpartyFilter, setCounterpartyFilter] = useState(initialPreferences.counterpartyFilter);
  const [counterpartySearchOpen, setCounterpartySearchOpen] = useState(false);
  const [caseFilter, setCaseFilter] = useState(initialPreferences.caseFilter);
  const selectedFilterClientId = counterpartyFilter.startsWith('client:')
    ? Number(counterpartyFilter.slice('client:'.length))
    : undefined;
  const selectedFilterLegalEntityId = counterpartyFilter.startsWith('legal:')
    ? Number(counterpartyFilter.slice('legal:'.length))
    : undefined;
  const filterCasesOwner = useDocumentDeliveryOwner(JSON.stringify([caseReferenceScope, counterpartyFilter, canViewCases, isRouteTaskPage]));
  const { cases: filterClientCases, loading: filterClientCasesLoading, error: filterCasesError, refresh: refreshFilterCases } = useClientCases(
    selectedFilterClientId,
    {
      enabled: !isRouteTaskPage && counterpartyFilter !== 'all' && canViewCases,
      legalEntityId: selectedFilterLegalEntityId,
    },
    filterCasesOwner,
  );
  const [assigneeFilter, setAssigneeFilter] = useState(initialPreferences.assigneeFilter);
  const calendarSelectionOwnerKey = JSON.stringify([currentUserId, user?.role?.id, isAdminUser]);
  const [calendarSelectionState, setCalendarSelectionState] = useState({
    owner: calendarSelectionOwnerKey, value: initialPreferences.calendarSelection,
  });
  const calendarSelection = calendarSelectionState.owner === calendarSelectionOwnerKey
    ? calendarSelectionState.value
    : readTaskJournalFilterPreferences(currentUserId, preferenceMode, initialView).calendarSelection;
  const setCalendarSelection = (value: CalendarSelection) => {
    setCalendarSelectionState({ owner: calendarSelectionOwnerKey, value });
  };
  const [typeFilter, setTypeFilter] = useState<TaskJournalType | 'all'>(initialPreferences.typeFilter);
  const [priorityFilter, setPriorityFilter] = useState<TaskJournalPriority | 'all'>(initialPreferences.priorityFilter);
  const [billingFilter, setBillingFilter] = useState<TaskJournalListParams['billingStatus']>(initialBillingFilter);
  const selectedBillingCategory = viewMode === 'list' ? billingFilter : undefined;
  const billingCategoryStatus = selectedBillingCategory && (selectedBillingCategory === 'unbilled' ? 'all' : 'active');
  const effectiveStatusFilter = billingCategoryStatus ?? statusFilter;
  const [sortBy, setSortBy] = useState<TaskJournalSortKey>(initialPreferences.sortBy);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialPreferences.sortDir);
  const [savedViews, setSavedViews] = useState<TaskJournalSavedView[]>(() => readTaskJournalSavedViews(currentUserId, preferenceMode, initialPreferences.viewMode));
  const [selectedSavedViewId, setSelectedSavedViewId] = useState('');
  const [modal, setModal] = useState<ModalState>(null);
  useLayoutEffect(() => {
    // The newly mounted card owns the draft now. A later remount must not restore it again.
    const failedComment = modal?.failedComment;
    if (failedComment) setModal(current => current && current.failedComment === failedComment
      ? { ...current, failedComment: undefined } : current);
  }, [modal?.failedComment]);
  const [creationWizard, setCreationWizard] = useState<TaskCreationWizardState>(null);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [quickCreateSaving, setQuickCreateSaving] = useState(false);
  const [completionPromptTask, setCompletionPromptTask] = useState<TaskJournalItem | null>(null);
  const [completionTarget, setCompletionTarget] = useState<'done' | 'onApproval' | 'overdueApproval'>('done');
  const listPreview = useCompletionPreview(completionTarget !== 'done' ? completionPromptTask : null, currentUserId, taskSettings);
  const [completionPromptResult, setCompletionPromptResult] = useState('');
  const [completionPromptError, setCompletionPromptError] = useState<string | null>(null);
  const [externalUploadStatusRevision, setExternalUploadStatusRevision] = useState(0);
  const [completionPromptSaving, setCompletionPromptSaving] = useState(false);
  const [deadlineChangeDecisionPrompt, setDeadlineChangeDecisionPrompt] = useState<DeadlineChangeDecisionPromptState>(null);
  const [deadlineChangeDecisionDueAt, setDeadlineChangeDecisionDueAt] = useState('');
  const [deadlineChangeDecisionComment, setDeadlineChangeDecisionComment] = useState('');
  const [deadlineChangeDecisionError, setDeadlineChangeDecisionError] = useState<string | null>(null);
  const [deadlineChangeDecisionSaving, setDeadlineChangeDecisionSaving] = useState<'approve' | 'reject' | null>(null);
  const [approvalDecisionPrompt, setApprovalDecisionPrompt] = useState<ApprovalDecisionPromptState>(null);
  const [approvalDecisionRevisionText, setApprovalDecisionRevisionText] = useState('');
  const [approvalDecisionRevisionDueAt, setApprovalDecisionRevisionDueAt] = useState('');
  const [approvalDecisionError, setApprovalDecisionError] = useState<string | null>(null);
  const [approvalDecisionSaving, setApprovalDecisionSaving] = useState<'approve' | 'approveComplete' | 'approveReturn' | 'revision' | null>(null);
  const decisionOwnerRef = useRef({ mounted: false, taskId: routeTaskId ?? null, userId: currentUserId });
  const previousDecisionRouteRef = useRef(isRouteTaskPage);
  useLayoutEffect(() => {
    decisionOwnerRef.current = { mounted: true, taskId: routeTaskId ?? null, userId: currentUserId };
    return () => { decisionOwnerRef.current.mounted = false; };
  }, [routeTaskId, currentUserId]);
  useEffect(() => {
    const previous = previousDecisionRouteRef.current;
    previousDecisionRouteRef.current = isRouteTaskPage;
    if (!isRouteTaskPage) {
      if (previous) {
        setDeadlineChangeDecisionPrompt(null);
        setApprovalDecisionPrompt(null);
        setDeadlineChangeDecisionSaving(null);
        setApprovalDecisionSaving(null);
      }
      return;
    }
    setDeadlineChangeDecisionPrompt((current) => current && current.task.id !== routeTaskId ? null : current);
    setApprovalDecisionPrompt((current) => current && current.task.id !== routeTaskId ? null : current);
  }, [isRouteTaskPage, routeTaskId]);
  const [forcedDecisionSnoozeRevision, setForcedDecisionSnoozeRevision] = useState(0);
  const forcedDecisionSnoozes = useMemo(() => ({
    revision: forcedDecisionSnoozeRevision,
    values: readForcedTaskSnoozes(currentUserId),
  }), [currentUserId, forcedDecisionSnoozeRevision]);
  const [highlightedTaskId, setHighlightedTaskId] = useState<number | null>(routeTaskId);
  const [calendarAnchorDate, setCalendarAnchorDate] = useState(() => getCurrentCalendarDate(new Date(), currentTimeZoneId));
  const [calendarSelectedDate, setCalendarSelectedDate] = useState(() => getCurrentCalendarDate(new Date(), currentTimeZoneId));
  const calendarMoveRead = useRef<AbortController | null>(null);
  const [calendarResizingTaskId, setCalendarResizingTaskId] = useState<number | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<number>>(() => new Set());
  const [billingReconciliation, setBillingReconciliation] = useState<{
    anchor: TaskJournalItem;
    initialIds: number[];
    scope: string;
    fixedSelection?: boolean;
    review?: { billingScope: string; resume: () => void };
  } | null>(null);
  const [templatesPanelOpen, setTemplatesPanelOpen] = useState(false);
  const [filtersPanelCollapsed, setFiltersPanelCollapsed] = useState(() => readTaskFiltersPanelCollapsed(currentUserId));
  const [tableHeaderPinned, setTableHeaderPinned] = useState(() => readTaskTableHeaderPinned(currentUserId));
  const pinTableHeader = !embedded && tableHeaderPinned;
  const filtersPanelId = useId();
  useEffect(() => {
    setFiltersPanelCollapsed(readTaskFiltersPanelCollapsed(currentUserId));
    setTableHeaderPinned(readTaskTableHeaderPinned(currentUserId));
  }, [currentUserId]);
  const changeTableHeaderPin = (pinned: boolean) => {
    setTableHeaderPinned(pinned);
    try {
      window.localStorage.setItem(getTaskTableHeaderStorageKey(currentUserId), pinned ? 'pinned' : 'unpinned');
    } catch {
      // The preference still works for the current session when browser storage is unavailable.
    }
  };
  const routeTaskRequestRef = useRef(0);
  const pendingRouteTaskReadRef = useRef<{ taskId: number; userId: number | null; requestId: number } | null>(null);
  const taskListRequestRef = useRef<AbortController | null>(null);
  const taskListReadCompletionRef = useRef<Promise<void> | null>(null);
  const taskMetadataRequestRef = useRef(0);
  const taskSettingsReadRef = useRef<Promise<TaskJournalSettingsDto> | null>(null);
  const taskListLoadedRef = useRef(false);
  const taskReadCalendarScopeRef = useRef(shouldUseCalendarVisibility);
  useLayoutEffect(() => {
    if (taskReadCalendarScopeRef.current === shouldUseCalendarVisibility) return;
    taskReadCalendarScopeRef.current = shouldUseCalendarVisibility;
    if (isRouteTaskPage) return;
    // The list and calendar can have different visibility scopes. Retire rows before rendering the new scope.
    taskListRequestRef.current?.abort();
    taskListLoadedRef.current = false;
    setTasks([]);
    setTaskListTotal(0);
    setTaskListSummary(null);
    setSelectedTaskIds(new Set());
    offlineSnapshotSourceRef.current = null;
    setOfflineSnapshotSource(null);
    setOfflineCalendarSnapshot(null);
    setModal((current) => current?.task ? null : current);
    setHighlightedTaskId(null);
    setCompletionPromptTask(null);
    setDeadlineChangeDecisionPrompt(null);
    setApprovalDecisionPrompt(null);
  }, [isRouteTaskPage, shouldUseCalendarVisibility]);
  const lastOpenedRouteTaskIdRef = useRef<number | null>(null);
  const routeOwnerRef = useRef(currentUserId);
  useLayoutEffect(() => {
    const previousUserId = routeOwnerRef.current;
    routeOwnerRef.current = currentUserId;
    if (previousUserId === currentUserId) return;
    routeTaskRequestRef.current += 1;
    pendingRouteTaskReadRef.current = null;
    lastOpenedRouteTaskIdRef.current = null;
    setModal(null);
    setCreationWizard(null);
    setTasks([]);
    setHighlightedTaskId(null);
    setCompletionPromptTask(null);
    setDeadlineChangeDecisionPrompt(null);
    setApprovalDecisionPrompt(null);
    offlineSnapshotSourceRef.current = null;
    setOfflineSnapshotSource(null);
  }, [currentUserId, isRouteTaskPage]);
  useEffect(() => {
    if (!currentUserId) return;
    const onStorage = (event: StorageEvent) => {
      const denied = event.key === `${OFFLINE_CALENDAR_DENIED_KEY_PREFIX}${currentUserId}` && event.newValue !== null;
      const ownerChanged = event.key === OFFLINE_CALENDAR_OWNER_KEY && event.newValue !== String(currentUserId);
      if (!denied && !ownerChanged) return;
      taskListRequestRef.current?.abort();
      taskListRequestRef.current = null;
      routeTaskRequestRef.current += 1;
      pendingRouteTaskReadRef.current = null;
      lastOpenedRouteTaskIdRef.current = null;
      taskListLoadedRef.current = false;
      offlineSnapshotSourceRef.current = null;
      setOfflineSnapshotSource(null);
      setOfflineCalendarSnapshot(null);
      setTasks([]);
      setTaskListTotal(0);
      setTaskListSummary(null);
      setSelectedTaskIds(new Set());
      setModal((current) => current?.task ? null : current);
      setHighlightedTaskId(null);
      setCompletionPromptTask(null);
      setDeadlineChangeDecisionPrompt(null);
      setApprovalDecisionPrompt(null);
      setCalendarLoadError(viewMode !== 'list');
      setLoading(false);
      if (isRouteTaskPage) onRouteTaskChange?.(null);
      toast.error('Доступ к сохранённому календарю изменился. Обновите данные.', 'Журнал задач');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [currentUserId, isRouteTaskPage, onRouteTaskChange, toast, viewMode]);
  const processedDeadlineChangeRequestIdsRef = useRef<Set<number>>(new Set());
  const previousCalendarTimeZoneRef = useRef(currentTimeZoneId);
  const filterOwnerReady = Boolean(currentUserId)
    && filterOwnerKey === getTaskJournalFilterStorageKey(currentUserId, preferenceMode)
    && calendarSelectionState.owner === calendarSelectionOwnerKey;
  const previousInitialViewRef = useRef(initialView);
  const icsReminderMinutes = useMemo(
    () => ICS_REMINDER_PRESET_OPTIONS.find((option) => option.value === icsReminderPreset)?.minutes ?? ICS_REMINDER_PRESET_OPTIONS[0].minutes,
    [icsReminderPreset],
  );

  useEffect(() => {
    if (previousInitialViewRef.current === initialView) {
      return;
    }

    previousInitialViewRef.current = initialView;
    setViewMode(initialView);
  }, [initialView]);

  useEffect(() => {
    if (mode !== 'journal' || overdueFilterSignal <= 0) {
      return;
    }

    setViewMode('list');
    setTaskPageState(undefined);
    setQuickFilter('assignedToMe');
    setMetricFilter('none');
    setSearch('');
    setDateFromFilter('');
    setDateToFilter('');
    setStatusFilter('overdue');
    setCounterpartyFilter('all');
    setCaseFilter('all');
    setAssigneeFilter('all');
    setTypeFilter('all');
    setPriorityFilter('all');
    setBillingFilter(undefined);
    setPeriodMode('all');
    setSortBy('dueAt');
    setSortDir('asc');
  }, [mode, overdueFilterSignal]);

  useLayoutEffect(() => {
    const nextOwnerKey = getTaskJournalFilterStorageKey(currentUserId, preferenceMode);
    if (nextOwnerKey === filterOwnerKey && calendarSelectionState.owner === calendarSelectionOwnerKey) {
      return;
    }

    const nextPreferences = readTaskJournalFilterPreferences(currentUserId, preferenceMode, initialView);
    setSelectedTaskIds(new Set());
    if (!isRouteTaskPage) {
      taskListRequestRef.current?.abort();
      taskListLoadedRef.current = false;
      setTasks([]);
      setTaskListTotal(0);
      setTaskListSummary(null);
      setOfflineCalendarSnapshot(null);
      setLoading(true);
    }
    setFilterOwnerKey(nextOwnerKey);
    setTaskPageState(nextPreferences.listPosition);
    setViewMode(nextPreferences.viewMode);
    setCalendarColorMode(nextPreferences.calendarColorMode);
    setCalendarConflictPolicy(nextPreferences.calendarConflictPolicy);
    setCalendarLoadWarningMode(nextPreferences.calendarLoadWarningMode);
    setIcsReminderPreset(nextPreferences.icsReminderPreset);
    setQuickFilter(nextPreferences.quickFilter);
    setMetricFilter(nextPreferences.metricFilter);
    setSearch(nextPreferences.search);
    setDateFromFilter(nextPreferences.dateFrom);
    setDateToFilter(nextPreferences.dateTo);
    setStatusFilter(nextPreferences.statusFilter);
    if (nextOwnerKey !== filterOwnerKey) setBillingFilter(initialBillingFilter);
    setCounterpartyFilter(nextPreferences.counterpartyFilter);
    setCaseFilter(nextPreferences.caseFilter);
    setAssigneeFilter(nextPreferences.assigneeFilter);
    setCalendarSelectionState({ owner: calendarSelectionOwnerKey, value: nextPreferences.calendarSelection });
    setTypeFilter(nextPreferences.typeFilter);
    setPriorityFilter(nextPreferences.priorityFilter);
    setPeriodMode(nextPreferences.periodMode);
    setSortBy(nextPreferences.sortBy);
    setSortDir(nextPreferences.sortDir);
  }, [calendarSelectionOwnerKey, calendarSelectionState.owner, currentUserId, filterOwnerKey, initialBillingFilter, initialView, isRouteTaskPage, preferenceMode]);

  useEffect(() => {
    const nextOwnerKey = getTaskJournalSavedViewsStorageKey(currentUserId, preferenceMode);
    if (nextOwnerKey === savedViewOwnerKey) {
      return;
    }

    setSavedViewOwnerKey(nextOwnerKey);
    setSavedViews(readTaskJournalSavedViews(currentUserId, preferenceMode, initialView));
    setSelectedSavedViewId('');
  }, [currentUserId, initialView, preferenceMode, savedViewOwnerKey]);

  const captureSavedViewFilters = (): TaskJournalFilterPreferences => ({
    viewMode,
    calendarColorMode,
    calendarConflictPolicy,
    calendarLoadWarningMode,
    icsReminderPreset,
    quickFilter,
    metricFilter,
    search,
    dateFrom: dateFromFilter,
    dateTo: dateToFilter,
    statusFilter,
    counterpartyFilter,
    caseFilter,
    assigneeFilter,
    calendarSelection,
    typeFilter,
    priorityFilter,
    periodMode,
    sortBy,
    sortDir,
  });

  const applySavedViewFilters = (filters: TaskJournalFilterPreferences) => {
    setViewMode(filters.viewMode);
    setCalendarColorMode(filters.calendarColorMode);
    setCalendarConflictPolicy(filters.calendarConflictPolicy);
    setCalendarLoadWarningMode(filters.calendarLoadWarningMode);
    setIcsReminderPreset(filters.icsReminderPreset);
    setQuickFilter(filters.quickFilter);
    setMetricFilter(filters.metricFilter);
    setSearch(filters.search);
    setDateFromFilter(filters.dateFrom);
    setDateToFilter(filters.dateTo);
    setStatusFilter(filters.statusFilter);
    setBillingFilter(undefined);
    setCounterpartyFilter(filters.counterpartyFilter);
    setCaseFilter(filters.caseFilter);
    setAssigneeFilter(filters.assigneeFilter);
    setCalendarSelection(filters.calendarSelection);
    setTypeFilter(filters.typeFilter);
    setPriorityFilter(filters.priorityFilter);
    setPeriodMode(filters.periodMode);
    setSortBy(filters.sortBy);
    setSortDir(filters.sortDir);
  };

  const handleSavedViewSelect = (viewId: string) => {
    setSelectedSavedViewId(viewId);
    const view = savedViews.find((item) => item.id === viewId);
    if (!view) {
      return;
    }

    applySavedViewFilters(view.filters);
  };

  const handleSaveCurrentView = async () => {
    const currentView = savedViews.find((item) => item.id === selectedSavedViewId);
    const name = (await prompt({
      title: 'Сохранить представление',
      label: 'Название представления',
      defaultValue: currentView?.name ?? '',
      confirmLabel: 'Сохранить',
      cancelLabel: 'Отмена',
    }))?.trim();
    if (!name) {
      return;
    }

    const nextView: TaskJournalSavedView = {
      id: currentView?.id ?? `view-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      filters: captureSavedViewFilters(),
      updatedAt: new Date().toISOString(),
    };
    const nextViews = [nextView, ...savedViews.filter((item) => item.id !== nextView.id)].slice(0, 20);

    setSavedViews(nextViews);
    setSelectedSavedViewId(nextView.id);
    writeTaskJournalSavedViews(currentUserId, preferenceMode, nextViews);
    toast.success(`Представление «${name}» сохранено.`, 'Журнал задач');
  };

  const handleDeleteCurrentView = () => {
    if (!selectedSavedViewId) {
      return;
    }

    const deletedView = savedViews.find((item) => item.id === selectedSavedViewId);
    const nextViews = savedViews.filter((item) => item.id !== selectedSavedViewId);
    setSavedViews(nextViews);
    setSelectedSavedViewId('');
    writeTaskJournalSavedViews(currentUserId, preferenceMode, nextViews);
    toast.success(
      deletedView ? `Представление «${deletedView.name}» удалено.` : 'Представление удалено.',
      'Журнал задач',
    );
  };

  const openTaskEditor = useCallback(
    (task: TaskJournalItem, options?: { syncRoute?: boolean; failedComment?: TaskCommentDraft }) => {
      setModal({
        mode: 'view',
        task,
        failedComment: options?.failedComment ? { taskId: task.id, userId: currentUserId, draft: options.failedComment } : undefined,
      });
      setHighlightedTaskId(task.id);

      if (options?.syncRoute ?? true) {
        lastOpenedRouteTaskIdRef.current = task.id;
        onRouteTaskChange?.(task.id);
      }
    },
    [onRouteTaskChange, currentUserId],
  );

  useEffect(() => {
    if (filterOwnerKey !== getTaskJournalFilterStorageKey(currentUserId, preferenceMode)) return;
    if (!(routeTaskId && routeTaskId > 0)) {
      routeTaskRequestRef.current += 1;
      pendingRouteTaskReadRef.current = null;
      lastOpenedRouteTaskIdRef.current = null;
      return;
    }

    if (lastOpenedRouteTaskIdRef.current === routeTaskId) {
      return;
    }

    const showTask = (task: TaskJournalItem) => {
      openTaskEditor(task, { syncRoute: false });
      lastOpenedRouteTaskIdRef.current = routeTaskId;
    };

    const existingTask = tasks.find((task) => task.id === routeTaskId);
    if (existingTask) {
      routeTaskRequestRef.current += 1;
      pendingRouteTaskReadRef.current = null;
      if (!isTaskJournalActive(existingTask.status)) {
        setTasks((previous) => previous.filter((item) => item.id !== existingTask.id));
      }

      showTask(existingTask);
      return;
    }

    const pendingRead = pendingRouteTaskReadRef.current;
    if (pendingRead?.taskId === routeTaskId && pendingRead.userId === currentUserId) {
      return;
    }

    const requestId = routeTaskRequestRef.current + 1;
    routeTaskRequestRef.current = requestId;
    pendingRouteTaskReadRef.current = { taskId: routeTaskId, userId: currentUserId, requestId };
    const isCurrentRead = () => {
      const owner = decisionOwnerRef.current;
      return owner.mounted && owner.taskId === routeTaskId && owner.userId === currentUserId
        && routeTaskRequestRef.current === requestId;
    };

    void (async () => {
      try {
        const task = await apiService.getTaskJournalItem(routeTaskId);
        if (!isCurrentRead()) return;
        if (task.id !== routeTaskId) throw new Error('Не совпадает номер задачи.');

        if (isTaskJournalActive(task.status)) {
          setTasks((previous) => (previous.some((item) => item.id === task.id) ? previous : [task, ...previous]));
        }
        showTask(task);
      } catch {
        if (!isCurrentRead()) return;

        toast.error('Задача из уведомления не найдена или уже удалена.', 'Журнал задач');
        onRouteTaskChange?.(null);
      } finally {
        if (pendingRouteTaskReadRef.current?.requestId === requestId) {
          pendingRouteTaskReadRef.current = null;
        }
      }
    })();
  }, [currentUserId, filterOwnerKey, mode, onRouteTaskChange, openTaskEditor, preferenceMode, routeTaskId, tasks, toast]);

  const taskTableLayoutSettings = usePersistedTableSettings<TaskTableColumnKey>({
    storageKey: `pp.task_journal.table_settings.v1.user:${currentUserId ?? 'guest'}`,
    settingsKey: TASK_JOURNAL_TABLE_SETTINGS_KEY,
    columns: TASK_JOURNAL_TABLE_COLUMNS,
    defaultPageSize: 25,
    minColumnWidth: TASK_COLUMN_MIN_WIDTH,
    enabled: currentUserId !== null && !isRouteTaskPage,
    persistLocally: !isRouteTaskPage,
  });
  const openTaskCreate = useCallback(() => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return;
    }

    setQuickCreateOpen(false);
    setCreationWizard({ defaults: taskContextDefaults });
    setHighlightedTaskId(null);
    onRouteTaskChange?.(null);
  }, [canCreateTasks, onRouteTaskChange, taskContextDefaults, toast]);

  const openQuickTaskCreate = useCallback(() => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return;
    }

    setCreationWizard(null);
    setQuickCreateOpen(true);
    setHighlightedTaskId(null);
    onRouteTaskChange?.(null);
  }, [canCreateTasks, onRouteTaskChange, toast]);

  const openTaskCreateFromTemplate = useCallback((
    defaults: Partial<TaskJournalUpsertPayload>,
    options?: { autoLoadBilling?: boolean },
  ) => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return;
    }

    setCreationWizard({
      defaults: { ...taskContextDefaults, ...defaults },
      autoLoadBilling: options?.autoLoadBilling,
    });
    setHighlightedTaskId(null);
    onRouteTaskChange?.(null);
  }, [canCreateTasks, onRouteTaskChange, taskContextDefaults, toast]);

  const openTaskCreateForDate = useCallback((date: Date) => {
    if (isApprovalsMode) {
      return;
    }
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return;
    }

    setCalendarSelectedDate(date);
    setCreationWizard({ defaults: taskContextDefaults, dueAt: buildDefaultDueAtForDate(date) });
    setHighlightedTaskId(null);
    onRouteTaskChange?.(null);
  }, [canCreateTasks, isApprovalsMode, onRouteTaskChange, taskContextDefaults, toast]);

  const closeTaskModal = useCallback(() => {
    setModal(null);
    onRouteTaskChange?.(null);
  }, [onRouteTaskChange]);

  const emitTaskChange = useCallback((bulkBillingIds?: number[]) => {
    window.dispatchEvent(new CustomEvent(TASK_JOURNAL_EVENT, {
      detail: { source: taskJournalEventSourceRef.current, bulkBillingIds },
    }));
  }, []);

  const markAutomationCandidatesRefreshed = useCallback(() => {
    const refreshedAt = Date.now();
    automationLastRefreshedAtRef.current = refreshedAt;
    setAutomationLastRefreshedAt(new Date(refreshedAt).toISOString());
  }, []);

  const requestAutomationCandidatesReload = useCallback((preserveCandidates: boolean) => {
    automationRefreshRequestedAtRef.current = Date.now();
    automationCandidatesRequestKeyRef.current = null;
    automationSummaryRequestKeyRef.current = null;
    automationRetryPreserveCandidatesRef.current = preserveCandidates;
    setAutomationLoadError(null);
    setAutomationSummaryLoadError(null);
    setAutomationPageLoading(true);
    setAutomationReloadVersion((version) => version + 1);
  }, []);

  const loadAutomationCandidates = useCallback(async (
    settings: TaskJournalSettingsDto,
    automationState: AutomationCandidateStateFilter,
    search: string,
    signal?: AbortSignal,
    refreshSummary = true,
  ) => {
    if (embedded || underControlOnly || isApprovalsMode || !canCreateTasks || !canViewCases || !settings.caseInactivityAutomationEnabled) {
      return { items: [], summary: EMPTY_AUTOMATION_SUMMARY, summaryError: null };
    }

    const params = {
      inactiveDays: settings.caseInactivityDays,
      limit: 100,
      offset: 0,
      escalationDays: settings.caseInactivityEscalationDays,
      includeWaiting: true,
      automationState,
      search: search.trim() || undefined,
    };
    const options = signal ? { signal } : undefined;
    const [items, summaryResult] = await Promise.all([
      apiService.getTaskJournalCaseAutomationCandidates(params, options),
      refreshSummary
        ? apiService.getTaskJournalCaseAutomationSummary(
          {
            inactiveDays: settings.caseInactivityDays,
            escalationDays: settings.caseInactivityEscalationDays,
            search: search.trim() || undefined,
          },
          options,
        )
          .then((summary) => ({ summary, error: null as string | null }))
          .catch(() => ({ summary: null, error: AUTOMATION_SUMMARY_LOAD_ERROR_MESSAGE }))
        : Promise.resolve({ summary: null, error: null as string | null }),
    ]);
    return { items, summary: summaryResult.summary, summaryError: summaryResult.error };
  }, [canCreateTasks, canViewCases, embedded, isApprovalsMode, underControlOnly]);

  // Преобразует состояние панели фильтров в единый контракт API. Значения -1
  // намеренно обозначают несовместимое сочетание фильтров и дают пустой SQL-результат.
  const listFilterParams = useMemo<TaskJournalListParams>(() => {
    const explicitAssigneeUserId = assigneeFilter !== 'all' && /^\d+$/.test(assigneeFilter)
      ? Number(assigneeFilter)
      : undefined;
    const quickAssigneeUserId = activeQuickFilter === 'assignedToMe' && currentUserId
      ? currentUserId
      : undefined;
    const assigneeUserId = quickAssigneeUserId && explicitAssigneeUserId && quickAssigneeUserId !== explicitAssigneeUserId
      ? -1
      : quickAssigneeUserId ?? explicitAssigneeUserId;
    const selectedCaseId = caseFilter !== 'all' && /^\d+$/.test(caseFilter)
      ? Number(caseFilter)
      : undefined;
    const contextClientId = contextFilter?.clientId ?? undefined;
    const contextLegalEntityId = contextFilter?.legalEntityId ?? undefined;
    const clientId = contextClientId && selectedFilterClientId && contextClientId !== selectedFilterClientId
      ? -1
      : contextClientId ?? selectedFilterClientId;
    const legalEntityId = contextLegalEntityId && selectedFilterLegalEntityId && contextLegalEntityId !== selectedFilterLegalEntityId
      ? -1
      : contextLegalEntityId ?? selectedFilterLegalEntityId;
    const manualRange = getTaskDateRangeBounds(dateFromFilter, dateToFilter);
    let from = manualRange.from?.toISOString();
    let to = manualRange.to?.toISOString();
    if (!from && !to && metricFilter === 'none' && periodMode !== 'all') {
      const period = getTaskPeriodBounds(getCurrentCalendarDate(), periodMode);
      from = period.periodStart.toISOString();
      to = period.periodEnd.toISOString();
    }

    const today = getCurrentCalendarDate();
    const todayKey = toLocalDateKey(today);
    const todayFrom = parseDateFilterValue(todayKey, 'start')?.toISOString();
    const todayTo = parseDateFilterValue(todayKey, 'end');

    return {
      search: debouncedSearch.trim() || undefined,
      // В календаре и на временной шкале закрытые задачи остаются, пока в настройках выбрано «оставить с отметкой»:
      // фильтр «Активные» по умолчанию иначе скрывал бы их независимо от этой настройки.
      status: keepsCompletedInCalendar && effectiveStatusFilter === 'active' ? 'all' : effectiveStatusFilter,
      type: typeFilter === 'all' ? undefined : typeFilter,
      priority: priorityFilter === 'all' ? undefined : priorityFilter,
      underControl: underControlOnly || activeQuickFilter === 'underControl' || undefined,
      assigneeUserId,
      authorUserId: activeQuickFilter === 'authoredByMe' && currentUserId ? currentUserId : undefined,
      participantRole: activeQuickFilter === 'observer' || activeQuickFilter === 'approver' ? activeQuickFilter : undefined,
      approvalScope: isApprovalsMode || undefined,
      metric: metricFilter === 'none' ? undefined : metricFilter,
      billingStatus: selectedBillingCategory,
      untriaged: activeQuickFilter === 'untriaged' || undefined,
      clientCaseId: selectedCaseId,
      clientId,
      legalEntityId,
      from,
      to,
      todayFrom,
      todayTo: todayTo ? new Date(todayTo.getTime() + 1).toISOString() : undefined,
      calendarView: shouldUseCalendarVisibility || undefined,
      includeDeadlineChangeRequests: true,
      pageSize: taskTableLayoutSettings.pageSize,
      sortBy,
      sortDir,
    };
  }, [
    assigneeFilter,
    caseFilter,
    contextFilter,
    currentUserId,
    dateFromFilter,
    dateToFilter,
    debouncedSearch,
    effectiveStatusFilter,
    isApprovalsMode,
    keepsCompletedInCalendar,
    metricFilter,
    periodMode,
    priorityFilter,
    activeQuickFilter,
    selectedFilterClientId,
    selectedFilterLegalEntityId,
    selectedBillingCategory,
    shouldUseCalendarVisibility,
    sortBy,
    sortDir,
    taskTableLayoutSettings.pageSize,
    typeFilter,
    underControlOnly,
  ]);
  // Match the effective server query, including sort and page size. Only the "today"
  // metric depends on the extra summary bounds. The typed search precedes its debounce.
  const listFilterKey = useMemo(() => JSON.stringify([filterOwnerKey, {
    ...listFilterParams,
    search: search.trim() || undefined,
    todayFrom: listFilterParams.metric === 'today' ? listFilterParams.todayFrom : undefined,
    todayTo: listFilterParams.metric === 'today' ? listFilterParams.todayTo : undefined,
  }]), [filterOwnerKey, listFilterParams, search]);
  const taskPage = taskPageState?.filterKey === listFilterKey ? taskPageState.page : 1;

  useEffect(() => {
    if (!filterOwnerReady || isRouteTaskPage || debouncedSearch !== search || taskPageState?.filterKey === listFilterKey) return;
    if (taskPageState && viewMode === 'list') {
      setSelectedTaskIds(new Set());
      setTasks([]);
      setLoading(true);
    }
    setTaskPageState({ filterKey: listFilterKey, page: 1 });
  }, [filterOwnerReady, isRouteTaskPage, debouncedSearch, search, listFilterKey, taskPageState, viewMode]);

  useEffect(() => {
    // Keep the filters and their page together. A routed card has no active table layout.
    if (!filterOwnerReady || isRouteTaskPage) return;
    writeTaskJournalFilterPreferences(currentUserId, {
      listPosition: taskPage > 1 && requestedViewMode === 'list' && !embedded && !contextFilter
        ? { filterKey: listFilterKey, page: taskPage } : undefined,
      viewMode: requestedViewMode,
      calendarColorMode,
      calendarConflictPolicy,
      calendarLoadWarningMode,
      icsReminderPreset,
      quickFilter,
      metricFilter,
      search,
      dateFrom: dateFromFilter,
      dateTo: dateToFilter,
      statusFilter,
      counterpartyFilter,
      caseFilter,
      assigneeFilter,
      calendarSelection,
      typeFilter,
      priorityFilter,
      periodMode,
      sortBy,
      sortDir,
    }, preferenceMode);
  }, [filterOwnerReady, isRouteTaskPage, taskPage, listFilterKey, embedded, contextFilter,
    assigneeFilter, calendarSelection, calendarColorMode, calendarConflictPolicy, calendarLoadWarningMode, caseFilter, counterpartyFilter, currentUserId, dateFromFilter, dateToFilter, icsReminderPreset, metricFilter, preferenceMode, periodMode, priorityFilter, quickFilter, requestedViewMode, search, sortBy, sortDir, statusFilter, typeFilter]);

  const loadTaskAssignees = useCallback((signal: AbortSignal) => apiService.getTaskJournalAssignees(
    { calendarView: shouldUseCalendarVisibility }, { signal }), [shouldUseCalendarVisibility]);
  const canReadTaskAssignees = Boolean(currentUserId) && (isAdminUser || (shouldUseCalendarVisibility ? permissions.calendar.canView : permissions.tasks.canView));
  const assigneeSnapshot = useDictionarySnapshot(loadTaskAssignees, EMPTY_TASK_ASSIGNEES, {
    enabled: canReadTaskAssignees,
    ownerScope: JSON.stringify([currentUserId, user?.role?.id, user?.departmentId, isAdminUser,
      shouldUseCalendarVisibility, permissions.tasks, permissions.calendar]),
  }, false);
  const assignees = offlineCalendarSnapshot ? EMPTY_TASK_ASSIGNEES : assigneeSnapshot.value;

  const readTaskSettings = useCallback(async () => {
    const read = apiService.getTaskJournalSettings();
    taskSettingsReadRef.current = read;
    try {
      return await read;
    } finally {
      if (taskSettingsReadRef.current === read) taskSettingsReadRef.current = null;
    }
  }, []);

  // Загружает редко меняющиеся справочники и настройки отдельно от списка задач,
  // чтобы создание или редактирование задачи не повторяло эти запросы.
  const refreshTaskMetadata = useCallback(async () => {
    const requestId = ++taskMetadataRequestRef.current;
    const isCurrent = () => taskMetadataRequestRef.current === requestId;
    setTaskSettingsReady(false);
    setTaskSettingsLoadError(false);
    automationCandidatesInitializedRef.current = false;
    automationCandidatesRequestKeyRef.current = null;
    automationSummaryRequestKeyRef.current = null;
    try {
      const settingsPromise = readTaskSettings().then((settingsResponse) => {
        if (isCurrent()) {
          setTaskSettings({
            ...settingsResponse,
            stickerStyles: normalizeTaskStickerStyles(settingsResponse.stickerStyles),
          });
          setTaskSettingsReady(true);
        }
        return settingsResponse;
      }).catch((error) => {
        if (isCurrent()) setTaskSettingsLoadError(true);
        throw error;
      });
      const featureFlagsPromise = apiService.getFeatureFlags().catch(() => null);
      const trustedDevicePromise = currentUserId
        ? getOfflineCalendarTrustedDevice(currentUserId).catch(() => false)
        : Promise.resolve(false);
      const [, notificationDefaultsResponse, timeZoneResponse, calendarSyncSettingsResponse, featureFlagsResponse, trustedDevice] = await Promise.all([
        settingsPromise,
        apiService.getUserSetting(TASK_NOTIFICATION_DEFAULTS_SETTING_KEY).catch(() => null),
        apiService.getUserSetting(USER_TIME_ZONE_SETTING_KEY).catch(() => null),
        apiService.getCalendarSyncSettings().catch(() => null),
        featureFlagsPromise,
        trustedDevicePromise,
      ]);
      if (!isCurrent()) return;
      setOfflineCalendarTrustedDeviceState(trustedDevice);
      const offlineEnabled = featureFlagsResponse?.legal.offlineCalendarReadOnly === true;
      setOfflineCalendarEnabled(offlineEnabled);
      if (!offlineEnabled && currentUserId) {
        await clearOfflineCalendarSnapshot(currentUserId).catch(() => undefined);
      }
      if (!isCurrent()) return;
      setTaskNotificationDefaults(parseTaskNotificationDefaults(notificationDefaultsResponse?.value));
      setCurrentTimeZoneId(normalizeUserTimeZoneId(timeZoneResponse?.value));
      setCompletedTaskCalendarAction(calendarSyncSettingsResponse?.completedTaskCalendarAction === 'hide' ? 'hide' : 'color');
    } catch {
      if (isCurrent()) toast.error('Не удалось загрузить настройки журнала задач.', 'Журнал задач');
    }
  }, [currentUserId, readTaskSettings, toast]);

  useEffect(() => {
    void refreshTaskMetadata();
    return () => { taskMetadataRequestRef.current += 1; };
  }, [refreshTaskMetadata]);

  useEffect(() => {
    if (!currentUserId) return;
    let revision = 0;
    let timer: number | null = null;
    const refresh = async (request: number) => {
      const metadata = taskMetadataRequestRef.current;
      const current = () => request === revision && metadata === taskMetadataRequestRef.current;
      // API объединяет параллельные GET. Дождёмся старого ответа, чтобы запросить настройки заново.
      await taskSettingsReadRef.current?.catch(() => undefined);
      if (!current()) return;
      try {
        const fresh = await readTaskSettings();
        if (!current()) return;
        // Обновляем ограничения редактирования и переноса, сохраняя открытую карточку с черновиком.
        setTaskSettings(previous => ({
          ...previous,
          restrictExecutorEditing: fresh.restrictExecutorEditing ?? previous.restrictExecutorEditing,
          restrictExecutorDeadlineChanges: fresh.restrictExecutorDeadlineChanges,
          executorDeadlineRestrictionApplies: fresh.executorDeadlineRestrictionApplies,
          allowExecutorDeadlineChangeRequests: fresh.allowExecutorDeadlineChangeRequests,
          canDirectlyMoveSelfAssignedDeadline: fresh.canDirectlyMoveSelfAssignedDeadline,
          canDirectlyMoveOtherAuthorDeadline: fresh.canDirectlyMoveOtherAuthorDeadline,
        }));
      } catch {
        if (current()) toast.error('Не удалось обновить правила переноса срока. Обновите журнал перед переносом.', 'Журнал задач');
      }
    };
    const onSettingsChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.settingsChanged !== true) return;
      const request = ++revision;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = null; void refresh(request); }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, onSettingsChange);
    return () => {
      revision += 1;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, onSettingsChange);
    };
  }, [currentUserId, readTaskSettings, toast]);

  // В режиме списка читает только текущую страницу и компактную сводку параллельно.
  // Календарь и доска сохраняют полную выборку, поскольку им нужны все события периода.
  const refreshTasks = useCallback(async () => {
    taskListRequestRef.current?.abort();
    if (isRouteTaskPage) return;
    if (!filterOwnerReady || debouncedSearch !== search) return;
    const controller = new AbortController();
    taskListRequestRef.current = controller;
    offlineSnapshotSourceRef.current = null;
    setOfflineSnapshotSource(null);
    if (viewMode === 'list') pendingTaskListReadsRef.current.add(controller);
    let tracksListCompletion = false;
    let finishListProcessing: (() => void) | undefined;
    const isCurrent = () => !controller.signal.aborted && taskListRequestRef.current === controller;
    const prepareOfflineAccess = async () => {
      if (!currentUserId) return isCurrent();
      const version = permissionSnapshotRef.current.revision;
      if (version !== permissionSnapshotRef.current.applied) {
        await revokeOfflineCalendarSnapshot(currentUserId);
        if (!isCurrent() || permissionSnapshotRef.current.revision !== version) return false;
      }
      if (canViewTaskCalendar) await restoreOfflineCalendarAccess(currentUserId, isCurrent);
      if (!isCurrent() || permissionSnapshotRef.current.revision !== version) return false;
      permissionSnapshotRef.current.applied = version;
      return true;
    };
    if (!taskListLoadedRef.current) {
      setLoading(true);
    }
    try {
      if (viewMode === 'list') {
        const pageParams = { ...listFilterParams, page: taskPage };
        const summaryParams = { ...listFilterParams };
        if (billingAnalysisMode) summaryParams.status = 'all';
        delete summaryParams.billingStatus;
        delete summaryParams.metric;
        delete summaryParams.pageSize;
        delete summaryParams.sortBy;
        delete summaryParams.sortDir;
        delete summaryParams.includeDeadlineChangeRequests;
        delete summaryParams.calendarView;
        const itemsRequest = apiService.getTaskJournalItems(pageParams, { signal: controller.signal });
        const summaryRequest = apiService.getTaskJournalSummary(summaryParams, { signal: controller.signal });
        // A failed response must not hide an error while its sibling is still loading.
        // Realtime refreshes, however, wait for both actual reads to settle.
        const processing = new Promise<void>((resolve) => { finishListProcessing = resolve; });
        const completion = Promise.allSettled([itemsRequest, summaryRequest, processing]).then(() => undefined);
        taskListReadCompletionRef.current = completion;
        tracksListCompletion = true;
        void completion.then(() => {
          pendingTaskListReadsRef.current.delete(controller);
          if (taskListRequestRef.current === controller) taskListRequestRef.current = null;
          if (taskListReadCompletionRef.current === completion) taskListReadCompletionRef.current = null;
        });
        const [response, summary] = await Promise.all([itemsRequest, summaryRequest]);
        if (!isCurrent()) return;
        if (!await prepareOfflineAccess()) return;
        const lastPage = Math.max(1, Math.ceil(response.total / (response.pageSize || taskTableLayoutSettings.pageSize)));
        if (taskPage > lastPage) {
          setTaskPageState({ filterKey: listFilterKey, page: lastPage });
          return;
        }
        setTasks(response.items);
        setTaskListLoadError(false);
        taskListLoadedRef.current = true;
        setTaskListTotal(response.total);
        setTaskListSummary(summary);
        setOfflineCalendarSnapshot(null);
      } else {
        const taskItems = await loadAllTaskJournalItems(
          contextFilter,
          underControlOnly,
          shouldUseCalendarVisibility,
          sortBy,
          sortDir,
          true,
          controller.signal,
        );
        if (!isCurrent()) return;
        if (!await prepareOfflineAccess()) return;
        setTasks(taskItems);
        if (currentUserId) setOfflineSnapshotSource({ userId: currentUserId, items: taskItems });
        setCalendarLoadError(false);
        taskListLoadedRef.current = true;
        setTaskListTotal(taskItems.length);
        setTaskListSummary(null);
        setOfflineCalendarSnapshot(null);
      }
    } catch (error) {
      if (!isCurrent()) return;
      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
      if (status === 401 || status === 403) {
        setTaskListLoadError(false);
        setTasks([]);
        setModal((current) => current?.task ? null : current);
        setHighlightedTaskId(null);
        setCompletionPromptTask(null);
        setDeadlineChangeDecisionPrompt(null);
        setApprovalDecisionPrompt(null);
        setTaskListTotal(0);
        setTaskListSummary(null);
        setOfflineCalendarSnapshot(null);
        setCalendarLoadError(viewMode !== 'list');
        taskListLoadedRef.current = false;
        if (currentUserId) await revokeOfflineCalendarSnapshot(currentUserId);
        if (isCurrent()) toast.error('Нет доступа к задачам. Сохранённый календарь недоступен.', 'Журнал задач');
        return;
      }
      const snapshot = viewMode !== 'list' && currentUserId && shouldUseOfflineCalendarRef.current
        ? await loadOfflineCalendarSnapshot(currentUserId).catch(() => null)
        : null;
      if (!isCurrent()) return;
      if (snapshot) {
        setCalendarLoadError(false);
        setTasks(snapshot.items);
        taskListLoadedRef.current = true;
        setTaskListTotal(snapshot.items.length);
        setTaskListSummary(null);
        setAutomationCandidates([]);
        setOfflineCalendarEnabled(true);
        setOfflineCalendarSnapshot(snapshot);
        setOfflineCalendarTrustedDeviceState(snapshot.trustedDevice);
        toast.info('Показан сохранённый календарь. Изменения недоступны до восстановления связи.', 'Офлайн-календарь');
      } else if (!(error instanceof DOMException && error.name === 'AbortError')) {
        if (viewMode !== 'list') setCalendarLoadError(true);
        else setTaskListLoadError(true);
        toast.error('Не удалось загрузить журнал задач.', 'Журнал задач');
      }
    } finally {
      if (!tracksListCompletion) pendingTaskListReadsRef.current.delete(controller);
      if (taskListRequestRef.current === controller) {
        if (!tracksListCompletion) taskListRequestRef.current = null;
        setLoading(false);
      }
      finishListProcessing?.();
    }
  }, [
    billingAnalysisMode,
    canViewTaskCalendar,
    contextFilter,
    currentUserId,
    debouncedSearch,
    filterOwnerReady,
    isRouteTaskPage,
    listFilterParams,
    listFilterKey,
    search,
    shouldUseCalendarVisibility,
    sortBy,
    sortDir,
    taskPage,
    taskTableLayoutSettings.pageSize,
    toast,
    underControlOnly,
    viewMode,
  ]);

  useEffect(() => {
    if (isRouteTaskPage) return;
    void refreshTasks();
    let realtimeRefreshTimer: number | null = null;
    let disposed = false;
    let refreshQueued = false;
    let refreshing = false;
    const refreshFromSettledList = async () => {
      refreshQueued = true;
      if (refreshing) return;
      refreshing = true;
      try {
        while (!disposed && refreshQueued) {
          while (!disposed && taskListReadCompletionRef.current) {
            await taskListReadCompletionRef.current;
          }
          if (disposed) return;
          // Notifications received while waiting are covered by this fresh read.
          if (realtimeRefreshTimer !== null) {
            window.clearTimeout(realtimeRefreshTimer);
            realtimeRefreshTimer = null;
          }
          refreshQueued = false;
          await refreshTasks();
        }
      } finally {
        refreshing = false;
      }
    };
    const refresh = (event: Event) => {
      const source = event instanceof CustomEvent
        ? (event.detail as { source?: object } | null)?.source
        : null;
      if (source === taskJournalEventSourceRef.current) {
        return;
      }

      scheduleRealtimeRefresh();
    };
    const scheduleRealtimeRefresh = () => {
      if (realtimeRefreshTimer !== null) {
        window.clearTimeout(realtimeRefreshTimer);
      }
      realtimeRefreshTimer = window.setTimeout(() => {
        realtimeRefreshTimer = null;
        if (viewMode === 'list') void refreshFromSettledList();
        else void refreshTasks();
      }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    const refreshFromRealtime = (event: Event) => {
      const detail = event instanceof CustomEvent
        ? (event.detail as UserNotificationsChangedDetail | null)
        : null;
      if (!isTaskJournalRealtimeChange(detail)) {
        return;
      }

      if (detail?.reason === 'user-role-changed') {
        permissionSnapshotRef.current.revision += 1;
        calendarMoveRead.current?.abort();
        offlineSnapshotSourceRef.current = null;
        setOfflineSnapshotSource(null);
        if (currentUserId) void revokeOfflineCalendarSnapshot(currentUserId).catch(() => undefined);
      }

      scheduleRealtimeRefresh();
    };
    window.addEventListener(TASK_JOURNAL_EVENT, refresh);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refreshFromRealtime);
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleRealtimeRefresh);
    const unsubscribePermissions = subscribeOnPermissionsChange((roleId) => {
      if (roleId === undefined || roleId === user?.role?.id) {
        permissionSnapshotRef.current.revision += 1;
        calendarMoveRead.current?.abort();
        offlineSnapshotSourceRef.current = null;
        setOfflineSnapshotSource(null);
        scheduleRealtimeRefresh();
      }
    });
    return () => {
      disposed = true;
      refreshQueued = false;
      const controller = taskListRequestRef.current;
      taskListRequestRef.current = null;
      const scope = automationReadScopeRef.current;
      // Only the already started finite list read may finish on a same-user card route.
      // Its detached controller prevents both success and failure from changing the UI.
      if (viewMode !== 'list' || !scope.isRouteTaskPage || scope.currentUserId !== currentUserId) controller?.abort();
      if (realtimeRefreshTimer !== null) {
        window.clearTimeout(realtimeRefreshTimer);
      }
      window.removeEventListener(TASK_JOURNAL_EVENT, refresh);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, refreshFromRealtime);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleRealtimeRefresh);
      unsubscribePermissions();
    };
  }, [currentUserId, isRouteTaskPage, refreshTasks, user?.role?.id, viewMode]);

  // A successful filtered list refresh cannot prove that an already open task remains visible.
  useEffect(() => {
    const taskId = modal?.task?.id;
    if (isRouteTaskPage || !taskId || !currentUserId) return;
    let active = true;
    let revision = 0;
    let timer: number | null = null;
    let retryAfterFailure = false;
    const schedule = () => {
      const request = ++revision;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void apiService.getTaskJournalItem(taskId).then(() => {
          if (active && request === revision && decisionOwnerRef.current.userId === currentUserId) retryAfterFailure = false;
        }).catch((error: unknown) => {
          if (!active || request !== revision || decisionOwnerRef.current.userId !== currentUserId) return;
          const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
          if (status !== 401 && status !== 403 && status !== 404) {
            retryAfterFailure = true;
            toast.error('Не удалось проверить доступ к задаче. Проверьте соединение; введённые данные остаются в карточке.', 'Журнал задач');
            return;
          }
          setModal((current) => current?.task?.id === taskId ? null : current);
          setTasks((current) => current.filter((task) => task.id !== taskId));
          setHighlightedTaskId(null);
          setCompletionPromptTask(null);
          setDeadlineChangeDecisionPrompt(null);
          setApprovalDecisionPrompt(null);
          toast.error('Задача недоступна или была удалена.', 'Журнал задач');
        });
      }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    const onOnline = () => { if (retryAfterFailure) schedule(); };
    const fromNotifications = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as UserNotificationsChangedDetail | null : null;
      if (detail?.source === 'realtime' && (detail.reason === 'user-role-changed' || detail.reason === 'reconnected')) schedule();
    };
    const unsubscribePermissions = subscribeOnPermissionsChange((roleId) => {
      if (roleId === undefined || roleId === user?.role?.id) schedule();
    });
    window.addEventListener(USER_NOTIFICATIONS_EVENT, fromNotifications);
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      revision += 1;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, fromNotifications);
      window.removeEventListener('online', onOnline);
      unsubscribePermissions();
    };
  }, [currentUserId, isRouteTaskPage, modal?.task?.id, toast, user?.role?.id]);

  const routeAccessChangeRef = useRef(onRouteTaskChange);
  routeAccessChangeRef.current = onRouteTaskChange;
  const routeRoleRef = useRef({ userId: currentUserId, roleId: user?.role?.id });
  useEffect(() => {
    const previousRole = routeRoleRef.current;
    routeRoleRef.current = { userId: currentUserId, roleId: user?.role?.id };
    if (!isRouteTaskPage || !routeTaskId || !currentUserId) return;
    let cancelled = false;
    let revision = 0;
    let timer: number | null = null;
    let retryAfterFailure = false;
    const schedule = () => {
      const requestRevision = ++revision;
      const snapshotRevision = permissionSnapshotRef.current.revision;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void apiService.getTaskJournalItem(routeTaskId).then(() => {
          const owner = decisionOwnerRef.current;
          if (cancelled || requestRevision !== revision || !owner.mounted
            || owner.taskId !== routeTaskId || owner.userId !== currentUserId) return;
          retryAfterFailure = false;
          if (snapshotRevision === permissionSnapshotRef.current.revision
            && snapshotRevision !== permissionSnapshotRef.current.applied) {
            return revokeOfflineCalendarSnapshot(currentUserId);
          }
        }).catch((error: unknown) => {
          const owner = decisionOwnerRef.current;
          if (cancelled || requestRevision !== revision || !owner.mounted
            || owner.taskId !== routeTaskId || owner.userId !== currentUserId) return;
          const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
          if (status !== 401 && status !== 403 && status !== 404) {
            retryAfterFailure = true;
            toast.error('Не удалось проверить доступ к задаче. Проверьте соединение; введённые данные остаются в карточке.', 'Журнал задач');
            return;
          }
          void revokeOfflineCalendarSnapshot(currentUserId).catch(() => undefined);
          // The original route read may still resolve after this more recent denial.
          routeTaskRequestRef.current += 1;
          pendingRouteTaskReadRef.current = null;
          lastOpenedRouteTaskIdRef.current = routeTaskId;
          setModal((current) => current?.task?.id === routeTaskId ? null : current);
          setTasks((current) => current.filter((task) => task.id !== routeTaskId));
          setHighlightedTaskId(null);
          setCompletionPromptTask(null);
          setDeadlineChangeDecisionPrompt(null);
          setApprovalDecisionPrompt(null);
          routeAccessChangeRef.current?.(null);
          toast.error('Задача недоступна или была удалена.', 'Журнал задач');
        });
      }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    const onOnline = () => { if (retryAfterFailure) schedule(); };
    const fromJournal = (event: Event) => {
      const source = event instanceof CustomEvent ? (event.detail as { source?: object } | null)?.source : null;
      if (source !== taskJournalEventSourceRef.current) schedule();
    };
    const fromNotifications = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as UserNotificationsChangedDetail | null : null;
      if (isTaskJournalRealtimeChange(detail)) schedule();
    };
    window.addEventListener(TASK_JOURNAL_EVENT, fromJournal);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, fromNotifications);
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
    window.addEventListener('online', onOnline);
    const unsubscribePermissions = subscribeOnPermissionsChange((roleId) => {
      if (roleId === undefined || roleId === user?.role?.id) {
        permissionSnapshotRef.current.revision += 1;
        offlineSnapshotSourceRef.current = null;
        setOfflineSnapshotSource(null);
        schedule();
      }
    });
    if (previousRole.userId === currentUserId && previousRole.roleId !== user?.role?.id) {
      permissionSnapshotRef.current.revision += 1;
      offlineSnapshotSourceRef.current = null;
      setOfflineSnapshotSource(null);
      schedule();
    }
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(TASK_JOURNAL_EVENT, fromJournal);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, fromNotifications);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
      window.removeEventListener('online', onOnline);
      unsubscribePermissions();
    };
  }, [currentUserId, isRouteTaskPage, routeTaskId, toast, user?.role?.id]);

  useEffect(() => {
    if (!offlineCalendarEnabled
      || offlineCalendarSnapshot
      || !currentUserId
      || !shouldUseOfflineCalendar
      || !offlineSnapshotSource
      || offlineSnapshotSource.userId !== currentUserId
      || permissionSnapshotRef.current.revision !== permissionSnapshotRef.current.applied) {
      return;
    }

    void saveOfflineCalendarSnapshot(currentUserId, offlineSnapshotSource.items, offlineCalendarTrustedDevice).catch(() => null);
  }, [
    currentUserId,
    offlineCalendarEnabled,
    offlineCalendarSnapshot,
    offlineCalendarTrustedDevice,
    offlineSnapshotSource,
    shouldUseOfflineCalendar,
  ]);

  useEffect(() => {
    const storageKey = getForcedTaskSnoozeStorageKey(currentUserId);
    if (!isApprovalsMode || !storageKey) {
      return;
    }

    const refreshSnoozes = () => setForcedDecisionSnoozeRevision(value => value + 1);
    const handleSnoozesChanged = (event: Event) => {
      if ((event as CustomEvent<{ userId?: number }>).detail?.userId === currentUserId) {
        refreshSnoozes();
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) {
        refreshSnoozes();
      }
    };
    const intervalId = window.setInterval(refreshSnoozes, 30_000);
    window.addEventListener(FORCED_TASK_SNOOZES_EVENT, handleSnoozesChanged);
    window.addEventListener('storage', handleStorage);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener(FORCED_TASK_SNOOZES_EVENT, handleSnoozesChanged);
      window.removeEventListener('storage', handleStorage);
    };
  }, [currentUserId, isApprovalsMode]);

  useEffect(() => {
    if (isRouteTaskPage) {
      automationCandidatesInitializedRef.current = false;
      automationCandidatesRequestKeyRef.current = null;
      automationSummaryRequestKeyRef.current = null;
      return;
    }
    if (!taskSettingsReady) {
      return;
    }

    const requestKey = buildAutomationCandidatesRequestKey(taskSettings, automationStateFilter, debouncedAutomationSearch);
    const summaryRequestKey = buildAutomationSummaryRequestKey(taskSettings, debouncedAutomationSearch);
    if (
      automationCandidatesRequestKeyRef.current === requestKey &&
      automationSummaryRequestKeyRef.current === summaryRequestKey
    ) {
      return;
    }

    const requestId = automationCandidatesRequestRef.current + 1;
    automationCandidatesRequestRef.current = requestId;
    automationLoadMoreRequestRef.current += 1;
    const preserveCandidates = automationRetryPreserveCandidatesRef.current;
    automationRetryPreserveCandidatesRef.current = false;
    if (!preserveCandidates) {
      setAutomationCandidates([]);
    }
    setAutomationLoadError(null);
    setAutomationSummaryLoadError(null);
    setAutomationPageLoading(true);
    setAutomationLoadingMore(false);
    const controller = new AbortController();
    pendingAutomationReadsRef.current.add(controller);
    const shouldRefreshSummary = automationSummaryRequestKeyRef.current !== summaryRequestKey;
    void loadAutomationCandidates(
      taskSettings,
      automationStateFilter,
      debouncedAutomationSearch,
      controller.signal,
      shouldRefreshSummary,
    )
      .then((response) => {
        if (!controller.signal.aborted && automationCandidatesRequestRef.current === requestId) {
          automationCandidatesInitializedRef.current = true;
          automationCandidatesRequestKeyRef.current = requestKey;
          setAutomationCandidates(response.items);
          setAutomationLoadError(null);
          if (response.summary) {
            setAutomationSummary(response.summary);
            automationSummaryRequestKeyRef.current = summaryRequestKey;
          } else if (response.summaryError) {
            setAutomationSummary(summarizeAutomationCandidates(response.items));
            automationSummaryRequestKeyRef.current = null;
          }
          setAutomationSummaryLoadError(response.summaryError);
          markAutomationCandidatesRefreshed();
          setAutomationPageLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && automationCandidatesRequestRef.current === requestId) {
          automationCandidatesInitializedRef.current = true;
          if (!preserveCandidates) {
            setAutomationCandidates([]);
            if (shouldRefreshSummary) {
              setAutomationSummary(EMPTY_AUTOMATION_SUMMARY);
              automationSummaryRequestKeyRef.current = null;
            }
          }
          setAutomationSummaryLoadError(null);
          setAutomationLoadError(preserveCandidates ? AUTOMATION_REFRESH_ERROR_MESSAGE : AUTOMATION_LOAD_ERROR_MESSAGE);
          setAutomationPageLoading(false);
        }
      })
      .finally(() => { pendingAutomationReadsRef.current.delete(controller); });

    return () => {
      if (automationCandidatesRequestRef.current === requestId) automationCandidatesRequestRef.current += 1;
      const scope = automationReadScopeRef.current;
      // The same component now shows a card: finish the finite read, ignoring its result.
      // Other invalidations retain transport cancellation and its original resource limits.
      if (!scope.isRouteTaskPage || scope.currentUserId !== currentUserId) controller.abort();
    };
  }, [automationReloadVersion, automationStateFilter, currentUserId, debouncedAutomationSearch, isRouteTaskPage, loadAutomationCandidates, markAutomationCandidatesRefreshed, taskSettings, taskSettingsReady]);

  useEffect(() => {
    if (isRouteTaskPage) return;
    let controller: AbortController | null = null;
    let disposed = false;
    let realtimeRefreshTimer: number | null = null;
    const refreshCandidates = () => {
      if (!automationCandidatesInitializedRef.current) {
        return;
      }

      controller?.abort();
      const nextController = new AbortController();
      controller = nextController;
      pendingAutomationReadsRef.current.add(nextController);
      const requestId = automationCandidatesRequestRef.current + 1;
      automationCandidatesRequestRef.current = requestId;
      automationLoadMoreRequestRef.current += 1;
      setAutomationLoadingMore(false);

      void loadAutomationCandidates(
        taskSettings,
        automationStateFilter,
        debouncedAutomationSearch,
        nextController.signal,
        true,
      )
        .then((response) => {
          if (!disposed && !nextController.signal.aborted && automationCandidatesRequestRef.current === requestId) {
            setAutomationCandidates(response.items);
            setAutomationLoadError(null);
            if (response.summary) {
              setAutomationSummary(response.summary);
              automationSummaryRequestKeyRef.current = buildAutomationSummaryRequestKey(taskSettings, debouncedAutomationSearch);
            } else {
              setAutomationSummary(summarizeAutomationCandidates(response.items));
              automationSummaryRequestKeyRef.current = null;
            }
            setAutomationSummaryLoadError(response.summaryError);
            markAutomationCandidatesRefreshed();
          }
        })
        .catch(() => {
          if (!disposed && !nextController.signal.aborted && automationCandidatesRequestRef.current === requestId) {
            setAutomationLoadError(AUTOMATION_REFRESH_ERROR_MESSAGE);
            setAutomationSummaryLoadError(null);
          }
        })
        .finally(() => { pendingAutomationReadsRef.current.delete(nextController); });
    };
    const scheduleRealtimeRefresh = () => {
      if (realtimeRefreshTimer !== null) {
        window.clearTimeout(realtimeRefreshTimer);
      }
      realtimeRefreshTimer = window.setTimeout(() => {
        realtimeRefreshTimer = null;
        refreshCandidates();
      }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    const refreshFromTaskJournalChange = () => {
      scheduleRealtimeRefresh();
    };
    const refreshFromRealtime = (event: Event) => {
      const detail = event instanceof CustomEvent
        ? (event.detail as UserNotificationsChangedDetail | null)
        : null;
      if (!isTaskJournalRealtimeChange(detail)) {
        return;
      }

      scheduleRealtimeRefresh();
    };

    window.addEventListener(TASK_JOURNAL_EVENT, refreshFromTaskJournalChange);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, refreshFromRealtime);
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleRealtimeRefresh);
    return () => {
      disposed = true;
      const scope = automationReadScopeRef.current;
      if (!scope.isRouteTaskPage || scope.currentUserId !== currentUserId) controller?.abort();
      if (realtimeRefreshTimer !== null) {
        window.clearTimeout(realtimeRefreshTimer);
      }
      window.removeEventListener(TASK_JOURNAL_EVENT, refreshFromTaskJournalChange);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, refreshFromRealtime);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleRealtimeRefresh);
    };
  }, [automationStateFilter, currentUserId, debouncedAutomationSearch, isRouteTaskPage, loadAutomationCandidates, markAutomationCandidatesRefreshed, taskSettings]);

  useEffect(() => {
    if (isRouteTaskPage) return;
    const nextStateChangeAt = automationSummary.nextStateChangeAt;
    if (!nextStateChangeAt) {
      return;
    }

    const targetTime = Date.parse(nextStateChangeAt);
    if (!Number.isFinite(targetTime)) {
      return;
    }

    let timeoutId: number | null = null;
    const scheduleRefresh = () => {
      const remaining = targetTime - Date.now() + AUTOMATION_STATE_REFRESH_GRACE_MS;
      if (remaining <= 0) {
        requestAutomationCandidatesReload(true);
        return;
      }

      timeoutId = window.setTimeout(scheduleRefresh, Math.min(remaining, MAX_BROWSER_TIMEOUT_MS));
    };

    scheduleRefresh();
    return () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [automationSummary.nextStateChangeAt, isRouteTaskPage, requestAutomationCandidatesReload]);

  useEffect(() => {
    if (isRouteTaskPage || embedded || underControlOnly || isApprovalsMode || !canCreateTasks || !canViewCases || !taskSettings.caseInactivityAutomationEnabled) {
      return;
    }

    const refreshStaleQueue = () => {
      if (document.visibilityState !== 'visible' || automationPageLoading || !automationCandidatesInitializedRef.current) {
        return;
      }

      const latestRefreshAt = Math.max(
        automationLastRefreshedAtRef.current,
        automationRefreshRequestedAtRef.current,
      );
      if (latestRefreshAt > 0 && Date.now() - latestRefreshAt < AUTOMATION_VISIBILITY_REFRESH_MIN_AGE_MS) {
        return;
      }

      requestAutomationCandidatesReload(automationCandidates.length > 0);
    };

    document.addEventListener('visibilitychange', refreshStaleQueue);
    return () => document.removeEventListener('visibilitychange', refreshStaleQueue);
  }, [
    automationCandidates.length,
    automationPageLoading,
    canCreateTasks,
    canViewCases,
    embedded,
    isApprovalsMode,
    isRouteTaskPage,
    requestAutomationCandidatesReload,
    taskSettings.caseInactivityAutomationEnabled,
    underControlOnly,
  ]);

  const assigneeById = useMemo(() => {
    const byId = new Map<number, TaskJournalAssignee>();
    assignees.forEach((assignee) => byId.set(assignee.id, assignee));
    return byId;
  }, [assignees]);

  const assigneeOptions = useMemo(() => Array.from(assigneeById.values()), [assigneeById]);
  const assigneeFilterOptions = useMemo(() => labelCalendarEmployees(assigneeOptions, person => person.id), [assigneeOptions]);

  const filterCounterpartyOptions = useMemo(() => clients
    .filter((client) => client?.id && client?.name)
    .map((client) => ({ value: `client:${client.id}`, label: client.name }))
    .concat(legalEntities
      .filter((entity) => entity?.id && getLegalEntityDisplayName(entity))
      .map((entity) => ({ value: `legal:${entity.id}`, label: getLegalEntityDisplayName(entity) })))
    .sort((left, right) => left.label.localeCompare(right.label, 'ru')), [clients, legalEntities]);

  const caseFilterOptions = useMemo(() => {
    if (counterpartyFilter === 'all' || !canViewCases || filterClientCasesLoading || filterCasesError) {
      return [];
    }

    return filterClientCases
      .filter((clientCase) => selectedFilterClientId
        ? clientCase.clientId === selectedFilterClientId
        : Boolean(selectedFilterLegalEntityId) && clientCase.legalEntityId === selectedFilterLegalEntityId)
      .map((clientCase) => ({ id: clientCase.id, label: clientCase.title }))
      .sort((left, right) => left.label.localeCompare(right.label, 'ru'));
  }, [canViewCases, counterpartyFilter, filterClientCases, filterClientCasesLoading, filterCasesError, selectedFilterClientId, selectedFilterLegalEntityId]);

  const selectedFilterCounterparty = useMemo(
    () => filterCounterpartyOptions.find((counterparty) => counterparty.value === counterpartyFilter) ?? null,
    [counterpartyFilter, filterCounterpartyOptions],
  );

  const activeFilterLabels = [
    activeQuickFilter !== 'all' ? QUICK_FILTER_OPTIONS.find((option) => option.value === activeQuickFilter)?.label : null,
    metricFilter !== 'none' ? ({ active: 'Активные задачи', overdue: 'Просроченные задачи', today: 'Задачи на сегодня', highPriority: 'Высокий приоритет' }[metricFilter]) : null,
    search.trim() ? `Поиск: ${search.trim()}` : null,
    !billingCategoryStatus && statusFilter !== 'all' ? `Статус: ${statusFilter === 'active' ? 'Активные без закрытых' : statusFilter === 'overdue' ? 'Просроченные' : STATUS_OPTIONS.find((option) => option.value === statusFilter)?.label ?? statusFilter}` : null,
    counterpartyFilter !== 'all' ? `Контрагент: ${selectedFilterCounterparty?.label ?? 'выбран'}` : null,
    caseFilter !== 'all' ? `Дело: ${caseFilterOptions.find((option) => String(option.id) === caseFilter)?.label ?? 'выбрано'}` : null,
    assigneeFilter !== 'all' ? `Исполнитель: ${assigneeOptions.find((option) => String(option.id) === assigneeFilter)?.name ?? 'выбран'}` : null,
    typeFilter !== 'all' ? `Тип: ${TYPE_OPTIONS.find((option) => option.value === typeFilter)?.label ?? typeFilter}` : null,
    priorityFilter !== 'all' ? `Приоритет: ${getPriorityLabel(priorityFilter)}` : null,
    dateFromFilter ? `Дата с: ${dateFromFilter}` : null,
    dateToFilter ? `Дата по: ${dateToFilter}` : null,
    !dateFromFilter && !dateToFilter && metricFilter === 'none' && periodMode !== 'all' && (viewMode === 'list' || viewMode === 'board')
      ? `Период: ${{ day: 'День', week: 'Неделя', month: 'Месяц' }[periodMode]}` : null,
    selectedBillingCategory ? `Оплата: ${{ unbilled: 'Без счёта', fixed: 'Фиксированный договор', internal: 'Неоплачиваемые', invoiced: 'Включены в счёт', legacy: 'Классификация не указана' }[selectedBillingCategory]}` : null,
  ].filter(isKeyword);

  const counterpartySearchOptions = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase('ru');
    if (normalizedSearch.length < 2) {
      return [];
    }

    return filterCounterpartyOptions
      .filter((counterparty) => counterparty.label.toLocaleLowerCase('ru').includes(normalizedSearch))
      .slice(0, 8);
  }, [filterCounterpartyOptions, search]);

  useEffect(() => {
    if (isRouteTaskPage || !canViewCases || filterCasesError || caseFilter === 'all' || counterpartyFilter === 'all' || filterClientCasesLoading) {
      return;
    }

    if (!filterClientCases.some((clientCase) => clientCase.id === Number(caseFilter))) {
      setCaseFilter('all');
    }
  }, [caseFilter, counterpartyFilter, filterClientCases, filterClientCasesLoading, canViewCases, isRouteTaskPage, filterCasesError]);

  const visibleTaskCalendarUserIds = useMemo(() => {
    if (isAdminUser || taskCalendarViewScope === 'all') {
      return null;
    }

    const visibleUserIds = new Set<number>();
    if (currentUserId) {
      visibleUserIds.add(currentUserId);
    }

    if (taskCalendarViewScope === 'department') {
      assigneeOptions
        .filter((assignee) => isAssigneeInDepartment(assignee, user?.departmentId, user?.department))
        .forEach((assignee) => visibleUserIds.add(assignee.id));
    } else if (taskCalendarViewScope === 'specific') {
      calendarVisibleUserIds.forEach((userId) => visibleUserIds.add(userId));
    }

    return visibleUserIds;
  }, [assigneeOptions, calendarVisibleUserIds, currentUserId, isAdminUser, taskCalendarViewScope, user?.department, user?.departmentId]);

  const calendarSelectionNeedsDirectory = isAdminUser && !offlineCalendarSnapshot
    && !calendarSelection.all && (viewMode === 'calendar' || viewMode === 'timeline');
  const calendarSelectionUnavailable = calendarSelectionNeedsDirectory
    && (assigneeSnapshot.loading || Boolean(assigneeSnapshot.error));
  const selectedCalendarUserIds = useMemo(() => {
    if (!calendarSelectionNeedsDirectory) return null;
    if (calendarSelectionUnavailable) return [];
    const selected = resolveCalendarSelection(calendarSelection, assigneeOptions);
    return assigneeFilter !== 'all' && /^\d+$/.test(assigneeFilter)
      ? selected.filter((id) => id === Number(assigneeFilter))
      : selected;
  }, [assigneeFilter, assigneeOptions, calendarSelection, calendarSelectionNeedsDirectory, calendarSelectionUnavailable]);
  const selectedCalendarUserSet = useMemo(() => selectedCalendarUserIds === null ? null : new Set(selectedCalendarUserIds), [selectedCalendarUserIds]);
  const calendarSelectionEmpty = selectedCalendarUserIds !== null && selectedCalendarUserIds.length === 0;

  // A shared task stays on the calendar. Only its per-person totals are restricted.
  const workloadUserIds = useMemo(() => {
    // Offline snapshots have no directory to resolve roles or departments.
    const selected = isAdminUser && offlineCalendarSnapshot && !calendarSelection.all
      ? new Set(calendarSelection.userIds) : selectedCalendarUserSet;
    const visible = visibleTaskCalendarUserIds;
    if (assigneeFilter !== 'all') {
      const id = Number(assigneeFilter);
      return new Set((!selected || selected.has(id)) && (!visible || visible.has(id)) ? [id] : []);
    }
    if (!selected || !visible) return selected ?? visible;
    return new Set([...selected].filter(id => visible.has(id)));
  }, [assigneeFilter, calendarSelection, isAdminUser, offlineCalendarSnapshot, selectedCalendarUserSet, visibleTaskCalendarUserIds]);

  const selectedAssigneeTimeZoneId = useMemo(() => {
    const selectedUserId = assigneeFilter !== 'all' && /^\d+$/.test(assigneeFilter)
      ? Number(assigneeFilter)
      : selectedCalendarUserIds?.length === 1 ? selectedCalendarUserIds[0] : null;
    if (!canViewEmployeeTaskCalendars || !selectedUserId) return null;

    const assigneeId = selectedUserId;
    if (visibleTaskCalendarUserIds && !visibleTaskCalendarUserIds.has(assigneeId)) {
      return null;
    }

    return assigneeById.get(assigneeId)?.timeZoneId ?? null;
  }, [assigneeById, assigneeFilter, canViewEmployeeTaskCalendars, selectedCalendarUserIds, visibleTaskCalendarUserIds]);
  const effectiveTaskJournalTimeZoneId = normalizeUserTimeZoneId(selectedAssigneeTimeZoneId ?? currentTimeZoneId);
  setActiveTaskJournalTimeZoneId(effectiveTaskJournalTimeZoneId);

  const calendarResponsibleUserId = useMemo(() => {
    if (canViewEmployeeTaskCalendars && assigneeFilter !== 'all' && /^\d+$/.test(assigneeFilter)) {
      const assigneeId = Number(assigneeFilter);
      return visibleTaskCalendarUserIds && !visibleTaskCalendarUserIds.has(assigneeId)
        ? currentUserId
        : assigneeId;
    }

    if (visibleTaskCalendarUserIds && currentUserId) {
      return currentUserId;
    }

    return null;
  }, [assigneeFilter, canViewEmployeeTaskCalendars, currentUserId, visibleTaskCalendarUserIds]);

  useEffect(() => {
    setActiveTaskJournalTimeZoneId(effectiveTaskJournalTimeZoneId);
  }, [effectiveTaskJournalTimeZoneId]);

  useEffect(() => {
    const previousTimeZoneId = previousCalendarTimeZoneRef.current;
    if (previousTimeZoneId === effectiveTaskJournalTimeZoneId) {
      return;
    }

    const previousTodayKey = toTimeZoneDateKey(new Date(), previousTimeZoneId);
    const nextToday = getCurrentCalendarDate();
    setCalendarAnchorDate((current) => (toLocalDateKey(current) === previousTodayKey ? nextToday : current));
    setCalendarSelectedDate((current) => (toLocalDateKey(current) === previousTodayKey ? nextToday : current));
    previousCalendarTimeZoneRef.current = effectiveTaskJournalTimeZoneId;
  }, [effectiveTaskJournalTimeZoneId]);

  const visibleCalendarRange = useMemo(() => isTaskCalendarView
    ? calendarVisibleRange(calendarAnchorDate, viewMode === 'timeline' ? 'timeline' : periodMode, effectiveTaskJournalTimeZoneId)
    : null, [calendarAnchorDate, effectiveTaskJournalTimeZoneId, isTaskCalendarView, periodMode, viewMode]);
  const calendarTodayKey = toTimeZoneDateKey(new Date(), effectiveTaskJournalTimeZoneId);
  const calendarExportDates = useMemo(() => {
    if (!visibleCalendarRange) return null;
    const manual = getTaskDateRangeBounds(dateFromFilter, dateToFilter, effectiveTaskJournalTimeZoneId);
    const from = Math.max(Date.parse(visibleCalendarRange.from), manual.from?.getTime() ?? -Infinity);
    const to = Math.min(Date.parse(visibleCalendarRange.to), manual.to?.getTime() ?? Infinity);
    const today = calendarVisibleRange(dateKeyToCalendarDate(calendarTodayKey), 'day', effectiveTaskJournalTimeZoneId);
    return {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      todayFrom: today.from,
      todayTo: new Date(Date.parse(today.to) + 1).toISOString(),
      empty: from > to,
    };
  }, [calendarTodayKey, dateFromFilter, dateToFilter, effectiveTaskJournalTimeZoneId, visibleCalendarRange]);
  const taskExportParams = {
    search: isTaskCalendarView ? search.trim() || undefined : listFilterParams.search,
    status: listFilterParams.status,
    type: listFilterParams.type,
    priority: listFilterParams.priority,
    underControl: listFilterParams.underControl,
    assigneeUserId: listFilterParams.assigneeUserId,
    assigneeUserIds: selectedCalendarUserIds ?? undefined,
    authorUserId: listFilterParams.authorUserId,
    participantRole: listFilterParams.participantRole,
    approvalScope: listFilterParams.approvalScope,
    metric: listFilterParams.metric,
    billingStatus: listFilterParams.billingStatus,
    untriaged: listFilterParams.untriaged,
    clientCaseId: listFilterParams.clientCaseId,
    clientId: listFilterParams.clientId,
    legalEntityId: listFilterParams.legalEntityId,
    from: calendarExportDates?.from ?? listFilterParams.from,
    to: calendarExportDates?.to ?? listFilterParams.to,
    todayFrom: calendarExportDates?.todayFrom ?? listFilterParams.todayFrom,
    todayTo: calendarExportDates?.todayTo ?? listFilterParams.todayTo,
    calendarView: shouldUseCalendarVisibility || undefined,
  };

  const { capture: captureCaseCalendar, scope: caseCalendarScope } = useDocumentDeliveryOwner(JSON.stringify([
    caseReferenceScope, permissions.calendar, calendarSelectionOwnerKey, selectedCalendarUserIds,
    calendarResponsibleUserId, calendarAnchorDate, effectiveTaskJournalTimeZoneId, caseFilter, periodMode, viewMode,
  ]));
  const { begin: beginCalendarMove, kind: movingTaskKey, scope: calendarMoveScope } = useDocumentDeliveryOwner(JSON.stringify([
    caseCalendarScope, permissions.tasks, taskSettingsReady, taskSettings.restrictExecutorEditing,
    taskSettings.restrictExecutorDeadlineChanges, taskSettings.executorDeadlineRestrictionApplies,
    taskSettings.canDirectlyMoveSelfAssignedDeadline, taskSettings.canDirectlyMoveOtherAuthorDeadline,
    taskSettings.allowExecutorDeadlineChangeRequests, calendarConflictPolicy, shouldUseCalendarVisibility,
    Boolean(offlineCalendarSnapshot), listFilterKey, routeTaskId,
  ]));
  const calendarMovingTaskId = movingTaskKey === null ? null : Number(movingTaskKey);
  const { capture: captureCardSave } = useDocumentDeliveryOwner(JSON.stringify([
    calendarMoveScope, modal?.mode, modal?.task?.id, modal?.task?.updatedAt, isAdminUser,
  ]));
  useLayoutEffect(() => () => { calendarMoveRead.current?.abort(); }, [calendarMoveScope, tasks]);
  const { capture: captureTaskCalendarExport } = useDocumentDeliveryOwner(JSON.stringify([
    caseReferenceScope, permissions.tasks, permissions.calendar, canExportTasks,
    calendarSelectionOwnerKey, selectedCalendarUserIds, assigneeFilter,
    contextFilter?.clientId, contextFilter?.legalEntityId, caseFilter, viewMode, icsReminderPreset,
    taskExportParams, effectiveTaskJournalTimeZoneId,
  ]));
  const { capture: captureCaseCalendarExport, scope: caseCalendarExportScope } = useDocumentDeliveryOwner(JSON.stringify([
    caseCalendarScope, canExportCases, icsReminderPreset,
  ]));
  useEffect(() => { setCaseCalendarExporting(false); }, [caseCalendarExportScope]);
  const visibleCaseCalendarEvents = caseCalendarResultScope === caseCalendarScope ? caseCalendarEvents : [];
  const visibleCaseCalendarSummary = caseCalendarResultScope === caseCalendarScope ? caseCalendarSummary : null;

  const refreshCaseCalendarEvents = useCallback(async () => {
    const owner = captureCaseCalendar();
    if (!owner) return;
    const requestId = ++caseCalendarRequestRef.current;
    const isCurrent = () => owner.isCurrent() && requestId === caseCalendarRequestRef.current;
    if (viewMode !== 'calendar' && viewMode !== 'timeline') {
      return;
    }

    if (!canViewCases || calendarSelectionEmpty) {
      setCaseCalendarEvents([]);
      setCaseCalendarSummary(null);
      setCaseCalendarLoading(false);
      return;
    }

    const range = getCaseCalendarRange(calendarAnchorDate, viewMode === 'timeline' ? 'week' : periodMode);
    const responsibleUserId = calendarResponsibleUserId ?? undefined;
    const params = {
      from: visibleCalendarRange ? toTimeZoneDateKey(visibleCalendarRange.from, effectiveTaskJournalTimeZoneId) : toLocalDateKey(range.from),
      to: visibleCalendarRange ? toTimeZoneDateKey(visibleCalendarRange.to, effectiveTaskJournalTimeZoneId) : toLocalDateKey(range.to),
      clientCaseId: caseFilter !== 'all' ? Number(caseFilter) : undefined,
      responsibleUserId,
      responsibleUserIds: selectedCalendarUserIds ?? undefined,
      timeZoneId: effectiveTaskJournalTimeZoneId,
      includeTasks: false,
    };
    setCaseCalendarLoading(true);
    try {
      const [events, summary] = await Promise.all([
        apiService.getCaseCalendarEvents(params),
        apiService.getCaseCalendarSummary(params),
      ]);
      if (!isCurrent()) return;
      setCaseCalendarResultScope(caseCalendarScope);
      setCaseCalendarEvents(events.filter((event) => event.kind !== 'task'));
      setCaseCalendarSummary(summary);
    } catch {
      if (!isCurrent()) return;
      setCaseCalendarResultScope(caseCalendarScope);
      setCaseCalendarEvents([]);
      setCaseCalendarSummary(null);
      toast.error('Не удалось загрузить сроки и судебные события.', 'Календарь дел');
    } finally {
      if (isCurrent()) setCaseCalendarLoading(false);
    }
  }, [calendarAnchorDate, calendarResponsibleUserId, calendarSelectionEmpty, canViewCases, captureCaseCalendar, caseCalendarScope, caseFilter, effectiveTaskJournalTimeZoneId, periodMode, selectedCalendarUserIds, toast, viewMode, visibleCalendarRange]);

  const buildCaseCalendarParams = useCallback(() => {
    const range = getCaseCalendarRange(calendarAnchorDate, viewMode === 'timeline' ? 'week' : periodMode);
    const responsibleUserId = calendarResponsibleUserId ?? undefined;

    return {
      from: visibleCalendarRange ? toTimeZoneDateKey(visibleCalendarRange.from, effectiveTaskJournalTimeZoneId) : toLocalDateKey(range.from),
      to: visibleCalendarRange ? toTimeZoneDateKey(visibleCalendarRange.to, effectiveTaskJournalTimeZoneId) : toLocalDateKey(range.to),
      clientCaseId: caseFilter !== 'all' ? Number(caseFilter) : undefined,
      responsibleUserId,
      responsibleUserIds: selectedCalendarUserIds ?? undefined,
      timeZoneId: effectiveTaskJournalTimeZoneId,
      includeTasks: false,
    };
  }, [calendarAnchorDate, calendarResponsibleUserId, caseFilter, effectiveTaskJournalTimeZoneId, periodMode, selectedCalendarUserIds, viewMode, visibleCalendarRange]);

  useEffect(() => {
    void refreshCaseCalendarEvents();
  }, [refreshCaseCalendarEvents]);

  const createAutomationTask = useCallback(async (candidate: TaskJournalCaseAutomationCandidate) => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Автоконтроль дел');
      return;
    }

    setCreatingAutomationCaseId(candidate.clientCaseId);
    try {
      const created = await apiService.createTaskJournalCaseAutomationTask(candidate.clientCaseId);
      setAutomationCandidates((current) => current.filter((item) => item.clientCaseId !== candidate.clientCaseId));
      setAutomationSummary((current) => removeCreatedAutomationCandidates(current, 1, candidate.isEscalated ? 1 : 0));
      toast.success('Контрольная задача создана.', 'Автоконтроль дел');
      await refreshTasks();
      openTaskEditor(created, { syncRoute: true });
      emitTaskChange();
    } catch (error) {
      if (isHttpErrorStatus(error, 409)) {
        setAutomationCandidates((current) => current.filter((item) => item.clientCaseId !== candidate.clientCaseId));
        requestAutomationCandidatesReload(true);
        toast.info(
          `${extractDisplayErrorMessage(error, 'Состояние дела уже изменилось.')} Очередь обновляется.`,
          'Автоконтроль дел',
        );
      } else {
        toast.error(extractDisplayErrorMessage(error, 'Не удалось создать контрольную задачу.'), 'Автоконтроль дел');
      }
    } finally {
      setCreatingAutomationCaseId(null);
    }
  }, [canCreateTasks, emitTaskChange, openTaskEditor, refreshTasks, requestAutomationCandidatesReload, toast]);

  const openTaskCreateForAutomationCandidate = useCallback((candidate: TaskJournalCaseAutomationCandidate) => {
    openTaskCreateFromTemplate({
      isInternal: false,
      clientId: candidate.clientId ?? null,
      legalEntityId: candidate.legalEntityId ?? null,
      clientCaseId: candidate.clientCaseId,
      objectName: [getAutomationCandidateOwnerName(candidate), candidate.clientCaseTitle]
        .filter(Boolean)
        .join(' - '),
      title: candidate.suggestedTitle,
      description: candidate.suggestedDescription,
      dueAt: candidate.suggestedDueAt,
      type: 'control',
      priority: candidate.suggestedPriority ?? 'normal',
      status: 'new',
      plannedDurationMinutes: 60,
      ...(candidate.suggestedAssigneeUserId
        ? {
          assigneeUserId: candidate.suggestedAssigneeUserId,
          assigneeName: candidate.suggestedAssigneeName?.trim() || '',
        }
        : {}),
    }, { autoLoadBilling: true });
  }, [openTaskCreateFromTemplate]);

  const changeAutomationStateFilter = useCallback((state: AutomationCandidateStateFilter) => {
    if (automationStateFilter === state) {
      return;
    }

    setAutomationCandidates([]);
    automationRetryPreserveCandidatesRef.current = false;
    setAutomationLoadError(null);
    setAutomationSummaryLoadError(null);
    automationLoadMoreRequestRef.current += 1;
    setAutomationPageLoading(true);
    setAutomationLoadingMore(false);
    setAutomationStateFilter(state);
  }, [automationStateFilter]);

  const changeAutomationSearch = useCallback((value: string) => {
    const normalizedValue = value.slice(0, 120);
    if (normalizedValue === automationSearch) {
      return;
    }

    setAutomationSearch(normalizedValue);
    setAutomationCandidates([]);
    automationRetryPreserveCandidatesRef.current = false;
    setAutomationLoadError(null);
    setAutomationSummaryLoadError(null);
    automationLoadMoreRequestRef.current += 1;
    setAutomationPageLoading(true);
    setAutomationLoadingMore(false);
  }, [automationSearch]);

  const retryAutomationCandidates = useCallback(() => {
    requestAutomationCandidatesReload(automationCandidates.length > 0);
  }, [automationCandidates.length, requestAutomationCandidatesReload]);

  const loadMoreAutomationCandidates = useCallback(async () => {
    const stateTotal = getAutomationCandidateStateCount(automationSummary, automationStateFilter);
    if (automationPageLoading || automationLoadingMore || automationCandidates.length >= stateTotal) {
      return;
    }

    const requestId = automationLoadMoreRequestRef.current + 1;
    automationLoadMoreRequestRef.current = requestId;
    setAutomationLoadingMore(true);
    try {
      const nextItems = await apiService.getTaskJournalCaseAutomationCandidates({
        inactiveDays: taskSettings.caseInactivityDays,
        limit: 100,
        offset: automationCandidates.length,
        escalationDays: taskSettings.caseInactivityEscalationDays,
        includeWaiting: true,
        automationState: automationStateFilter,
        search: debouncedAutomationSearch.trim() || undefined,
      });
      if (automationLoadMoreRequestRef.current === requestId) {
        setAutomationCandidates((current) => {
          const existingIds = new Set(current.map((item) => item.clientCaseId));
          return current.concat(nextItems.filter((item) => !existingIds.has(item.clientCaseId)));
        });
      }
    } catch (error) {
      if (automationLoadMoreRequestRef.current === requestId) {
        toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить следующую часть очереди.'), 'Автоконтроль дел');
      }
    } finally {
      if (automationLoadMoreRequestRef.current === requestId) {
        setAutomationLoadingMore(false);
      }
    }
  }, [
    automationCandidates.length,
    automationLoadingMore,
    automationPageLoading,
    debouncedAutomationSearch,
    automationStateFilter,
    automationSummary,
    taskSettings.caseInactivityDays,
    taskSettings.caseInactivityEscalationDays,
    toast,
  ]);

  const createAllAutomationTasks = useCallback(async () => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Автоконтроль дел');
      return;
    }

    const loadedReadyCount = automationCandidates
      .filter((candidate) => getAutomationCandidateState(candidate) === 'ready').length;
    const loadedCriticalCount = automationCandidates.filter((candidate) => candidate.isEscalated).length;
    const actionableCount = automationStateFilter === 'critical'
      ? Math.max(automationSummary.criticalCount ?? 0, loadedCriticalCount)
      : automationStateFilter === 'waiting' || automationStateFilter === 'paused'
        ? 0
        : Math.max(automationSummary.readyCount, loadedReadyCount);
    if (actionableCount === 0) {
      return;
    }

    setCreatingAutomationAll(true);
    try {
      const normalizedSearch = debouncedAutomationSearch.trim();
      const result = await apiService.createTaskJournalCaseAutomationTasks({
        limit: Math.min(actionableCount, 100),
        ...(normalizedSearch ? { search: normalizedSearch } : {}),
        ...(automationStateFilter === 'critical' ? { automationState: 'critical' as const } : {}),
      });
      const createdCaseIds = new Set(result.createdTasks.map((task) => task.clientCaseId).filter((id): id is number => Boolean(id)));
      const criticalCreatedCount = automationCandidates.filter((candidate) =>
        candidate.isEscalated && createdCaseIds.has(candidate.clientCaseId)).length;
      setAutomationCandidates((current) => current.filter((candidate) => !createdCaseIds.has(candidate.clientCaseId)));
      setAutomationSummary((current) => removeCreatedAutomationCandidates(
        current,
        result.createdTasks.length,
        criticalCreatedCount,
      ));
      if (result.createdTasks.length > 0) {
        const skippedText = result.skippedCount > 0
          ? ` Пропущено дел: ${result.skippedCount}.`
          : '';
        toast.success(`Создано контрольных задач: ${result.createdTasks.length}.${skippedText}`, 'Автоконтроль дел');
      } else if (result.skippedCount > 0) {
        toast.info(
          `Новые задачи не созданы. Пропущено дел: ${result.skippedCount} — их состояние или доступность изменились во время обработки.`,
          'Автоконтроль дел',
        );
      } else {
        toast.info('Подходящих дел для создания контрольных задач больше нет.', 'Автоконтроль дел');
      }
      await refreshTasks();
      if (result.createdTasks[0]) {
        openTaskEditor(result.createdTasks[0], { syncRoute: true });
      }
      emitTaskChange();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось создать контрольные задачи.'), 'Автоконтроль дел');
    } finally {
      setCreatingAutomationAll(false);
    }
  }, [
    automationCandidates,
    automationStateFilter,
    automationSummary.criticalCount,
    automationSummary.readyCount,
    canCreateTasks,
    debouncedAutomationSearch,
    emitTaskChange,
    openTaskEditor,
    refreshTasks,
    toast,
  ]);

  const counterpartyOptions = useMemo<LookupSelectOption[]>(
    () =>
      clients
        .filter((client) => client?.id && client?.name)
        .map((client) => ({
          value: `client:${client.id}`,
          label: client.name,
          description: [client.phone, client.email].filter(Boolean).join(' · ') || undefined,
          keywords: [String(client.id), client.name, client.phone, client.email, client.company].filter(isKeyword),
        }))
        .concat(legalEntities
          .filter((entity) => entity?.id && getLegalEntityDisplayName(entity))
          .map((entity) => {
            const name = getLegalEntityDisplayName(entity);
            const roleLabels = getLegalEntityRoleLabels(entity);
            return {
              value: `legal:${entity.id}`,
              label: name,
              description: ['Юрлицо', ...roleLabels, entity.inn ? `ИНН ${entity.inn}` : '', entity.kpp ? `КПП ${entity.kpp}` : '', entity.email].filter(Boolean).join(' · ') || undefined,
              keywords: [
                String(entity.id),
                name,
                entity.fullName,
                entity.inn,
                entity.kpp,
                entity.ogrn,
                entity.phone,
                entity.email,
                'юридическое лицо',
                'юрлицо',
                'контрагент',
                ...roleLabels,
              ].filter(isKeyword),
            };
          }))
        .sort((a, b) => a.label.localeCompare(b.label, 'ru')),
    [clients, legalEntities],
  );

  const dateRangeBounds = useMemo(() => getTaskDateRangeBounds(dateFromFilter, dateToFilter, effectiveTaskJournalTimeZoneId), [dateFromFilter, dateToFilter, effectiveTaskJournalTimeZoneId]);

  const scopeFilteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();

    return tasks.filter((task) => {
      const due = parseInstant(task.dueAt);
      const approvalScopeOk = !isApprovalsMode || isTaskInApprovalsScope(task, currentUserId, isAdminUser, Boolean(taskSettings.restrictExecutorDeadlineChanges));
      const quickOk = matchesQuickFilter(task, activeQuickFilter, currentUserId, currentUserName);
      const assigneeOk =
        assigneeFilter === 'all' ||
        String(task.assigneeUserId ?? task.assigneeName) === assigneeFilter ||
        hasAssigneeParticipant(task, assigneeFilter);
      const taskCounterpartyKey = task.clientId
        ? `client:${task.clientId}`
        : task.legalEntityId
          ? `legal:${task.legalEntityId}`
          : '';
      const counterpartyOk = counterpartyFilter === 'all' || taskCounterpartyKey === counterpartyFilter;
      const caseOk = caseFilter === 'all' || String(task.clientCaseId ?? '') === caseFilter;
      const typeOk = typeFilter === 'all' || task.type === typeFilter;
      const priorityOk = priorityFilter === 'all' || task.priority === priorityFilter;
      const dateOk =
        !Number.isNaN(due.getTime()) &&
        (!dateRangeBounds.from || due >= dateRangeBounds.from) &&
        (!dateRangeBounds.to || due <= dateRangeBounds.to);
      const searchOk = !q || [
        task.objectName,
        task.clientName ?? '',
        task.legalEntityName ?? '',
        task.clientCaseTitle ?? '',
        task.title,
      ].some((value) => value.toLowerCase().includes(q));

      const calendarSelectionOk = !selectedCalendarUserSet
        || (task.assigneeUserId != null && selectedCalendarUserSet.has(task.assigneeUserId))
        || getTaskParticipants(task, 'assignee').some((participant) => participant.userId != null && selectedCalendarUserSet.has(participant.userId));
      return approvalScopeOk && quickOk && assigneeOk && counterpartyOk && caseOk && typeOk && priorityOk && dateOk && searchOk && calendarSelectionOk;
    });
  }, [activeQuickFilter, assigneeFilter, caseFilter, counterpartyFilter, currentUserId, currentUserName, dateRangeBounds, isAdminUser, isApprovalsMode, priorityFilter, search, selectedCalendarUserSet, taskSettings.restrictExecutorDeadlineChanges, tasks, typeFilter]);

  const statusAndPeriodFilteredTasks = useMemo(() => {
    const nowDate = getCurrentCalendarDate();
    const { periodStart, periodEnd } = getTaskPeriodBounds(nowDate, periodMode);
    const hasManualDateRange = Boolean(dateFromFilter || dateToFilter);
    const shouldApplyPeriodFilter = metricFilter === 'none' && !hasManualDateRange && periodMode !== 'all';

    const nextTasks = scopeFilteredTasks
      .filter((task) => {
        const due = parseInstant(task.dueAt);
        const statusOk = keepsCompletedInCalendar && effectiveStatusFilter === 'active'
          ? true
          : matchesStatusFilter(task, effectiveStatusFilter);
        const periodOk = !shouldApplyPeriodFilter
          ? true
          : viewMode === 'list'
            ? due >= periodStart && due <= periodEnd
            : viewMode === 'board'
              ? due < periodStart || (due >= periodStart && due <= periodEnd)
              : true;

        return statusOk && periodOk;
      });

    return viewMode === 'list'
      ? nextTasks
      : nextTasks.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  }, [dateFromFilter, dateToFilter, effectiveStatusFilter, keepsCompletedInCalendar, metricFilter, periodMode, scopeFilteredTasks, viewMode]);

  const filteredTasks = useMemo(() => {
    const nowDate = dateKeyToCalendarDate(calendarTodayKey);
    return statusAndPeriodFilteredTasks.filter((task) => matchesMetricFilter(task, metricFilter, nowDate));
  }, [calendarTodayKey, metricFilter, statusAndPeriodFilteredTasks]);

  const pendingDeadlineChangeDecision = useMemo<Exclude<DeadlineChangeDecisionPromptState, null> | null>(() => {
    if (!isApprovalsMode) {
      return null;
    }

    for (const task of tasks) {
      const request = getPendingDeadlineChangeRequests(task)
        .find((item) =>
          !processedDeadlineChangeRequestIdsRef.current.has(item.id) &&
          (forcedDecisionSnoozes.values[getForcedTaskDeadlineChangeSnoozeKey(task.id, item.id)] ?? 0) <= Date.now() &&
          canReviewDeadlineRequest(task, item, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges));
      if (request) {
        return { task, request };
      }
    }

    return null;
  }, [currentUserId, forcedDecisionSnoozes, isAdminUser, isApprovalsMode, taskSettings.restrictExecutorDeadlineChanges, tasks]);

  const dismissUnavailableDeadlineChangePrompt = useCallback(async (taskId: number, requestId: number) => {
    processedDeadlineChangeRequestIdsRef.current.add(requestId);
    setForcedDecisionSnoozeRevision((value) => value + 1);
    setDeadlineChangeDecisionPrompt((current) => (
      current?.task.id === taskId && current.request.id === requestId ? null : current
    ));
    setDeadlineChangeDecisionDueAt('');
    setDeadlineChangeDecisionComment('');
    setDeadlineChangeDecisionError(null);
    setDeadlineChangeDecisionSaving(null);
    toast.info(
      'Задача уже удалена или больше недоступна. Запрос переноса срока закрыт и больше не будет показываться.',
      'Согласования',
    );
    await refreshTasks();
  }, [refreshTasks, toast]);

  const pendingApprovalDecision = useMemo<Exclude<ApprovalDecisionPromptState, null> | null>(() => {
    if (!isApprovalsMode) {
      return null;
    }

    for (const task of tasks) {
      if (task.status !== 'onApproval' && task.status !== 'overdueApproval') {
        continue;
      }

      if ((forcedDecisionSnoozes.values[getForcedTaskApprovalSnoozeKey(task.id)] ?? 0) > Date.now()) {
        continue;
      }

      const participant = getReviewableApprovalParticipant(task, currentUserId);
      if (participant) return { task, participant };
    }

    return null;
  }, [currentUserId, forcedDecisionSnoozes, isApprovalsMode, tasks]);

  useEffect(() => {
    if (deadlineChangeDecisionPrompt) {
      // Routed cards load their own request history. The previous page can contain a stale reviewer.
      if (isRouteTaskPage) return;
      const latestTask = tasks.find((task) => task.id === deadlineChangeDecisionPrompt.task.id);
      // A card reads requests separately after opening. Only a refreshed list can supersede that snapshot.
      const latestRequest = latestTask === deadlineChangeDecisionPrompt.task
        ? deadlineChangeDecisionPrompt.request
        : latestTask?.activeDeadlineChangeRequests?.find((item) => item.id === deadlineChangeDecisionPrompt.request.id);
      // A routed card can be outside the current page. Only invalidate it on a confirmed change.
      if (!isApprovalsMode && (!latestTask || (!latestRequest && !deadlineChangeDecisionPrompt.task.activeDeadlineChangeRequests?.length))) return;
      if (!latestTask || !latestRequest || !canReviewDeadlineRequest(latestTask, latestRequest, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges)) {
        setDeadlineChangeDecisionPrompt(null);
        setDeadlineChangeDecisionDueAt('');
        setDeadlineChangeDecisionComment('');
        setDeadlineChangeDecisionError(null);
      } else if (latestTask.dueAt !== deadlineChangeDecisionPrompt.task.dueAt
        || latestRequest.currentDueAt !== deadlineChangeDecisionPrompt.request.currentDueAt
        || latestRequest.actualDueAt !== deadlineChangeDecisionPrompt.request.actualDueAt
        || latestRequest.requiresIndependentReviewer !== deadlineChangeDecisionPrompt.request.requiresIndependentReviewer
        || latestRequest.deadlineRestrictionAppliesToRequester !== deadlineChangeDecisionPrompt.request.deadlineRestrictionAppliesToRequester) {
        setDeadlineChangeDecisionPrompt({ task: latestTask, request: latestRequest });
      }
      return;
    }
    if (!isApprovalsMode) return;

    if (!pendingDeadlineChangeDecision || modal || completionPromptTask || deadlineChangeDecisionSaving || approvalDecisionPrompt || approvalDecisionSaving) {
      return;
    }

    setDeadlineChangeDecisionPrompt(pendingDeadlineChangeDecision);
    setDeadlineChangeDecisionDueAt(toLocalInputValue(pendingDeadlineChangeDecision.request.requestedDueAt));
    setDeadlineChangeDecisionComment('');
    setDeadlineChangeDecisionError(null);
  }, [
    completionPromptTask,
    deadlineChangeDecisionPrompt,
    deadlineChangeDecisionSaving,
    currentUserId,
    isAdminUser,
    taskSettings.restrictExecutorDeadlineChanges,
    isApprovalsMode,
    isRouteTaskPage,
    modal,
    pendingDeadlineChangeDecision,
    approvalDecisionPrompt,
    approvalDecisionSaving,
    tasks,
  ]);

  useEffect(() => {
    if (!deadlineChangeDecisionPrompt) {
      return;
    }

    const { task, request } = deadlineChangeDecisionPrompt;
    let cancelled = false;
    let dismissing = false;

    const verifyTaskStillExists = async () => {
      try {
        await apiService.getTaskJournalItem(task.id);
      } catch (error) {
        if (!cancelled && !dismissing && isHttpErrorStatus(error, 404)) {
          dismissing = true;
          await dismissUnavailableDeadlineChangePrompt(task.id, request.id);
        }
      }
    };

    void verifyTaskStillExists();
    const intervalId = window.setInterval(() => void verifyTaskStillExists(), 15_000);
    const handleWindowFocus = () => void verifyTaskStillExists();
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [deadlineChangeDecisionPrompt, dismissUnavailableDeadlineChangePrompt]);

  useEffect(() => {
    if (!isApprovalsMode) {
      return;
    }

    if (approvalDecisionPrompt) {
      const stillPending = tasks.some((task) => {
        if (task.id !== approvalDecisionPrompt.task.id || (task.status !== 'onApproval' && task.status !== 'overdueApproval')) {
          return false;
        }
        const participant = getReviewableApprovalParticipant(task, currentUserId);
        return Boolean(participant && participant.id === approvalDecisionPrompt.participant.id);
      });
      if (!stillPending) {
        setApprovalDecisionPrompt(null);
        setApprovalDecisionRevisionText('');
        setApprovalDecisionRevisionDueAt('');
        setApprovalDecisionError(null);
      }
      return;
    }

    if (
      !pendingApprovalDecision
      || pendingDeadlineChangeDecision
      || modal
      || completionPromptTask
      || deadlineChangeDecisionPrompt
      || deadlineChangeDecisionSaving
      || approvalDecisionSaving
    ) {
      return;
    }

    setApprovalDecisionPrompt(pendingApprovalDecision);
    setApprovalDecisionRevisionText('');
    setApprovalDecisionRevisionDueAt('');
    setApprovalDecisionError(null);
  }, [
    approvalDecisionPrompt,
    approvalDecisionSaving,
    completionPromptTask,
    currentUserId,
    deadlineChangeDecisionPrompt,
    deadlineChangeDecisionSaving,
    isAdminUser,
    isApprovalsMode,
    modal,
    pendingDeadlineChangeDecision,
    pendingApprovalDecision,
    tasks,
  ]);

  const calendarTasks = useMemo(
    () => {
      const scopeLimitedTasks = !visibleTaskCalendarUserIds
        ? filteredTasks
        : filteredTasks.filter((task) => taskTouchesCalendarUsers(task, visibleTaskCalendarUserIds, currentUserId, currentUserName));

      return completedTaskCalendarAction === 'hide'
        ? scopeLimitedTasks.filter((task) => isTaskJournalActive(task.status))
        : scopeLimitedTasks;
    },
    [completedTaskCalendarAction, currentUserId, currentUserName, filteredTasks, visibleTaskCalendarUserIds],
  );

  const [moveDraft, setMoveDraft] = useState<{ id: number; version: string | null; scope: string } | null>(null);
  const moveTarget = moveDraft?.scope === calendarMoveScope && !modal && !offlineCalendarSnapshot
    ? calendarTasks.find(task => task.id === moveDraft.id && task.updatedAt === moveDraft.version && isTaskJournalActive(task.status))
    : undefined;
  useEffect(() => { if (!moveTarget) setMoveDraft(null); }, [moveTarget]);
  const openCalendarMove = (task: TaskJournalItem) => {
    setMoveDraft({ id: task.id, version: task.updatedAt, scope: calendarMoveScope });
  };

  useEffect(() => {
    setSelectedTaskIds((previous) => {
      const existingIds = new Set(tasks.map((task) => task.id));
      const next = new Set(Array.from(previous).filter((id) => existingIds.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [tasks]);

  const editableTasks = useMemo(
    () => filteredTasks.filter((task) => !isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, permissions.tasks)),
    [currentUserId, filteredTasks, isAdminUser, permissions.tasks, taskSettings],
  );
  const selectableTasks = useMemo(() => {
    if (selectedBillingCategory !== 'unbilled' || !onCreateInvoiceDraft) {
      return editableTasks;
    }

    const selectableById = new Map(editableTasks.map((task) => [task.id, task]));
    filteredTasks
      .filter(isAwaitingInvoice)
      .forEach((task) => selectableById.set(task.id, task));
    return Array.from(selectableById.values());
  }, [editableTasks, filteredTasks, onCreateInvoiceDraft, selectedBillingCategory]);
  const canEditModalTask = useMemo(
    () => Boolean(
      modal?.task &&
      !isTaskReadOnlyForCurrentUser(modal.task, currentUserId, isAdminUser, taskSettings, permissions.tasks),
    ),
    [currentUserId, isAdminUser, modal?.task, permissions.tasks, taskSettings],
  );
  const canDeleteModalTask = useMemo(
    () => Boolean(
      modal?.task
      && canDeleteTaskForCurrentUser(modal.task, currentUserId, isAdminUser, taskSettings, permissions.tasks),
    ),
    [currentUserId, isAdminUser, modal?.task, permissions.tasks, taskSettings],
  );
  const canCompleteModalTask = useMemo(
    () => Boolean(
      modal?.task
      && canCompleteTaskForCurrentUser(modal.task, currentUserId, isAdminUser, taskSettings, permissions.tasks),
    ),
    [currentUserId, isAdminUser, modal?.task, permissions.tasks, taskSettings],
  );
  const selectableTaskIds = useMemo(() => new Set(selectableTasks.map((task) => task.id)), [selectableTasks]);
  const editableTaskIds = useMemo(() => new Set(editableTasks.map((task) => task.id)), [editableTasks]);
  const selectedTasksForBulk = useMemo(
    () => editableTasks.filter((task) => selectedTaskIds.has(task.id)),
    [editableTasks, selectedTaskIds],
  );
  const requestListCancellationReason = useTaskCancellationPrompt(JSON.stringify([
    currentUserId, user?.role?.id, mode, viewMode, routeTaskId, contextFilter?.clientId, contextFilter?.legalEntityId,
    permissions.tasks, taskSettings.restrictExecutorEditing, selectedTasksForBulk.map(task => task.id),
  ]));
  const selectedTasks = useMemo(
    () => selectableTasks.filter((task) => selectedTaskIds.has(task.id)),
    [selectableTasks, selectedTaskIds],
  );
  const selectedTasksForInvoice = useMemo(
    () => selectedTasks.filter(isAwaitingInvoice),
    [selectedTasks],
  );
  const hasInvoiceOnlySelection = selectedTasksForInvoice.some((task) => !editableTaskIds.has(task.id));
  const onTaskBillingChanged = (ids: number[]) => {
    const changed = new Set(ids);
    setSelectedTaskIds((previous) => new Set([...previous].filter((id) => !changed.has(id))));
    emitTaskChange(ids);
    void refreshTasks();
  };
  const modalBillingReadScope = JSON.stringify([
    currentUserId, user?.role?.id ?? null, user?.departmentId ?? null, user?.companyIds ?? [],
    contextFilter?.clientId ?? null, contextFilter?.legalEntityId ?? null,
    permissions.tasks, isAdminUser, Boolean(offlineCalendarSnapshot), taskSettings.taskCardWindowMode,
  ]);
  const reconciliationScope = JSON.stringify([modalBillingReadScope, permissions.accounts, billingAnalysisMode, isApprovalsMode]);
  const canReadReconciliation = Boolean(currentUserId && !offlineCalendarSnapshot && !isApprovalsMode
    && (isAdminUser || (permissions.tasks.canView && permissions.accounts.canView)));
  const unbilledEntry = initialBillingFilter === 'unbilled';
  const listBillingScope = `${currentUserId}:${listFilterKey}:${taskPage}:${viewMode}:${isRouteTaskPage}`;
  const bulkBillingScope = JSON.stringify([listBillingScope, reconciliationScope]);
  // The panel owns the draft for one selection session. Confirmations and
  // responses additionally belong to the exact rows selected at dispatch.
  const bulkDraftScope = JSON.stringify([listBillingScope, modalBillingReadScope, mode, search,
    taskSettings.restrictExecutorEditing, canDeleteTasks, routeTaskId, captureAuthSessionIdentity()]);
  const bulkWrite = useDocumentDeliveryOwner(JSON.stringify([
    bulkDraftScope, selectedTasksForBulk.map(task => task.id), hasInvoiceOnlySelection,
  ]));
  const bulkSaving = bulkWrite.kind === 'update';
  const bulkDeleting = bulkWrite.kind === 'delete';
  const isCurrentReconciliation = (value: typeof billingReconciliation) =>
    value?.scope === reconciliationScope && (!value.review || value.review.billingScope === bulkBillingScope);
  const activeReconciliation = canReadReconciliation && isCurrentReconciliation(billingReconciliation) ? billingReconciliation : null;
  const hasCounterparty = (task: TaskJournalItem) => Boolean(task.clientId) !== Boolean(task.legalEntityId);
  const openBillingReconciliation = (anchor: TaskJournalItem, initialIds: number[]) => {
    if (canReadReconciliation && hasCounterparty(anchor)) {
      setBillingReconciliation({ anchor, initialIds, scope: reconciliationScope });
    }
  };

  const bulkBilling = useTaskBulkBilling({
    isAdmin: isAdminUser,
    tasks: selectedTasksForBulk,
    requirePreview: true,
    includeCompletedByDefault: unbilledEntry,
    onReviewInvoice: (task, resume) => {
      if (!canReadReconciliation || !hasCounterparty(task)) return false;
      setBillingReconciliation({ anchor: task, initialIds: [task.id], scope: reconciliationScope, fixedSelection: true,
        review: { billingScope: bulkBillingScope, resume } });
      return true;
    },
    scopeKey: bulkBillingScope,
    scopeLabel: `Журнал задач, страница ${taskPage}`,
    identityKey: String(currentUserId),
    canEdit: Boolean(currentUserId && (isAdminUser || permissions.tasks.canEdit || permissions.tasks.canEditOthers) && !offlineCalendarSnapshot && !isRouteTaskPage),
    invoiceAccessKey: permissions.accounts.canView ? JSON.stringify([currentUserId, user?.role?.id, user?.departmentId, user?.companyIds, permissions.accounts]) : null,
    loading: loading || !taskSettingsReady || bulkSaving || bulkDeleting,
    onApplied: (result) => {
      const ids = result.items.filter((item) => item.outcome === 'updated' || item.outcome === 'unchanged').map((item) => item.id);
      onTaskBillingChanged(ids);
    },
  });

  useEffect(() => {
    setBillingReconciliation(previous => previous?.scope === reconciliationScope
      && (!previous.review || previous.review.billingScope === bulkBillingScope) ? previous : null);
  }, [reconciliationScope, bulkBillingScope]);
  const reconciliationAnchor = selectedTasksForInvoice[0];
  const canReconcile = canReadReconciliation && Boolean(reconciliationAnchor
    && Boolean(reconciliationAnchor.clientId) !== Boolean(reconciliationAnchor.legalEntityId)
    && selectedTasks.every(task => isAwaitingInvoice(task)
      && (task.clientId ?? null) === (reconciliationAnchor.clientId ?? null)
      && (task.legalEntityId ?? null) === (reconciliationAnchor.legalEntityId ?? null)));
  const modalBillingReadScopeRef = useRef(modalBillingReadScope);
  modalBillingReadScopeRef.current = modalBillingReadScope;
  const canReadModalBilling = Boolean(currentUserId && (isAdminUser || permissions.tasks.canView) && !offlineCalendarSnapshot);

  // Both card modes share this model. Refresh only billing fields; retain every unsaved form field.
  useEffect(() => {
    const id = modal?.task?.id;
    if (!id || !canReadModalBilling) return;
    let active = true;
    let revision = 0;
    let timer: number | null = null;
    let inFlight = false;
    let queued = false;
    const isCurrent = () => active && modalBillingReadScopeRef.current === modalBillingReadScope;
    const scheduleBilling = () => {
      // Invalidate an earlier response immediately, before the next debounced read starts.
      revision += 1;
      // A fixed coalescing window bounds the wait even while server signals keep arriving.
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        if (!isCurrent()) return;
        if (inFlight) { queued = true; return; }
        const request = revision;
        inFlight = true;
        void apiService.getTaskJournalItem(id).then((fresh) => {
          if (!isCurrent() || request !== revision || fresh.id !== id) return;
          setModal((current) => isCurrent() && request === revision && current?.task?.id === id
            ? { ...current, approvalSource: current.approvalSource ?? current.task, task: { ...current.task,
              clientBillingClassification: fresh.clientBillingClassification, billingContractId: fresh.billingContractId,
              billingContractNumber: fresh.billingContractNumber, billingMode: fresh.billingMode,
              billingInvoiceId: fresh.billingInvoiceId, billingInvoiceNumber: fresh.billingInvoiceNumber,
              billingStatus: fresh.billingStatus, updatedAt: fresh.updatedAt,
            } } : current);
        }).catch(() => { /* A revoked/read failure must not replace the retained card or its draft. */ }).finally(() => {
          inFlight = false;
          if (queued && isCurrent()) { queued = false; scheduleBilling(); }
        });
      }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    const refreshBilling = (event: Event) => {
      const ids: unknown = event instanceof CustomEvent ? event.detail?.bulkBillingIds : null;
      if (!Array.isArray(ids) || ids.length > 500 || !ids.includes(id)) return;
      scheduleBilling();
    };
    window.addEventListener(TASK_JOURNAL_EVENT, refreshBilling);
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleBilling);
    return () => {
      active = false;
      revision += 1;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener(TASK_JOURNAL_EVENT, refreshBilling);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, scheduleBilling);
    };
  }, [canReadModalBilling, modal?.task?.id, modalBillingReadScope]);
  const billingAnalysis = useMemo(() => {
    if (viewMode === 'list' && taskListSummary) {
      return {
        unbilled: taskListSummary.unbilled ?? 0,
        invoicesToPrepare: taskListSummary.invoicesToPrepare ?? 0,
        fixed: taskListSummary.fixed ?? 0,
        invoiced: taskListSummary.invoiced ?? 0,
        nonBillable: taskListSummary.nonBillable ?? 0,
        unclassified: taskListSummary.unclassified ?? 0,
      };
    }

    const activeTasks = tasks.filter((task) => task.status !== 'done' && task.status !== 'cancelled');
    const unbilledTasks = tasks.filter(isAwaitingInvoice);
    const invoiceOwners = new Set(unbilledTasks.map((task) => (
      task.clientId ? `client:${task.clientId}` : task.legalEntityId ? `legal:${task.legalEntityId}` : `task:${task.id}`
    )));
    return {
      unbilled: unbilledTasks.length,
      invoicesToPrepare: invoiceOwners.size,
      fixed: activeTasks.filter((task) => task.billingStatus === 'fixed').length,
      invoiced: activeTasks.filter((task) => task.billingStatus === 'invoiced').length,
      nonBillable: activeTasks.filter((task) => task.billingStatus === 'internal').length,
      unclassified: activeTasks.filter((task) => task.billingStatus === 'legacy').length,
    };
  }, [taskListSummary, tasks, viewMode]);
  const categorizedBillingTaskCount = billingAnalysis.unbilled
    + billingAnalysis.fixed
    + billingAnalysis.invoiced
    + billingAnalysis.nonBillable
    + billingAnalysis.unclassified;
  const allVisibleBulkSelected = selectableTasks.length > 0 && selectableTasks.every((task) => selectedTaskIds.has(task.id));

  const shiftCalendarPeriod = (direction: -1 | 1) => {
    const next =
      periodMode === 'day'
        ? addDays(calendarAnchorDate, direction)
        : periodMode === 'week'
          ? addDays(calendarAnchorDate, direction * 7)
          : addMonths(calendarAnchorDate, direction);
    setCalendarAnchorDate(next);
    setCalendarSelectedDate(next);
  };

  const shiftTimelineWeek = (direction: -1 | 1) => {
    const next = addDays(calendarAnchorDate, direction * 7);
    setCalendarAnchorDate(next);
    setCalendarSelectedDate(next);
  };

  const resetCalendarPeriod = () => {
    const today = getCurrentCalendarDate();
    setCalendarAnchorDate(today);
    setCalendarSelectedDate(today);
  };

  const stats = useMemo(() => {
    if (viewMode === 'list' && taskListSummary) {
      return {
        active: taskListSummary.active,
        overdue: taskListSummary.overdue,
        today: taskListSummary.today,
        high: taskListSummary.highPriority,
      };
    }

    const active = statusAndPeriodFilteredTasks.filter((task) => isTaskJournalActive(task.status));
    const overdue = active.filter((task) => new Date(task.dueAt).getTime() < Date.now());
    const today = active.filter((task) => isSameTaskDay(task.dueAt, getCurrentCalendarDate()));
    const high = active.filter((task) => task.priority === 'high' || task.priority === 'urgent');
    return { active: active.length, overdue: overdue.length, today: today.length, high: high.length };
  }, [statusAndPeriodFilteredTasks, taskListSummary, viewMode]);

  const boardColumns = useMemo(() => {
    if (boardGroupMode === 'status') {
      return [
        { key: 'new', title: 'Новые', tone: 'slate', items: filteredTasks.filter((task) => task.status === 'new') },
        { key: 'inProgress', title: 'В работе и на доработке', tone: 'blue', items: filteredTasks.filter((task) => task.status === 'inProgress' || task.status === 'revision') },
        { key: 'waiting', title: 'Ожидают', tone: 'amber', items: filteredTasks.filter((task) => task.status === 'waiting') },
        { key: 'approval', title: 'Согласование', tone: 'violet', items: filteredTasks.filter((task) => task.status === 'onApproval' || task.status === 'overdueApproval' || task.status === 'approved') },
        { key: 'closed', title: 'Завершены', tone: 'emerald', items: filteredTasks.filter((task) => task.status === 'done' || task.status === 'cancelled') },
      ];
    }

    const nowDate = getCurrentCalendarDate();
    const tomorrow = addDays(nowDate, 1);
    const active = filteredTasks.filter((task) => isTaskJournalActive(task.status));

    return [
      {
        key: 'overdue',
        title: 'Просроченные',
        tone: 'rose',
        items: active.filter((task) => new Date(task.dueAt).getTime() < Date.now()),
      },
      {
        key: 'today',
        title: 'На сегодня',
        tone: 'blue',
        items: active.filter((task) => new Date(task.dueAt).getTime() >= Date.now() && isSameTaskDay(task.dueAt, nowDate)),
      },
      {
        key: 'tomorrow',
        title: 'На завтра',
        tone: 'emerald',
        items: active.filter((task) => isSameTaskDay(task.dueAt, tomorrow)),
      },
      {
        key: 'later',
        title: periodMode === 'month' ? 'Дальше в месяце' : 'Ближайшие',
        tone: 'slate',
        items: active.filter((task) => {
          const due = new Date(task.dueAt);
          return due.getTime() >= Date.now() && !isSameTaskDay(task.dueAt, nowDate) && !isSameTaskDay(task.dueAt, tomorrow);
        }),
      },
    ];
  }, [boardGroupMode, filteredTasks, periodMode]);

  const handleQuickFilterChange = (nextFilter: QuickFilter) => {
    setQuickFilter(nextFilter);
    setMetricFilter('none');

    if (nextFilter === 'assignedToMe') {
      setAssigneeFilter('all');
    } else if (nextFilter === 'untriaged') {
      setViewMode('list');
      setPeriodMode('all');
      setAssigneeFilter('all');
      setCounterpartyFilter('all');
      setCaseFilter('all');
      setBillingFilter(undefined);
    }
  };

  const handleSortChange = (nextSortBy: TaskJournalSortKey) => {
    if (sortBy === nextSortBy) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'));
      return;
    }

    setSortBy(nextSortBy);
    setSortDir('asc');
  };

  const handleMetricFilterClick = (nextFilter: MetricFilter) => {
    const resolvedFilter = metricFilter === nextFilter ? 'none' : nextFilter;
    setMetricFilter(resolvedFilter);
    if (selectedBillingCategory) {
      setBillingFilter(undefined);
      clearBulkSelection();
    }

    if (resolvedFilter !== 'none') {
      setStatusFilter('active');
    }
  };

  const handleBillingFilterClick = (nextFilter: NonNullable<TaskJournalListParams['billingStatus']>) => {
    const resolvedFilter = selectedBillingCategory === nextFilter ? undefined : nextFilter;
    setBillingFilter(resolvedFilter);
    setViewMode('list');
    clearBulkSelection();
    if (resolvedFilter) {
      setMetricFilter('none');
      setSortBy('counterparty');
      setSortDir('asc');
    }
  };

  const showAllBillingTasks = () => {
    setBillingFilter(undefined);
    setViewMode('list');
    setStatusFilter('all');
    setMetricFilter('none');
    clearBulkSelection();
  };

  const toggleTaskSelection = (taskId: number, checked: boolean) => {
    if (bulkBilling.busy) return;
    setSelectedTaskIds((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(taskId);
      } else {
        next.delete(taskId);
      }
      return next;
    });
  };

  const toggleAllVisibleSelection = (checked: boolean) => {
    if (bulkBilling.busy) return;
    setSelectedTaskIds((previous) => {
      const next = new Set(previous);
      selectableTasks.forEach((task) => {
        if (checked) {
          next.add(task.id);
        } else {
          next.delete(task.id);
        }
      });
      return next;
    });
  };

  const clearBulkSelection = () => {
    if (bulkBilling.busy) return;
    setSelectedTaskIds(new Set());
  };

  const createInvoiceFromTasks = (selection: TaskJournalItem[]) => {
    if (!onCreateInvoiceDraft) {
      toast.error('У роли нет права на создание доходного счёта.', 'Платные задачи');
      return false;
    }

    if (selection.length === 0 || !selection.every(isAwaitingInvoice)) {
      toast.error('Выберите только платные задачи с меткой «Не выставлен счёт».', 'Платные задачи');
      return false;
    }

    if (selection.some(task => !task.clientCaseId) && !isCaseFreeTaskGroup(selection, taskSettings.allowActualInvoicesWithoutCase)) {
      toast.error('Для подготовки счёта выберите задачи с делом.', 'Платные задачи');
      return false;
    }

    const first = selection[0];
    if (Boolean(first.clientId) === Boolean(first.legalEntityId) || selection.some((task) => (task.clientId ?? null) !== (first.clientId ?? null) || (task.legalEntityId ?? null) !== (first.legalEntityId ?? null))) {
      toast.error('В один счёт можно собрать задачи только одного клиента.', 'Платные задачи');
      return false;
    }

    const contractIds = unique(selection
      .map((task) => task.billingContractId ? String(task.billingContractId) : '')
      .filter(Boolean));
    const caseIds = Array.from(new Set(selection
      .map((task) => task.clientCaseId)
      .filter((id): id is number => typeof id === 'number' && id > 0)));
    const today = toLocalDateKey(new Date());

    const lineItems = selection.map((task) => ({
      id: `billing-task-${task.id}`,
      name: `${task.title} (задача №${task.id} от ${new Date(task.createdAt).toLocaleDateString('ru-RU')})`,
      taskDescription: invoiceTaskDescription(task),
      quantity: '1',
      unit: 'шт',
      price: '0',
      serviceCategoryId: '',
      serviceId: '',
    }));
    onCreateInvoiceDraft({
      mode: 'create',
      presentation: 'modal',
      pageViewMode: false,
      form: {
        number: '',
        date: today,
        dueDate: '',
        amount: '0',
        type: 'Income',
        status: 'Pending',
        workflowStatus: 'Draft',
        clientId: first.clientId ? String(first.clientId) : '',
        legalEntityId: first.legalEntityId ? String(first.legalEntityId) : '',
        expenseClientId: '',
        expenseLegalEntityId: '',
        contractId: contractIds.length === 1 ? contractIds[0] : '',
        clientCaseReference: caseIds.length === 0 ? '' : caseIds.length === 1 ? `Дело: ${first.clientCaseTitle || first.objectName}` : `${caseIds.length} дел(а) по платным задачам`,
        description: taskInvoiceDescription(lineItems),
        isNotForAccounting: false,
        actReference: '',
        paidDate: '',
        responsibleIds: taskSettings.financialDocumentsResponsibleUserId
          ? [String(taskSettings.financialDocumentsResponsibleUserId)]
          : [],
      },
      lineItems,
      selectedActs: [],
      selectedClientCaseIds: caseIds,
      billingTaskIds: selection.map((task) => task.id),
      installmentPlan: null,
    });
    return true;
  };

  const handleBulkUpdate = async (draft: TaskBulkDraft, links?: BulkTaskLinks) => {
    if (bulkBilling.busy || bulkSaving || bulkDeleting) return;
    const ids = selectedTasksForBulk.map((task) => task.id);
    if (ids.length === 0) {
      toast.error('Выберите задачи для массового изменения.', 'Журнал задач');
      return;
    }

    const payload: TaskJournalBulkUpdatePayload = { ids, ...links?.fields };
    if (links) {
      payload.expectedUpdatedAtById = Object.fromEntries(selectedTasksForBulk.map(task => [task.id, task.updatedAt ?? null]));
    }

    if (draft.assigneeUserId) payload.assigneeUserId = Number(draft.assigneeUserId);
    if (draft.priority) payload.priority = draft.priority;
    if (draft.status) payload.status = draft.status;
    if (draft.dueAt) {
      payload.dueAt = fromLocalInputValue(draft.dueAt);
      payload.expectedDueAtById = Object.fromEntries(selectedTasksForBulk.map(task => [task.id, task.dueAt]));
    }

    if (!links && !payload.assigneeUserId && !payload.priority && !payload.status && !payload.dueAt) {
      toast.error('Выберите хотя бы одно изменение для задач.', 'Журнал задач');
      return;
    }

    const operation = bulkWrite.begin('update');
    if (!operation) return;
    try {
      if (payload.status === 'cancelled') {
        const reason = await requestListCancellationReason('Выбранные задачи останутся в журнале. Причина сохранится в истории каждой задачи.');
        if (!reason || !operation.isCurrent()) return;
        payload.cancellationReason = reason;
      }
      if (links) {
        if (!links.owner.isCurrent()) return;
        const accepted = await confirm({
          title: 'Изменить выбранные задачи?',
          description: `Выбрано задач: ${ids.length}. ${links.description}`,
          confirmLabel: 'Применить',
          cancelLabel: 'Отмена',
        });
        if (!accepted || !operation.isCurrent() || !links.owner.isCurrent()) return;
      }
      const result = await apiService.bulkUpdateTaskJournalItems(payload);
      if (links && !links.owner.isCurrent()) return;
      if (!operation.isCurrent()) return;
      const skippedText = result.skipped > 0 ? ` Пропущено: ${result.skipped}.` : '';
      const deadlineText = result.deadlineSkipped ? ` Срок не изменён у задач: ${result.deadlineSkipped}. Откройте карточку, чтобы проверить срок или запросить перенос.` : '';
      toast.success(`Обновлено задач: ${result.updated}.${skippedText}${deadlineText}`, 'Журнал задач');
      clearBulkSelection();
      emitTaskChange();
      await refreshTasks();
    } catch (error) {
      if (!operation.isCurrent() || (links && !links.owner.isCurrent())) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось выполнить массовое изменение задач.'), 'Журнал задач');
    } finally {
      operation.finish();
    }
  };

  const handleBulkDelete = async () => {
    if (bulkBilling.busy || bulkSaving || bulkDeleting) return;
    if (!canDeleteTasks) {
      toast.error('У роли нет права на удаление задач.', 'Журнал задач');
      return;
    }

    const ids = selectedTasksForBulk.map((task) => task.id);
    if (ids.length === 0) {
      toast.error('Выберите задачи для массового удаления.', 'Журнал задач');
      return;
    }

    const operation = bulkWrite.begin('delete');
    if (!operation) return;
    try {
      const accepted = await confirm({
        title: 'Удалить выбранные задачи?',
        description: `Будет удалено задач: ${ids.length}. Действие нельзя отменить.`,
        confirmLabel: 'Удалить',
        cancelLabel: 'Отмена',
        variant: 'danger',
      });
      if (!accepted || !operation.isCurrent()) return;
      const result = await apiService.bulkDeleteTaskJournalItems(ids);
      if (!operation.isCurrent()) return;
      const skippedText = result.skipped > 0 ? ` Пропущено: ${result.skipped}.` : '';
      toast.success(`Удалено задач: ${result.updated}.${skippedText}`, 'Журнал задач');
      clearBulkSelection();
      emitTaskChange();
      await refreshTasks();
    } catch (error) {
      if (!operation.isCurrent()) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось удалить выбранные задачи.'), 'Журнал задач');
    } finally {
      operation.finish();
    }
  };

  const handleSave = async (form: TaskForm, taskId?: number, creationMaterials?: TaskCreationMaterials, original?: TaskJournalItem): Promise<boolean | null> => {
    if (!taskId && !canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return false;
    }

    if (!form.isInternal && !form.clientId && !form.legalEntityId) {
      toast.error('Укажите контрагента задачи.', 'Журнал задач');
      return false;
    }
    if (!form.title.trim()) {
      toast.error('Укажите наименование задачи.', 'Журнал задач');
      return false;
    }
    if (form.contractorPaymentEnabled) {
      const selectedAssignee = assignees.find((assignee) => assignee.id === form.assigneeUserId);
      if (!selectedAssignee?.isExternalContractor) {
        toast.error('Для оплаты исполнителю выберите пользователя с признаком привлеченного исполнителя.', 'Журнал задач');
        return false;
      }
      if (!form.contractorPaymentAmount || Number(form.contractorPaymentAmount) <= 0) {
        toast.error('Укажите сумму оплаты исполнителю.', 'Журнал задач');
        return false;
      }
      if (form.contractorPaymentOnResult && form.contractorPaymentDueDate) {
        toast.error('Укажите либо точную дату оплаты, либо оплату по результату. Одновременно эти поля заполнять нельзя.', 'Журнал задач');
        return false;
      }
      if (form.contractorPaymentOnResult) {
        const delayDays = Number(form.contractorPaymentResultDelayDays);
        if (form.contractorPaymentResultDelayDays === null || form.contractorPaymentResultDelayDays === undefined || !Number.isFinite(delayDays) || delayDays < 0 || delayDays > 365) {
          toast.error('Укажите количество дней для оплаты по результату от 0 до 365.', 'Журнал задач');
          return false;
        }
      } else if (!form.contractorPaymentDueDate) {
        toast.error('Укажите дату оплаты исполнителю или включите оплату по результату.', 'Журнал задач');
        return false;
      }
    }

    const normalizedParticipants = normalizeParticipants(form, assignees);
    const normalized: TaskForm = {
      ...form,
      isInternal: Boolean(form.isInternal),
      isUntriaged: Boolean(form.isInternal && !form.assigneeUserId && !form.assigneeName.trim() && normalizedParticipants.length === 0),
      clientId: form.isInternal ? null : form.clientId,
      legalEntityId: form.isInternal ? null : form.legalEntityId,
      clientCaseId: form.isInternal ? null : form.clientCaseId,
      objectName: form.isInternal ? INTERNAL_TASK_OBJECT_NAME : form.objectName.trim(),
      title: form.title.trim(),
      description: form.description.trim(),
      result: form.result.trim(),
      changeComment: form.changeComment?.trim() || null,
      ...(form.cancellationReason ? { cancellationReason: form.cancellationReason } : {}),
      dueAt: form.expectedDueAt && form.dueAt === toLocalInputValue(form.expectedDueAt)
        ? form.expectedDueAt
        : fromLocalInputValue(form.dueAt),
      approvalDueAt: form.approvalDueAt ? fromLocalInputValue(form.approvalDueAt) : null,
      plannedDurationMinutes: editorDuration(form.plannedDurationMinutes, original),
      contractorPaymentEnabled: Boolean(form.contractorPaymentEnabled),
      contractorPaymentAmount: form.contractorPaymentEnabled ? Number(form.contractorPaymentAmount) : null,
      contractorPaymentDueDate: form.contractorPaymentEnabled && form.contractorPaymentDueDate
        ? fromLocalDateInputValue(form.contractorPaymentDueDate)
        : null,
      contractorPaymentOnResult: Boolean(form.contractorPaymentEnabled && form.contractorPaymentOnResult),
      contractorPaymentResultDelayDays: form.contractorPaymentEnabled && form.contractorPaymentOnResult
        ? Number(form.contractorPaymentResultDelayDays)
        : null,
      tags: unique(form.tags),
      channels: form.channels.length ? form.channels : ['inApp'],
      participants: normalizedParticipants,
      recurrenceEnabled: Boolean(form.recurrenceEnabled),
      recurrenceFrequency: form.recurrenceEnabled ? form.recurrenceFrequency ?? 'monthly' : null,
      recurrenceInterval: form.recurrenceEnabled ? Math.min(365, Math.max(1, Number(form.recurrenceInterval) || 1)) : 1,
      recurrenceDayOfWeek: form.recurrenceEnabled ? form.recurrenceDayOfWeek ?? null : null,
      recurrenceDayOfMonth: form.recurrenceEnabled ? form.recurrenceDayOfMonth ?? null : null,
      recurrenceMonth: form.recurrenceEnabled ? form.recurrenceMonth ?? null : null,
      recurrenceTimeMinutes: form.recurrenceEnabled ? form.recurrenceTimeMinutes ?? 9 * 60 : null,
      recurrenceSkipWeekends: Boolean(form.recurrenceEnabled && form.recurrenceSkipWeekends),
      recurrenceTimeZoneId: form.recurrenceEnabled
        ? normalizeUserTimeZoneId(form.recurrenceTimeZoneId ?? activeTaskJournalTimeZoneId)
        : null,
    };

    // Обе карточки передают версию, по которой открыли форму, до фоновых обновлений учёта.
    const executors = getTaskAssigneeConflictKeys(normalized);
    const changedSchedule = original
      ? !isTaskJournalActive(original.status) || original.dueAt !== normalized.dueAt
        || storedTaskDuration(original.plannedDurationMinutes) !== normalized.plannedDurationMinutes
        || getTaskAssigneeConflictKeys(original).sort().join('\n') !== executors.sort().join('\n')
      : !taskId && executors.length > 0;
    if (changedSchedule && isTaskJournalActive(normalized.status) && (isAdminUser || permissions.tasks.canView || shouldUseCalendarVisibility)) {
      normalized.calendarChange = {
        conflictPolicy: calendarConflictPolicy,
        calendarView: shouldUseCalendarVisibility,
        expectedUpdatedAt: original?.updatedAt ?? null,
      };
    }

    if (normalized.status === 'revision' && !isFutureDateTime(normalized.dueAt)) {
      toast.error('Для статуса «На доработке» укажите новый срок позже текущего времени.', 'Журнал задач');
      return false;
    }

    try {
      let retainedCreatedCard = false;
      const reportSkippedObservers = (task: TaskJournalItem) => {
        const savedObservers = new Set((task.participants ?? []).filter((item) => item.role === 'observer').map((item) => item.userId));
        const skipped = normalizedParticipants.filter((item) => item.role === 'observer' && item.userId && !savedObservers.has(item.userId)).length;
        if (skipped > 0) toast.info(`Пропущено наблюдателей — ${skipped}. Проверьте права на задачу и состав отдела.`, 'Журнал задач');
      };
      if (taskId) {
        const owner = captureCardSave();
        const revision = permissionSnapshotRef.current.revision;
        if (!owner || revision !== permissionSnapshotRef.current.applied) return false;
        const isCurrent = () => owner.isCurrent() && revision === permissionSnapshotRef.current.revision;
        const updated = await persistSchedule(taskId, normalized, isCurrent, 'edit');
        if (!updated || !isCurrent()) return false;
        reportSkippedObservers(updated);
        toast.success(updated.calendarConflict ? 'Задача обновлена, но у исполнителя есть пересечение по времени.'
          : 'Задача обновлена.', 'Журнал задач');
        if (routeTaskId === taskId) {
          setModal({ mode: 'view', task: updated });
          setHighlightedTaskId(updated.id);
        } else {
          closeTaskModal();
        }
      } else {
        if (creationMaterials && !creationMaterials.owner?.isCurrent()) return false;
        const firstComment = creationMaterials?.commentDraft.text.trim()
          ? { ...creationMaterials.commentDraft, clientRequestId: createClientRequestId() } : undefined;
        const created = await createTaskWithScheduleCheck(normalized, creationMaterials);
        if (!created) return null;
        if (creationMaterials && !creationMaterials.owner?.isCurrent()) return true;
        reportSkippedObservers(created);
        if (created.calendarConflict && normalized.calendarChange?.conflictPolicy !== 'warn') {
          toast.info('У исполнителя есть пересечение по времени.', 'Журнал задач');
        }
        const materialOperations: Promise<unknown>[] = [];
        const materialLabels: string[] = [];
        const waitingMaterials: string[] = [];
        if (firstComment) {
          materialOperations.push(apiService.createTaskJournalComment(
            created.id,
            firstComment.text.trim(),
            firstComment.external,
            firstComment.clientRequestId,
          ));
          materialLabels.push('комментарий');
        }
        for (const file of creationMaterials?.files ?? []) {
          materialOperations.push(submitTaskFileUpload(created.id, file).then((result) => {
            if (result.status === 'waiting') waitingMaterials.push(file.name);
          }));
          materialLabels.push(file.name);
        }

        const materialResults = await Promise.allSettled(materialOperations);
        if (creationMaterials && !creationMaterials.owner?.isCurrent()) return true;
        const failedMaterials = materialResults.flatMap((result, index) => result.status === 'rejected' ? [materialLabels[index] ?? 'материал'] : []);
        if (failedMaterials.length > 0) {
          const failedNames = failedMaterials.slice(0, 2).join(', ');
          const more = failedMaterials.length > 2 ? ` и ещё ${failedMaterials.length - 2}` : '';
          toast.error(
            `Задача создана, но не удалось добавить: ${failedNames}${more}. Карточка открыта — повторите добавление здесь.${waitingMaterials.length ? ` Ещё ${waitingMaterials.length} файл(ов) ожидают прикрепления; их повторно отправлять пока не нужно.` : ''}`,
            'Журнал задач',
          );
          openTaskEditor(created, {
            failedComment: firstComment && materialResults[0]?.status === 'rejected' ? firstComment : undefined,
          });
          retainedCreatedCard = true;
        } else if (waitingMaterials.length > 0) {
          toast.info(`Задача создана. Файлы ещё ожидают прикрепления: ${waitingMaterials.slice(0, 2).join(', ')}${waitingMaterials.length > 2 ? ` и ещё ${waitingMaterials.length - 2}` : ''}. Их состояние показано в открытой карточке; повторно отправлять эти файлы пока не нужно.`, 'Журнал задач');
          openTaskEditor(created);
          retainedCreatedCard = true;
        } else if (materialOperations.length > 0) {
          toast.success('Задача создана вместе с комментарием и файлами.', 'Журнал задач');
          closeTaskModal();
        } else {
          toast.success('Задача создана.', 'Журнал задач');
          closeTaskModal();
        }
      }
      // A retained new card has already requested its route. Do not start a
      // journal read with the previous render's callback just before unmounting it.
      if (!retainedCreatedCard || !onRouteTaskChange || isApprovalsMode) await refreshTasks();
      emitTaskChange();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить задачу.'), 'Журнал задач');
      return false;
    }
    return true;
  };

  const handleTaskUpdated = async (updated: TaskJournalItem, recoveredApproval = false) => {
    setModal((current) => {
      if (current?.task?.id !== updated.id) return current;
      // A recovered queue invalidates the old editor and its approval actions.
      return recoveredApproval ? { mode: 'view', task: updated, recoveredApproval: true } : { ...current, task: updated };
    });
    await refreshTasks();
    emitTaskChange();
  };

  const handleQuickTaskCreate = async ({
    title,
    description,
    dueAt,
  }: {
    title: string;
    description: string;
    dueAt: string;
  }) => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return;
    }

    const normalizedTitle = title.trim();
    if (!normalizedTitle) {
      toast.error('Укажите наименование задачи.', 'Журнал задач');
      return;
    }

    setQuickCreateSaving(true);
    try {
      const form = emptyForm(currentUserName, currentUserId, taskNotificationDefaults);
      await apiService.createTaskJournalItem({
        ...form,
        isUntriaged: true,
        assigneeUserId: null,
        assigneeName: '',
        participants: [],
        isInternal: true,
        clientId: null,
        legalEntityId: null,
        clientCaseId: null,
        objectName: INTERNAL_TASK_OBJECT_NAME,
        clientBillingClassification: 'internal',
        billingContractId: null,
        billingMode: '',
        title: normalizedTitle,
        description: description.trim(),
        dueAt: fromLocalInputValue(dueAt),
      });
      setQuickCreateOpen(false);
      toast.success('Задача добавлена в «Неразобранные». Назначьте исполнителя или привяжите её к клиенту.', 'Журнал задач');
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось создать быструю задачу.'), 'Журнал задач');
    } finally {
      setQuickCreateSaving(false);
    }
  };

  const handleResultSave = async (task: TaskJournalItem, status: TaskJournalStatus, result: string): Promise<boolean> => {
    const normalizedResult = result.trim();
    if (status === 'done' && requireCompletionResult && !normalizedResult) {
      toast.error(TASK_COMPLETION_RESULT_REQUIRED_MESSAGE, 'Журнал задач');
      return false;
    }

    try {
      const updated = await apiService.updateTaskJournalStatus(task.id, status, normalizedResult);
      toast.success(
        status === 'onApproval' || status === 'overdueApproval'
          ? 'Задача отправлена на согласование.'
          : 'Результат по задаче сохранен.',
        'Журнал задач',
      );
      if (task.status === 'done' && status === 'done') {
        setModal((current) => current?.task?.id === task.id ? { ...current, task: updated } : current);
      } else {
        closeTaskModal();
      }
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить результат по задаче.'), 'Журнал задач');
      return false;
    }
    return true;
  };

  const openCompletionPrompt = (task: TaskJournalItem, target: typeof completionTarget) => {
    setCompletionPromptTask(task);
    setCompletionTarget(target);
    setCompletionPromptResult(task.result.trim());
    setCompletionPromptError(null);
  };

  const completeWithoutApproval = async (task: TaskJournalItem, reason: string, result: string) => {
    await apiService.completeTaskWithoutApproval(task.id, reason, result || undefined);
    toast.success('Задача завершена без согласования. Причина сохранена в истории.', 'Журнал задач');
  };

  const completeCardWithoutApproval = async (task: TaskJournalItem, reason: string, result: string) => {
    if (!decisionIsCurrent()) return;
    await completeWithoutApproval(task, reason, result);
    if (!decisionIsCurrent()) { emitTaskChange(); return; }
    closeTaskModal();
    await refreshTasks();
    emitTaskChange();
  };

  const listExceptionAllowed = Boolean(isAdminUser && completionPromptTask && listPreview?.state === 'blocked'
    && mayCompleteWithoutApproval(completionPromptTask, currentUserId, taskSettings, listPreview));
  const submitCompletionPrompt = async (files: File[], reason?: string) => {
    if (!completionPromptTask || completionPromptSaving) return;
    const forApproval = completionTarget !== 'done' && !reason;
    if (reason && !listExceptionAllowed) return;
    if (forApproval && shouldWaitForReviewer(listPreview)) return;
    const normalizedResult = completionPromptResult.trim();
    setCompletionPromptSaving(true);
    setCompletionPromptError(null);
    let submittingResult = false;
    let published = false;
    try {
      if (forApproval && files.length && listPreview?.verifyBeforeUpload && !await listPreview.verifyBeforeUpload()) return;
      await uploadTaskCompletionFiles(completionPromptTask.id, files, () => { published = true; });
      submittingResult = true;
      if (reason) {
        await completeWithoutApproval(completionPromptTask, reason, normalizedResult);
      } else {
        await apiService.updateTaskJournalStatus(completionPromptTask.id, completionTarget, normalizedResult || undefined);
        toast.success(forApproval ? 'Задача отправлена на согласование.' : 'Задача завершена, результат сохранен.', 'Журнал задач');
      }
      setCompletionPromptTask(null);
      setCompletionPromptResult('');
      setCompletionPromptError(null);
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      if (forApproval && submittingResult) listPreview?.retry?.();
      const message = extractDisplayErrorMessage(error, forApproval
        ? 'Не удалось прикрепить файл или отправить задачу на согласование.'
        : 'Не удалось прикрепить файл или завершить задачу.');
      setCompletionPromptError(completionErrorWithFiles(message, published));
      if (error instanceof TaskFileUploadWaitingError) setExternalUploadStatusRevision((value) => value + 1);
    } finally {
      setCompletionPromptSaving(false);
    }
  };

  const decisionIsCurrent = () => {
    const owner = decisionOwnerRef.current;
    return owner.mounted && owner.userId === currentUserId && owner.taskId === (routeTaskId ?? null);
  };

  const resetDeadlineChangeDecisionPrompt = () => {
    setDeadlineChangeDecisionPrompt(null);
    setDeadlineChangeDecisionDueAt('');
    setDeadlineChangeDecisionComment('');
    setDeadlineChangeDecisionError(null);
    setDeadlineChangeDecisionSaving(null);
  };

  const openDeadlineChangeDecisionPrompt = (task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest) => {
    setDeadlineChangeDecisionPrompt({ task, request });
    setDeadlineChangeDecisionDueAt(toLocalInputValue(request.requestedDueAt));
    setDeadlineChangeDecisionComment('');
    setDeadlineChangeDecisionError(null);
    setDeadlineChangeDecisionSaving(null);
  };

  const openApprovalDecisionPrompt = (task: TaskJournalItem, participant: TaskJournalParticipant) => {
    setApprovalDecisionPrompt({ task, participant });
    setApprovalDecisionRevisionText('');
    setApprovalDecisionRevisionDueAt('');
    setApprovalDecisionError(null);
    setApprovalDecisionSaving(null);
  };

  const snoozeDeadlineChangeDecisionPrompt = (minutes: number) => {
    if (!deadlineChangeDecisionPrompt || deadlineChangeDecisionSaving) return;

    const { task, request } = deadlineChangeDecisionPrompt;
    if (!snoozeForcedTaskActions(currentUserId, [getForcedTaskDeadlineChangeSnoozeKey(task.id, request.id)], minutes)) {
      toast.error('Не удалось отложить: хранилище браузера недоступно.', 'Журнал задач');
      return;
    }
    resetDeadlineChangeDecisionPrompt();
  };

  const approveDeadlineChangeDecision = async () => {
    if (!deadlineChangeDecisionPrompt || deadlineChangeDecisionSaving) return;

    const { task, request } = deadlineChangeDecisionPrompt;
    const comment = deadlineChangeDecisionComment.trim();
    if (isStaleDeadlineRequest(task, request, taskSettings.restrictExecutorDeadlineChanges)) {
      setDeadlineChangeDecisionError('Срок уже изменился. Отклоните прежний запрос.');
      return;
    }
    if (!deadlineChangeDecisionDueAt) {
      setDeadlineChangeDecisionError('Укажите дату и время нового срока.');
      return;
    }

    const approvedDueAt = fromLocalInputValue(deadlineChangeDecisionDueAt);
    setDeadlineChangeDecisionSaving('approve');
    setDeadlineChangeDecisionError(null);
    try {
      await apiService.approveTaskJournalDeadlineChangeRequest(task.id, request.id, {
        approvedDueAt,
        comment: comment || null,
      });
      if (!decisionIsCurrent()) { emitTaskChange(); return; }
      toast.success('Перенос срока согласован.', 'Согласования');
      processedDeadlineChangeRequestIdsRef.current.add(request.id);
      setForcedDecisionSnoozeRevision((value) => value + 1);
      resetDeadlineChangeDecisionPrompt();
      if (isRouteTaskPage) closeTaskModal();
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      if (!decisionIsCurrent()) return;
      if (isHttpErrorStatus(error, 404)) {
        await dismissUnavailableDeadlineChangePrompt(task.id, request.id);
        return;
      }
      setDeadlineChangeDecisionError(extractDisplayErrorMessage(error, 'Не удалось согласовать перенос срока.'));
      setDeadlineChangeDecisionSaving(null);
    }
  };

  const rejectDeadlineChangeDecision = async () => {
    if (!deadlineChangeDecisionPrompt || deadlineChangeDecisionSaving) return;

    const comment = deadlineChangeDecisionComment.trim();
    if (!comment) {
      setDeadlineChangeDecisionError('Укажите причину отказа в переносе срока.');
      return;
    }

    const { task, request } = deadlineChangeDecisionPrompt;
    setDeadlineChangeDecisionSaving('reject');
    setDeadlineChangeDecisionError(null);
    try {
      await apiService.rejectTaskJournalDeadlineChangeRequest(task.id, request.id, { comment });
      if (!decisionIsCurrent()) { emitTaskChange(); return; }
      toast.success('Перенос срока отклонен.', 'Согласования');
      processedDeadlineChangeRequestIdsRef.current.add(request.id);
      setForcedDecisionSnoozeRevision((value) => value + 1);
      resetDeadlineChangeDecisionPrompt();
      if (isRouteTaskPage) closeTaskModal();
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      if (!decisionIsCurrent()) return;
      if (isHttpErrorStatus(error, 404)) {
        await dismissUnavailableDeadlineChangePrompt(task.id, request.id);
        return;
      }
      setDeadlineChangeDecisionError(extractDisplayErrorMessage(error, 'Не удалось отклонить перенос срока.'));
      setDeadlineChangeDecisionSaving(null);
    }
  };

  const handleDelete = async (task: TaskJournalItem) => {
    if (!canDeleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, permissions.tasks)) {
      toast.error('У роли нет права на удаление задач.', 'Журнал задач');
      return false;
    }

    const accepted = await confirm({
      title: 'Удалить задачу?',
      description: `Задача "${task.title}" будет удалена из журнала.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!accepted) return false;
    try {
      await apiService.deleteTaskJournalItem(task.id);
      toast.success('Задача удалена.', 'Журнал задач');
      if (routeTaskId === task.id) {
        onRouteTaskChange?.(null);
      }
      setHighlightedTaskId((previous) => (previous === task.id ? null : previous));
      await refreshTasks();
      emitTaskChange();
      return true;
    } catch {
      toast.error('Не удалось удалить задачу.', 'Журнал задач');
      return false;
    }
  };

  const handleDuplicateTask = async (task: TaskJournalItem) => {
    if (!canCreateTasks) {
      toast.error('У роли нет права на создание задач.', 'Журнал задач');
      return false;
    }

    const participants = (task.participants ?? []).map((participant) => ({
      ...participant,
      id: undefined,
      approvalStatus: 'pending' as const,
      resolution: '',
      respondedAt: null,
    }));

    closeTaskModal();
    setCreationWizard({
      defaults: taskToPayload(task, {
        title: `${task.title} (копия)`,
        status: 'new',
        result: '',
        participants,
        clientBillingClassification: undefined,
        billingContractId: null,
        billingMode: '',
        recurrenceEnabled: false,
        recurrenceFrequency: null,
        recurrenceDayOfWeek: null,
        recurrenceDayOfMonth: null,
        recurrenceMonth: null,
        recurrenceTimeMinutes: null,
        recurrenceSkipWeekends: false,
        recurrenceTimeZoneId: null,
      }),
    });
    return true;
  };

  const setTaskStatus = async (task: TaskJournalItem, status: TaskJournalStatus) => {
    const shouldSendToApproval = status === 'done'
      && (shouldRouteTaskCompletion(task, taskSettings, currentUserId)
        || hasPendingApprovers(task));
    const nextStatus = shouldSendToApproval ? 'onApproval' : status;

    if (nextStatus === 'done' && requireCompletionResult && !task.result.trim()) {
      openCompletionPrompt(task, 'done');
      return;
    }

    if ((nextStatus === 'onApproval' || nextStatus === 'overdueApproval')
      && (isReturnedForResultReview(task) || (requireCompletionResult && !task.result.trim())
        || (!isTaskAwaitingApproval(task) && shouldRouteTaskCompletion(task, taskSettings, currentUserId)))) {
      openCompletionPrompt(task, nextStatus);
      return;
    }

    try {
      if (nextStatus === 'cancelled' && task.status !== 'cancelled') {
        const reason = await requestListCancellationReason(`Задача «${task.title}» останется в журнале. Причина сохранится в истории задачи.`);
        if (!reason) return;
        await apiService.updateTaskJournalStatus(task.id, nextStatus, undefined, undefined, undefined, reason);
        await refreshTasks();
        emitTaskChange();
        return;
      }
      const revisionDueAt = nextStatus === 'revision' && !isFutureDateTime(task.dueAt)
        ? fromLocalInputValue(getDefaultRevisionDueAtInput(task))
        : undefined;
      if (revisionDueAt) {
        if (isDirectDeadlineMoveBlocked(task, currentUserId, isAdminUser, taskSettings)) {
          const message = !isTaskJournalActive(task.status)
            ? 'Сначала верните задачу в работу без изменения срока.'
            : taskSettings.allowExecutorDeadlineChangeRequests
              ? 'Для возврата на доработку запросите новый срок в карточке задачи.'
              : 'Для возврата на доработку нужен новый срок. Запросы переноса отключены.';
          toast.error(message, 'Журнал задач');
          openTaskEditor(task, { syncRoute: true });
          return;
        }
        await apiService.updateTaskJournalStatus(task.id, nextStatus, undefined, revisionDueAt, task.dueAt);
      } else {
        await apiService.updateTaskJournalStatus(task.id, nextStatus, undefined);
      }
      if (shouldSendToApproval) {
        toast.success('Задача отправлена на согласование.', 'Журнал задач');
      }
      await refreshTasks();
      emitTaskChange();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось обновить статус задачи.'), 'Журнал задач');
    }
  };

  const handleQuickTaskCompletion = (task: TaskJournalItem) => {
    if (isTaskAwaitingApproval(task)) {
      const participant = getReviewableApprovalParticipant(task, currentUserId);
      if (taskSettings.approvalQuickActionMode === 'completionButton' && participant) {
        openApprovalDecisionPrompt(task, participant);
        return;
      }

      const currentApprover = getCurrentPendingApprover(task);
      const currentApproverName = currentApprover ? getParticipantDisplayName(currentApprover) : '';
      toast.error(
        currentApproverName
          ? `Задача находится на согласовании. Решение ожидается от: ${currentApproverName}.`
          : 'Задача находится на согласовании. Используйте действие согласования.',
        'Согласование задачи',
      );
      return;
    }

    if (!canCompleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, permissions.tasks)) {
      if (canSubmitResultForReview(task, currentUserId, shouldRouteTaskCompletion(task, taskSettings, currentUserId))) {
        openCompletionPrompt(task, 'onApproval');
      }
      return;
    }
    void setTaskStatus(task, 'done');
  };

  const toggleTaskControl = async (task: TaskJournalItem) => {
    try {
      await apiService.updateTaskJournalControl(task.id, !task.isUnderControl);
      await refreshTasks();
      emitTaskChange();
      toast.success(task.isUnderControl ? 'Задача снята с контроля.' : 'Задача поставлена на контроль.', 'Журнал задач');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось обновить контроль задачи.'), 'Журнал задач');
    }
  };

  const handleApprovalDecision = async (
    task: TaskJournalItem,
    decision: 'approved' | 'revisionRequested',
    resolution?: string,
    participantId?: number,
    finalAction?: TaskApprovalFinalAction,
    revisionDueAt?: string | null,
  ): Promise<ApprovalDecisionOutcome> => {
    try {
      await apiService.updateTaskJournalApproval(task.id, decision, resolution, participantId, finalAction,
        revisionDueAt ?? undefined, task.updatedAt ?? null);
      if (!decisionIsCurrent()) { emitTaskChange(); return 'saved'; }
      const successMessage = finalAction === 'complete'
        ? 'Задача согласована и завершена.'
        : decision === 'approved'
          ? 'Решение по согласованию сохранено.'
          : 'Задача отправлена на доработку.';
      toast.success(successMessage, 'Журнал задач');
      closeTaskModal();
      await refreshTasks();
      emitTaskChange();
      return 'saved';
    } catch (error) {
      if (!decisionIsCurrent()) return 'failed';
      if (isHttpErrorStatus(error, 409)) {
        toast.error(APPROVAL_VERSION_CONFLICT, 'Журнал задач');
        return 'conflict';
      }
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить решение по согласованию.'), 'Журнал задач');
      return 'failed';
    }
  };

  const resetApprovalDecisionPrompt = () => {
    setApprovalDecisionPrompt(null);
    setApprovalDecisionRevisionText('');
    setApprovalDecisionRevisionDueAt('');
    setApprovalDecisionError(null);
    setApprovalDecisionSaving(null);
  };

  const snoozeApprovalDecisionPrompt = (minutes: number) => {
    if (!approvalDecisionPrompt || approvalDecisionSaving) return;

    if (!snoozeForcedTaskActions(currentUserId, [getForcedTaskApprovalSnoozeKey(approvalDecisionPrompt.task.id)], minutes)) {
      toast.error('Не удалось отложить: хранилище браузера недоступно.', 'Журнал задач');
      return;
    }
    resetApprovalDecisionPrompt();
  };

  const approvePromptDecision = async (finalAction?: TaskApprovalFinalAction) => {
    if (!approvalDecisionPrompt || approvalDecisionSaving || approvalDecisionError === APPROVAL_VERSION_CONFLICT) return;

    const savingState =
      finalAction === 'complete'
        ? 'approveComplete'
        : finalAction === 'returnToAssignee'
          ? 'approveReturn'
          : 'approve';

    setApprovalDecisionSaving(savingState);
    setApprovalDecisionError(null);
    const { task, participant } = approvalDecisionPrompt;
    const outcome = await handleApprovalDecision(task, 'approved', task.result.trim(), participant.id, finalAction);
    if (!decisionIsCurrent()) return;
    if (outcome === 'saved') {
      resetApprovalDecisionPrompt();
    } else {
      setApprovalDecisionError(outcome === 'conflict' ? APPROVAL_VERSION_CONFLICT
        : 'Не удалось сохранить решение по согласованию. Проверьте данные и попробуйте еще раз.');
      setApprovalDecisionSaving(null);
    }
  };

  const returnPromptDecisionToRevision = async () => {
    if (!approvalDecisionPrompt || approvalDecisionSaving || approvalDecisionError === APPROVAL_VERSION_CONFLICT) return;

    const text = approvalDecisionRevisionText.trim();
    if (!text) {
      setApprovalDecisionError('Напишите, что нужно исправить перед повторным согласованием.');
      return;
    }

    const revisionDueAt = approvalDecisionRevisionDueAt ? fromLocalInputValue(approvalDecisionRevisionDueAt) : null;
    const { task, participant } = approvalDecisionPrompt;

    setApprovalDecisionSaving('revision');
    setApprovalDecisionError(null);
    const outcome = await handleApprovalDecision(task, 'revisionRequested', text, participant.id, undefined, revisionDueAt);
    if (!decisionIsCurrent()) return;
    if (outcome === 'saved') {
      resetApprovalDecisionPrompt();
    } else {
      setApprovalDecisionError(outcome === 'conflict' ? APPROVAL_VERSION_CONFLICT
        : 'Не удалось вернуть задачу на доработку. Проверьте данные и попробуйте еще раз.');
      setApprovalDecisionSaving(null);
    }
  };

  const calendarPayload = (
    task: TaskJournalItem,
    change: { operation: 'move'; dueAt: string } | { operation: 'resize'; plannedDurationMinutes: number },
  ) => taskToPayload(task, {
    ...originalSchedule(task),
    ...(change.operation === 'move'
      ? { dueAt: change.dueAt, plannedDurationMinutes: storedTaskDuration(task.plannedDurationMinutes) }
      : { plannedDurationMinutes: change.plannedDurationMinutes }),
    // Поля оплаты сохраняются при переносе и изменении длительности, но не попадают в дубликат задачи.
    contractorPaymentEnabled: task.contractorPaymentEnabled,
    contractorPaymentAmount: task.contractorPaymentAmount,
    contractorPaymentDueDate: task.contractorPaymentDueDate,
    contractorPaymentOnResult: task.contractorPaymentOnResult,
    contractorPaymentResultDelayDays: task.contractorPaymentResultDelayDays,
    calendarChange: {
      operation: change.operation,
      conflictPolicy: calendarConflictPolicy,
      calendarView: shouldUseCalendarVisibility,
      expectedUpdatedAt: task.updatedAt ?? null,
    },
  });

  async function persistSchedule(
    taskId: number, payload: TaskJournalUpsertPayload, isCurrent: () => boolean,
    action: 'move' | 'resize' | 'edit', preview?: { signal: AbortSignal; visibleTitle?: string },
  ): Promise<TaskJournalItem | null> {
    let token: string;
    if (preview) {
      const result = await apiService.previewTaskSchedule(taskId, payload, { signal: preview.signal });
      if (!isCurrent()) return null;
      token = result.scheduleConfirmationToken ?? '';
      if (typeof token !== 'string' || !token.trim() || token.length > 1024) {
        toast.error('Занятость изменилась. Обновите расписание и повторите действие.', 'Календарь задач');
        return null;
      }
    } else {
      // The server also sees busy slots outside the user's calendar and journal filters.
      try {
        return await apiService.updateTaskJournalItem(taskId, payload);
      } catch (error) {
        if (!isCurrent()) return null;
        const required = scheduleConflictToken(error);
        if (!required) throw error;
        if (calendarConflictPolicy === 'block') {
          toast.error('Изменение заблокировано. В это время исполнитель занят.', 'Календарь задач');
          return null;
        }
        token = required;
      }
    }

    const accepted = await confirm({
      title: action === 'move' ? 'Перенести задачу на занятое время?'
        : action === 'resize' ? 'Увеличить длительность задачи?' : 'Сохранить задачу с пересечением?',
      description: preview?.visibleTitle
        ? `У исполнителя в это время есть пересечение с задачей «${preview.visibleTitle}».`
        : 'В это время исполнитель занят. Если продолжить, задачи будут пересекаться.',
      confirmLabel: action === 'move' ? 'Перенести' : action === 'resize' ? 'Увеличить длительность' : 'Сохранить',
      cancelLabel: 'Отмена',
    });
    if (!accepted || !isCurrent()) return null;
    // Never carry consent into another save or ask again for a changed schedule.
    try {
      return await apiService.updateTaskJournalItem(taskId, { ...payload, scheduleConfirmationToken: token });
    } catch (error) {
      if (!isCurrent()) return null;
      if (!scheduleConflictToken(error)) throw error;
      toast.error('Занятость изменилась. Обновите расписание и повторите действие.', 'Календарь задач');
      return null;
    }
  }

  const moveScheduledTask = async (task: TaskJournalItem, dueAt: string, selectedDay: Date, timeline: boolean) => {
    if (!taskSettingsReady || offlineCalendarSnapshot || calendarResizingTaskId !== null) return;
    const heading = timeline ? 'Календарь нагрузки' : 'Календарь задач';
    const permissionRevision = permissionSnapshotRef.current.revision;
    if (permissionRevision !== permissionSnapshotRef.current.applied) {
      toast.error('Обновляются права доступа. Повторите перенос после обновления календаря.', heading);
      return;
    }
    const restriction = taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, permissions.tasks);
    if (restriction || (!task.clientId && !task.legalEntityId)) {
      toast.error(restriction || 'У задачи не указан контрагент. Откройте задачу и заполните контрагента перед переносом.', heading);
      openTaskEditor(task, { syncRoute: true });
      return;
    }

    const payload = calendarPayload(task, { operation: 'move', dueAt });
    const move = beginCalendarMove(String(task.id));
    if (!move) return;
    const controller = new AbortController();
    calendarMoveRead.current = controller;
    let checking = true;
    try {
      const conflict = await findTaskScheduleConflict(task, dueAt, shouldUseCalendarVisibility, controller.signal);
      checking = false;
      if (!move.isCurrent() || controller.signal.aborted || permissionSnapshotRef.current.revision !== permissionRevision) return;

      // The availability query ignores journal filters. Do not echo hidden titles.
      const visibleTitle = conflict ? calendarTasks.find(item => item.id === conflict.id)?.title : undefined;
      if (conflict && calendarConflictPolicy === 'block') {
        toast.error(visibleTitle
          ? `Перенос заблокирован: задача пересекается с "${visibleTitle}".`
          : 'Перенос заблокирован: в это время исполнитель занят.', heading);
        return;
      }

      const isCurrent = () => move.isCurrent() && !controller.signal.aborted
        && permissionSnapshotRef.current.revision === permissionRevision;
      const updated = await persistSchedule(task.id, payload, isCurrent, 'move',
        conflict ? { signal: controller.signal, visibleTitle } : undefined);
      if (!updated || !isCurrent()) return;
      calendarMoveRead.current = null;
      setMoveDraft(null);
      setCalendarSelectedDate(selectedDay);
      const success = timeline ? 'Задача перенесена на шкале нагрузки.' : 'Задача перенесена в календаре.';
      toast.success(!(updated.calendarConflict ?? conflict) ? success : visibleTitle
        ? `Задача перенесена, но пересекается с "${visibleTitle}".`
        : 'Задача перенесена, но у исполнителя есть пересечение по времени.', heading);
      await refreshTasks();
      if (move.isCurrent()) emitTaskChange();
    } catch (error) {
      if (!move.isCurrent() || permissionSnapshotRef.current.revision !== permissionRevision) return;
      if (controller.signal.aborted) {
        toast.error('Календарь обновился. Проверьте время и повторите перенос.', heading);
        return;
      }
      toast.error(checking
        ? 'Не удалось проверить занятость исполнителей. Задача не перенесена. Повторите попытку.'
        : extractDisplayErrorMessage(error, timeline ? 'Не удалось перенести задачу по шкале.' : 'Не удалось перенести задачу.'), heading);
    } finally {
      if (calendarMoveRead.current === controller) calendarMoveRead.current = null;
      move.finish();
    }
  };

  const handleCalendarTaskMove = (task: TaskJournalItem, targetDate: Date) => {
    if (getTaskDateKey(task.dueAt, effectiveTaskJournalTimeZoneId) === toLocalDateKey(targetDate)) {
      setCalendarSelectedDate(targetDate);
      return;
    }
    return moveScheduledTask(task, moveDueAtToDate(task.dueAt, targetDate, effectiveTaskJournalTimeZoneId), targetDate, false);
  };

  const handleTimelineTaskMove = (task: TaskJournalItem, targetDueAt: Date) => {
    if (parseInstant(task.dueAt).getTime() === targetDueAt.getTime()) return;
    return moveScheduledTask(task, targetDueAt.toISOString(), getCalendarDateForTaskValue(targetDueAt), true);
  };

  const handleCalendarTaskResize = async (task: TaskJournalItem, deltaMinutes: -15 | 15) => {
    if (!taskSettingsReady || offlineCalendarSnapshot || calendarMovingTaskId !== null) return;
    const heading = 'Календарь задач';
    const restriction = taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, permissions.tasks);
    if (restriction) {
      toast.error(restriction, heading);
      openTaskEditor(task, { syncRoute: true });
      return;
    }

    const currentDuration = storedTaskDuration(task.plannedDurationMinutes);
    const nextDuration = normalizeTaskDuration(currentDuration + deltaMinutes);
    if (nextDuration === currentDuration) return;
    const revision = permissionSnapshotRef.current.revision;
    if (revision !== permissionSnapshotRef.current.applied) {
      toast.error('Обновляются права доступа. Повторите изменение после обновления календаря.', heading);
      return;
    }

    // Перенос и изменение длительности используют одного владельца: два клика не отправят две записи.
    const resize = beginCalendarMove(String(task.id));
    if (!resize) return;
    const read = new AbortController();
    const isCurrent = () => resize.isCurrent() && permissionSnapshotRef.current.revision === revision;
    setCalendarResizingTaskId(task.id);
    let checking = nextDuration > currentDuration;
    try {
      let conflict: TaskJournalItem | null = null;
      if (nextDuration > currentDuration) {
        calendarMoveRead.current = read;
        conflict = await findTaskScheduleConflict({ ...task, plannedDurationMinutes: nextDuration },
          task.dueAt, shouldUseCalendarVisibility, read.signal);
        checking = false;
        if (!isCurrent() || read.signal.aborted) return;
      }
      const visibleTitle = conflict ? calendarTasks.find(item => item.id === conflict.id)?.title : undefined;
      if (conflict && calendarConflictPolicy === 'block') {
        toast.error(visibleTitle
          ? `Увеличение длительности заблокировано: задача пересекается с "${visibleTitle}".`
          : 'Увеличение длительности заблокировано: в это время исполнитель занят.', heading);
        return;
      }

      const payload = calendarPayload(task, { operation: 'resize', plannedDurationMinutes: nextDuration });
      const updated = await persistSchedule(task.id, payload, () => isCurrent() && !read.signal.aborted, 'resize',
        conflict ? { signal: read.signal, visibleTitle } : undefined);
      if (!updated || !isCurrent() || read.signal.aborted) return;
      calendarMoveRead.current = null;
      toast.success(!(updated.calendarConflict ?? conflict) ? 'Длительность задачи обновлена.' : visibleTitle
        ? `Длительность обновлена, но задача пересекается с "${visibleTitle}".`
        : 'Длительность обновлена, но у исполнителя есть пересечение по времени.', heading);
      await refreshTasks();
      if (isCurrent()) emitTaskChange();
    } catch (error) {
      if (!isCurrent() || read.signal.aborted) return;
      toast.error(checking
        ? 'Не удалось проверить занятость исполнителей. Длительность не изменена. Повторите попытку.'
        : extractDisplayErrorMessage(error, 'Не удалось изменить длительность задачи.'), heading);
    } finally {
      if (calendarMoveRead.current === read) calendarMoveRead.current = null;
      setCalendarResizingTaskId(null);
      resize.finish();
    }
  };

  const handleExport = () => {
    if (!canExportTasks) {
      toast.error('У роли нет права на выгрузку журнала задач.', 'Журнал задач');
      return;
    }

    if (calendarSelectionUnavailable) {
      toast.info('Дождитесь загрузки списка сотрудников или повторите загрузку календарей.', 'Журнал задач');
      return;
    }
    const header = ['Контрагент', 'Дело', 'Наименование задачи', 'Исполнитель', 'Поручил', 'Срок', 'Длительность', 'Тип', 'Приоритет', 'Статус', 'Результат'];
    const exportFrom = calendarExportDates ? Date.parse(calendarExportDates.from) : -Infinity;
    const exportTo = calendarExportDates ? Date.parse(calendarExportDates.to) : Infinity;
    const exportTasks = isTaskCalendarView
      ? calendarTasks.filter((task) => {
          const due = parseInstant(task.dueAt).getTime();
          return due >= exportFrom && due <= exportTo;
        })
      : filteredTasks;
    const rows = exportTasks.map((task) => [
      getTaskClientName(task),
      getTaskCaseTitle(task),
      task.title,
      task.assigneeName,
      getTaskAuthorName(task),
      formatDateTime(task.dueAt),
      formatDuration(task.plannedDurationMinutes),
      getTypeMeta(task.type).label,
      getPriorityLabel(task.priority),
      getStatusLabel(task.status),
      task.result,
    ]);
    const csv = [header, ...rows].map((row) => row.map(serializeCsvValue).join(';')).join('\n');
    const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'task-journal.csv';
    link.click();
    URL.revokeObjectURL(url);
    toast.success('Журнал задач экспортирован в CSV.', 'Журнал задач');
  };

  const handleCalendarExport = async () => {
    if (!canExportTasks) {
      toast.error('У роли нет права на выгрузку календаря задач.', 'Календарь задач');
      return;
    }

    if (calendarSelectionEmpty) {
      toast.info(calendarSelectionUnavailable ? 'Дождитесь загрузки списка сотрудников или повторите загрузку календарей.' : 'Выберите хотя бы один календарь сотрудника.', 'Календарь задач');
      return;
    }
    if (calendarExportDates?.empty) {
      toast.info('Выбранные даты не пересекаются с периодом календаря.', 'Календарь задач');
      return;
    }
    const owner = captureTaskCalendarExport();
    if (!owner) return;
    try {
      const response = await apiService.downloadTaskJournalCalendar({
        ...(isTaskCalendarView ? taskExportParams : {
          assigneeUserIds: assigneeFilter !== 'all' && /^\d+$/.test(assigneeFilter) ? [Number(assigneeFilter)] : undefined,
          clientCaseId: caseFilter !== 'all' ? Number(caseFilter) : undefined,
          clientId: contextFilter?.clientId ?? selectedFilterClientId,
          legalEntityId: contextFilter?.legalEntityId ?? selectedFilterLegalEntityId,
          calendarView: shouldUseCalendarVisibility || undefined,
        }),
        reminderMinutes: icsReminderMinutes,
      });
      if (!owner.isCurrent()) return;
      downloadBlob(response.fileName, response.blob);
      toast.success('Календарь задач выгружен в ICS.', 'Календарь задач');
    } catch (error) {
      if (!owner.isCurrent()) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось выгрузить календарь задач.'), 'Календарь задач');
    }
  };

  const handleCaseCalendarExport = async () => {
    if (!canExportCases) {
      toast.error('У роли нет права на выгрузку календаря дел.', 'Календарь дел');
      return;
    }

    if (!canViewCases) {
      toast.error('У роли нет доступа к календарю дел.', 'Календарь дел');
      return;
    }

    if (calendarSelectionEmpty) {
      toast.info(calendarSelectionUnavailable ? 'Дождитесь загрузки списка сотрудников или повторите загрузку календарей.' : 'Выберите хотя бы один календарь сотрудника.', 'Календарь дел');
      return;
    }
    const owner = captureCaseCalendarExport();
    if (!owner) return;
    setCaseCalendarExporting(true);
    try {
      const response = await apiService.downloadCaseCalendarIcs({
        ...buildCaseCalendarParams(),
        reminderMinutes: icsReminderMinutes,
      });
      if (!owner.isCurrent()) return;
      downloadBlob(response.fileName, response.blob);
      toast.success('Календарь дел выгружен в ICS.', 'Календарь дел');
    } catch (error) {
      if (!owner.isCurrent()) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось выгрузить календарь дел.'), 'Календарь дел');
    } finally {
      if (owner.isCurrent()) setCaseCalendarExporting(false);
    }
  };

  const buildPlanningReportParams = (format: TaskPlanningReportFormat) => ({
    ...taskExportParams,
    format,
    timeZoneId: isTaskCalendarView ? effectiveTaskJournalTimeZoneId : undefined,
  });

  const handlePlanningReportExport = async (format: TaskPlanningReportFormat) => {
    if (!canExportTasks) {
      toast.error('У роли нет права на выгрузку отчета по задачам.', 'Отчет по задачам');
      return;
    }

    if (calendarSelectionEmpty) {
      toast.info(calendarSelectionUnavailable ? 'Дождитесь загрузки списка сотрудников или повторите загрузку календарей.' : 'Выберите хотя бы один календарь сотрудника.', 'Отчет по задачам');
      return;
    }
    if (calendarExportDates?.empty) {
      toast.info('Выбранные даты не пересекаются с периодом календаря.', 'Календарь задач');
      return;
    }
    const owner = captureTaskCalendarExport();
    if (!owner) return;
    const label = format === 'word' ? 'Word' : format.toUpperCase();
    try {
      const response = await apiService.downloadTaskPlanningReport(buildPlanningReportParams(format));
      if (!owner.isCurrent()) return;
      downloadBlob(response.fileName, response.blob);
      toast.success(`Отчет по задачам выгружен в ${label}.`, 'Отчет по задачам');
    } catch (error) {
      if (!owner.isCurrent()) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось выгрузить отчет по задачам.'), 'Отчет по задачам');
    }
  };

  const handleOfflineCalendarTrustedDeviceChange = async (trustedDevice: boolean) => {
    if (!currentUserId || offlineCalendarSnapshot) return;

    setOfflineCalendarTrustedDeviceState(trustedDevice);
    try {
      await setOfflineCalendarTrustedDevice(currentUserId, trustedDevice);
      await revokeOfflineCalendarSnapshot(currentUserId);
      const currentSource = offlineSnapshotSourceRef.current;
      const source = currentSource?.userId === currentUserId
        && permissionSnapshotRef.current.revision === permissionSnapshotRef.current.applied
        ? currentSource : null;
      if (source) {
        if (!await restoreOfflineCalendarAccess(currentUserId)) throw new Error('Не удалось обновить сохранённый календарь.');
        if (offlineSnapshotSourceRef.current !== source
          || permissionSnapshotRef.current.revision !== permissionSnapshotRef.current.applied) return;
        await saveOfflineCalendarSnapshot(currentUserId, source.items, trustedDevice);
      }
      toast.success(
        !source
          ? 'Настройка сохранена. Офлайн-календарь обновится после загрузки задач.'
          : trustedDevice
          ? 'В офлайн-снимке будут видны названия задач и исполнителей.'
          : 'Офлайн-снимок заменён на обезличенный.',
        'Офлайн-календарь',
      );
    } catch {
      setOfflineCalendarTrustedDeviceState(!trustedDevice);
      toast.error('Не удалось изменить настройку локального календаря.', 'Офлайн-календарь');
    }
  };

  const taskDecisionDialogs = (
    <>
      {deadlineChangeDecisionPrompt ? (
        <TaskDeadlineChangeDecisionPrompt
          state={deadlineChangeDecisionPrompt}
          restricted={taskSettings.restrictExecutorDeadlineChanges}
          approvedDueAt={deadlineChangeDecisionDueAt}
          comment={deadlineChangeDecisionComment}
          error={deadlineChangeDecisionError}
          saving={deadlineChangeDecisionSaving}
          onApprovedDueAtChange={(value) => {
            setDeadlineChangeDecisionDueAt(value);
            if (deadlineChangeDecisionError) {
              setDeadlineChangeDecisionError(null);
            }
          }}
          onCommentChange={(value) => {
            setDeadlineChangeDecisionComment(value);
            if (deadlineChangeDecisionError) {
              setDeadlineChangeDecisionError(null);
            }
          }}
          onApprove={() => void approveDeadlineChangeDecision()}
          onReject={() => void rejectDeadlineChangeDecision()}
          onSnooze={snoozeDeadlineChangeDecisionPrompt}
        />
      ) : null}
      {approvalDecisionPrompt ? (
        <TaskApprovalDecisionPrompt
          state={approvalDecisionPrompt}
          revisionText={approvalDecisionRevisionText}
          revisionDueAt={approvalDecisionRevisionDueAt}
          error={approvalDecisionError}
          saving={approvalDecisionSaving}
          onRevisionTextChange={(value) => {
            setApprovalDecisionRevisionText(value);
            if (approvalDecisionError && approvalDecisionError !== APPROVAL_VERSION_CONFLICT) {
              setApprovalDecisionError(null);
            }
          }}
          onRevisionDueAtChange={(value) => {
            setApprovalDecisionRevisionDueAt(value);
            if (approvalDecisionError && approvalDecisionError !== APPROVAL_VERSION_CONFLICT) {
              setApprovalDecisionError(null);
            }
          }}
          onApprove={() => void approvePromptDecision()}
          onApproveComplete={() => void approvePromptDecision('complete')}
          onApproveReturnToAssignee={() => void approvePromptDecision('returnToAssignee')}
          onReturnToRevision={() => void returnPromptDecisionToRevision()}
          onSnooze={snoozeApprovalDecisionPrompt}
        />
      ) : null}
    </>
  );

  const contextTitle = contextFilter?.title?.trim();
  const pageTitle = billingAnalysisMode ? (initialBillingFilter && selectedBillingCategory === 'unbilled' ? 'Задачи без счёта' : 'Анализ оплаты задач') : isApprovalsMode ? 'Согласования' : untriagedOnly ? 'Неразобранные' : underControlOnly ? 'На контроле' : contextTitle ? `Задачи: ${contextTitle}` : 'Журнал задач';
  const pageDescription = billingAnalysisMode
    ? initialBillingFilter && selectedBillingCategory === 'unbilled'
      ? 'Выберите задачи, чтобы проверить и изменить учёт, сверить работы с существующим счётом или подготовить новый.'
      : 'Выберите категорию и работы одного клиента для подготовки счёта.'
    : isApprovalsMode
    ? 'Задачи, которые находятся на согласовании и требуют решения текущего согласующего. Они остаются в общем журнале задач.'
    : untriagedOnly
      ? 'Быстрые задачи без клиента и исполнителя. Назначьте ответственного или привяжите задачу к клиенту и определите оплату.'
    : underControlOnly
      ? 'Задачи, поставленные на контроль руководством и отслеживаемые через движение, комментарии и изменения статусов.'
    : contextTitle
      ? 'Задачи, связанные с этим клиентом: исполнитель, срок, результат и напоминания в одном списке.'
    : 'Задачи по контрагентам, делам, платежам, звонкам и документам: исполнитель, срок, результат и напоминания в одном рабочем журнале.';
  const routeTaskState = isRouteTaskPage && modal?.task?.id === routeTaskId ? modal : null;
  const TaskCardComponent = taskSettings.taskCardWindowMode === 'modern' ? ModernTaskModal : TaskModal;

  if (isRouteTaskPage && routeTaskState && !taskSettingsReady) {
    return (
      <div className="min-h-screen bg-slate-50 p-3">
        <TaskCardSettingsGate presentation="page" failed={taskSettingsLoadError}
          onRetry={() => void refreshTaskMetadata()} onClose={closeTaskModal} />
      </div>
    );
  }

  if (isRouteTaskPage) {
    return (
      <TaskStickerStylesProvider styles={taskSettings.stickerStyles}>
        <div className="min-h-screen bg-slate-50">
        {routeTaskState ? (
          <TaskCardComponent
            key={`page-${routeTaskState.task!.id}-${routeTaskState.mode}-${currentUserId}-${routeTaskState.recoveredApproval ? routeTaskState.task?.updatedAt ?? 'reloaded' : 'initial'}`}
            presentation="page"
            state={routeTaskState}
            openChatInitially={openRouteTaskChat}
            initialChatMessageId={openRouteTaskChat ? routeTaskChatMessageId : undefined}
            calendarView={shouldUseCalendarVisibility}
            calendarConflictPolicy={calendarConflictPolicy}
            assignees={assignees}
            assigneesAllowed={canReadTaskAssignees}
            assigneesLoading={assigneeSnapshot.loading}
            assigneesError={assigneeSnapshot.error}
            onRetryAssignees={assigneeSnapshot.refresh}
            captureAssignees={assigneeSnapshot.capture}
            caseReferenceScope={caseReferenceScope}
            wizardReferenceScope={wizardReferenceScope}
            clients={clients}
            legalEntities={legalEntities}
            counterpartyOptions={counterpartyOptions}
            canViewCases={canViewCases}
            currentUserId={currentUserId}
            currentUserName={currentUserName}
            userTimeZoneId={currentTimeZoneId}
            isAdminUser={isAdminUser}
            taskSettings={taskSettings}
            notificationDefaults={taskNotificationDefaults}
            canSwitchToEdit={canEditModalTask}
            canCompleteTask={canCompleteModalTask}
            canDeleteTask={canDeleteModalTask}
            canDuplicateTask={canCreateTasks}
            canSendFilesToYandexDisk={canSendTaskFilesToYandexDisk}
            externalUploadStatusRevision={externalUploadStatusRevision}
            onOpenClient={onOpenClient}
            onOpenCase={onOpenCase}
            onOpenLegalEntity={onOpenLegalEntity}
            onClose={closeTaskModal}
            onEnableEdit={() => setModal((current) => current?.task ? { ...current, mode: 'edit' } : current)}
            onSave={handleSave}
            onTaskUpdated={handleTaskUpdated}
            onResultSave={handleResultSave}
            onCompleteWithoutApproval={completeCardWithoutApproval}
            onApprovalDecision={handleApprovalDecision}
            onReviewDeadlineChange={openDeadlineChangeDecisionPrompt}
            onDeadlineRequestsLoaded={(id, requests) => {
              if (!deadlineChangeDecisionPrompt || deadlineChangeDecisionSaving || deadlineChangeDecisionPrompt.task.id !== id) return;
              const { task, request } = deadlineChangeDecisionPrompt;
              const fresh = requests.find(item => item.id === request.id);
              if (!fresh || !canReviewDeadlineRequest(task, fresh, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges)) {
                resetDeadlineChangeDecisionPrompt();
              } else {
                setDeadlineChangeDecisionPrompt({ task, request: fresh });
              }
            }}
            onReviewApproval={(task, participant) => {
              openApprovalDecisionPrompt(task, participant);
            }}
            onDelete={handleDelete}
            onDuplicate={handleDuplicateTask}
          />
        ) : (
          <div className="mx-auto max-w-5xl p-4 sm:p-6 lg:p-8">
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
              <div className="mx-auto inline-block h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-slate-900" />
              <p className="mt-4 text-sm text-slate-600">Загружаем карточку задачи...</p>
            </div>
          </div>
        )}
        {taskDecisionDialogs}
        </div>
      </TaskStickerStylesProvider>
    );
  }

  return (
    <TaskStickerStylesProvider styles={taskSettings.stickerStyles}>
      <div className={embedded ? 'bg-transparent' : 'min-h-screen bg-slate-50'}>
      <div data-testid="task-journal-shell" className={embedded ? 'w-full min-w-0' : 'w-full min-w-0 p-3 sm:p-4 lg:p-4'}>
        <section className="mb-3">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">
                {contextTitle ? 'Задачи клиента' : 'Рабочий контроль'}
              </div>
              <h1 className="mt-2 text-3xl font-semibold text-slate-900">{pageTitle}</h1>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
                {pageDescription}
              </p>
            </div>

            <div className="flex min-w-0 max-w-full flex-wrap gap-2">
              {isAdminUser && !embedded && mode === 'journal' && (viewMode === 'calendar' || viewMode === 'timeline') ? (
                <a
                  href={CALENDAR_TASK_VISIBILITY_SETTINGS_HREF}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  title="Общая настройка показа выполненных задач для всех сотрудников"
                >
                  <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Выполненные и отменённые задачи в календарях
                </a>
              ) : null}
              {canExportTasks ? (
                <>
                  <button
                    type="button"
                    onClick={handleExport}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePlanningReportExport('word')}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <FileText className="h-4 w-4" />
                    Word
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePlanningReportExport('pdf')}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <FileText className="h-4 w-4" />
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePlanningReportExport('html')}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    HTML
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCalendarExport()}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <CalendarDays className="h-4 w-4" />
                    ICS
                  </button>
                  <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-semibold text-slate-700">
                    <Bell className="h-4 w-4 text-slate-500" />
                    <SystemSelect
                      value={icsReminderPreset}
                      onChange={(event) => setIcsReminderPreset(event.target.value as IcsReminderPreset)}
                      data-testid="task-ics-reminder-preset"
                      className="bg-transparent text-sm font-semibold text-slate-700 outline-none"
                    >
                      {ICS_REMINDER_PRESET_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </SystemSelect>
                  </label>
                </>
              ) : null}
              {!isApprovalsMode && canCreateTasks ? (
                <>
                  <button
                    type="button"
                    onClick={() => setTemplatesPanelOpen((current) => !current)}
                    aria-pressed={templatesPanelOpen}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
                      templatesPanelOpen
                        ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <ClipboardList className="h-4 w-4" />
                    Шаблоны
                  </button>
                  <button
                    type="button"
                    onClick={openQuickTaskCreate}
                    className="inline-flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 transition hover:bg-amber-100"
                    title="Создать внутреннюю задачу без выбора клиента и дела"
                  >
                    <Clock3 className="h-4 w-4" />
                    Быстрая задача
                  </button>
                  <button
                    type="button"
                    onClick={openTaskCreate}
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800"
                  >
                    <Plus className="h-4 w-4" />
                    Добавить задачу
                  </button>
                </>
              ) : null}
            </div>
          </div>
        </section>

        {calendarViewUnavailable ? (
          <p role="status" className="mb-3 text-sm text-slate-600">
            Календарь задач недоступен для вашей роли. Открыт список задач.
          </p>
        ) : null}

        {viewMode !== 'list' && calendarLoadError ? (
          <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            Не удалось полностью обновить задачи. Показанные данные могут быть неполными или устаревшими.
            <button type="button" onClick={() => void refreshTasks()} className="font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">Повторить загрузку</button>
          </div>
        ) : null}

        {viewMode === 'list' && taskListLoadError ? (
          <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            Не удалось обновить журнал задач. Показанные данные могут быть неполными или устаревшими.
            <button type="button" onClick={() => void refreshTasks()} disabled={loading || search !== debouncedSearch} className="font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50">Повторить загрузку</button>
          </div>
        ) : null}

        {offlineCalendarEnabled && shouldUseOfflineCalendar ? (
          <section className={`mb-3 flex flex-col gap-3 rounded-xl border px-3 py-3 sm:flex-row sm:items-center sm:justify-between ${
            offlineCalendarSnapshot
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-sky-200 bg-sky-50 text-sky-950'
          }`}>
            <div className="flex min-w-0 items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="text-sm font-semibold">
                  {offlineCalendarSnapshot ? 'Офлайн-календарь · только просмотр' : 'Офлайн-календарь подготовлен'}
                </div>
                <div className="mt-0.5 text-xs leading-5 opacity-80">
                  {offlineCalendarSnapshot
                    ? `Данные сохранены ${new Date(offlineCalendarSnapshot.syncedAt).toLocaleString('ru-RU')}. Срок действия — до ${new Date(offlineCalendarSnapshot.expiresAt).toLocaleString('ru-RU')}.`
                    : 'Хранится не более 1000 событий на 7 дней. Документы, комментарии и результаты задач не сохраняются.'}
                </div>
              </div>
            </div>
            {!offlineCalendarSnapshot ? (
              <label className="inline-flex shrink-0 items-center gap-2 text-xs font-semibold">
                <SystemCheckbox
                  role="switch"
                  checked={offlineCalendarTrustedDevice}
                  onChange={(event) => void handleOfflineCalendarTrustedDeviceChange(event.target.checked)}
                  aria-label="Сохранять названия задач на доверенном устройстве"
                />
                Доверенное устройство: сохранять названия
              </label>
            ) : (
              <span className="shrink-0 rounded-full bg-white/70 px-2.5 py-1 text-xs font-semibold">
                {offlineCalendarSnapshot.trustedDevice ? 'Названия сохранены' : 'Данные обезличены'}
              </span>
            )}
          </section>
        ) : null}

        {templatesPanelOpen && !isApprovalsMode ? (
          <TaskTemplatesPanel
            assignees={assigneeOptions}
            canCreate={canCreateTasks}
            canEdit={canEditTasks}
            canDelete={canDeleteTasks}
            onUseTemplate={openTaskCreateFromTemplate}
          />
        ) : null}

        {!calendarSelectionUnavailable ? <section className="mb-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Активные"
            value={stats.active}
            icon={ClipboardList}
            tone="blue"
            active={metricFilter === 'active'}
            onClick={() => handleMetricFilterClick('active')}
          />
          <MetricCard
            label="Просрочены"
            value={stats.overdue}
            icon={TimerReset}
            tone="rose"
            active={metricFilter === 'overdue'}
            onClick={() => handleMetricFilterClick('overdue')}
          />
          <MetricCard
            label="Сегодня"
            value={stats.today}
            icon={CalendarClock}
            tone="emerald"
            active={metricFilter === 'today'}
            onClick={() => handleMetricFilterClick('today')}
          />
          <MetricCard
            label="Высокий приоритет"
            value={stats.high}
            icon={AlarmClock}
            tone="amber"
            active={metricFilter === 'highPriority'}
            onClick={() => handleMetricFilterClick('highPriority')}
          />
        </section> : null}

        {isAdminUser && !offlineCalendarSnapshot && (viewMode === 'calendar' || viewMode === 'timeline') ? (
          <TaskCalendarSelection
            selection={calendarSelection}
            assignees={assigneeOptions}
            loading={assigneeSnapshot.loading}
            error={assigneeSnapshot.error}
            onRetry={() => void assigneeSnapshot.refresh()}
            onChange={(selection) => { setAssigneeFilter('all'); setCalendarSelection(selection); }}
          />
        ) : null}
        <div className="mb-3 min-w-0 max-w-full rounded-xl border border-slate-200 bg-white p-3" data-testid="task-filters-and-views">
          <button
            type="button"
            onClick={() => {
              const next = !filtersPanelCollapsed;
              setFiltersPanelCollapsed(next);
              writeTaskFiltersPanelCollapsed(currentUserId, next);
            }}
            aria-expanded={!filtersPanelCollapsed}
            aria-controls={filtersPanelId}
            data-testid="task-filters-toggle"
            className="flex w-full items-center gap-2 rounded text-left text-sm font-semibold text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            {filtersPanelCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            Фильтры и представления
          </button>
          {filtersPanelCollapsed ? (
            <div aria-label="Действующие фильтры задач" className="mt-2 flex flex-wrap gap-1.5 text-xs text-slate-600">
              {activeFilterLabels.length > 0 ? activeFilterLabels.map((label) => (
                <span key={label} className="max-w-full break-words rounded-md bg-slate-100 px-2 py-1">{label}</span>
              )) : <span>Без ограничений</span>}
            </div>
          ) : null}
          <div id={filtersPanelId} hidden={filtersPanelCollapsed} className="mt-3">
        <section className="mb-4 flex min-w-0 max-w-full flex-wrap items-center justify-between gap-3">
          {!untriagedOnly ? <div className="flex max-w-full flex-wrap overflow-x-auto rounded-xl bg-slate-100 p-1" data-testid="task-quick-filter-row">
            {QUICK_FILTER_OPTIONS.map(({ value, label, description, icon: Icon }) => (
              <button
                key={value}
                type="button"
                data-testid={`task-quick-filter-${value}`}
                aria-pressed={quickFilter === value}
                title={description}
                onClick={() => handleQuickFilterChange(value)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${
                  quickFilter === value
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div> : null}

          <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
            <SystemSelect
              value={selectedSavedViewId}
              onChange={(event) => handleSavedViewSelect(event.target.value)}
              aria-label="Сохраненные представления задач"
              data-testid="task-saved-view-select"
              className="h-10 min-w-[220px] max-w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
            >
              <option value="">Сохраненные представления</option>
              {savedViews.map((view) => (
                <option key={view.id} value={view.id}>{view.name}</option>
              ))}
            </SystemSelect>

            <button
              type="button"
              onClick={handleSaveCurrentView}
              data-testid="task-save-view"
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
            >
              <Bookmark className="h-4 w-4" />
              Сохранить вид
            </button>

            <button
              type="button"
              onClick={handleDeleteCurrentView}
              disabled={!selectedSavedViewId}
              data-testid="task-delete-view"
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-500 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              Удалить
            </button>

            {metricFilter !== 'none' ? (
              <button
                type="button"
                onClick={() => setMetricFilter('none')}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
              >
                <X className="h-4 w-4" />
                {METRIC_FILTER_LABELS[metricFilter]}
              </button>
            ) : null}
          </div>
        </section>

        {!untriagedOnly ? (
          <details className="mb-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600" data-testid="task-role-guide">
            <summary className="cursor-pointer font-semibold text-slate-700">Как работают наблюдатель и согласующий?</summary>
            <div className="mt-2 grid gap-2 border-t border-slate-100 pt-2 sm:grid-cols-2">
              <p><strong className="text-slate-800">Наблюдатель</strong> следит за доступной ему задачей и может получать общие уведомления о её изменениях. Эта роль сама по себе не даёт права редактировать или завершать задачу и не требует решения по согласованию.</p>
              <p><strong className="text-slate-800">Согласующий</strong> получает запрос, когда наступает его очередь: тогда он может согласовать результат или вернуть задачу с замечанием. «Я согласую» показывает задачи, где вы указаны согласующим, а раздел «Согласования» — те, где решение требуется сейчас.</p>
              <p className="sm:col-span-2">Уведомления зависят от каналов задачи и ваших личных настроек. «На контроле» — отметка задачи, а не отдельная роль и не право согласовать её.</p>
            </div>
          </details>
        ) : null}

        <section className="mb-6 min-w-0 max-w-full space-y-3" data-testid="task-filters-panel">
          <div
            className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-[minmax(240px,1fr)_repeat(5,minmax(140px,190px))]"
            data-testid="task-main-filter-row"
          >
            <div
              className="relative"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setCounterpartySearchOpen(false);
                }
              }}
              data-testid="task-counterparty-search"
              data-selected-value={counterpartyFilter}
            >
              <div className="flex h-11 min-w-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white pl-3 pr-2 transition focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100">
                <Search className="h-4 w-4 shrink-0 text-slate-400" />
                {selectedFilterCounterparty ? (
                  <span
                    className="inline-flex min-w-0 max-w-[55%] shrink-0 items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700"
                    title={selectedFilterCounterparty.label}
                  >
                    <span className="truncate">{selectedFilterCounterparty.label}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setCounterpartyFilter('all');
                        setCaseFilter('all');
                      }}
                      className="shrink-0 rounded p-0.5 text-blue-400 transition hover:bg-blue-100 hover:text-blue-700"
                      aria-label={`Очистить контрагента ${selectedFilterCounterparty.label}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ) : null}
                <input
                  value={search}
                  onFocus={() => setCounterpartySearchOpen(true)}
                  onChange={(event) => {
                    if (event.target.value !== search) clearBulkSelection();
                    setSearch(event.target.value);
                    setCounterpartySearchOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setCounterpartySearchOpen(false);
                    } else if (event.key === 'Enter' && counterpartySearchOptions[0]) {
                      event.preventDefault();
                      setCounterpartyFilter(counterpartySearchOptions[0].value);
                      setCaseFilter('all');
                      setSearch('');
                      setCounterpartySearchOpen(false);
                    }
                  }}
                  placeholder={selectedFilterCounterparty
                    ? 'Поиск по делу или задаче'
                    : 'Поиск по контрагенту, делу или наименованию задачи'}
                  className="h-full min-w-0 flex-1 bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400"
                  aria-label="Поиск по контрагенту, делу или наименованию задачи"
                  aria-autocomplete="list"
                  aria-expanded={counterpartySearchOpen && counterpartySearchOptions.length > 0}
                />
              </div>
              {counterpartySearchOpen && counterpartySearchOptions.length > 0 ? (
                <div
                  role="listbox"
                  aria-label="Найденные контрагенты"
                  className="absolute left-0 right-0 top-full z-40 mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-2xl"
                >
                  {counterpartySearchOptions.map((counterparty) => (
                    <button
                      key={counterparty.value}
                      type="button"
                      role="option"
                      aria-selected={counterparty.value === counterpartyFilter}
                      onClick={() => {
                        setCounterpartyFilter(counterparty.value);
                        setCaseFilter('all');
                        setSearch('');
                        setCounterpartySearchOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-semibold text-slate-800 transition hover:bg-blue-50 focus:bg-blue-50 focus:outline-none"
                    >
                      <span className="truncate">{counterparty.label}</span>
                      {counterparty.value === counterpartyFilter ? <CheckCircle2 className="h-4 w-4 shrink-0 text-blue-600" /> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <SystemSelect
              value={effectiveStatusFilter}
              onChange={(event) => setStatusFilter(event.target.value as TaskStatusFilter)}
              disabled={Boolean(billingCategoryStatus)}
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Статус"
            >
              <option value="active">Активные без закрытых</option>
              <option value="all">Все статусы</option>
              <option value="overdue">Просроченные</option>
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>

            <div className="min-w-0">
              <SystemSelect
                value={caseFilter}
                onChange={(event) => {
                  if (!canViewCases || filterClientCasesLoading || filterCasesError || !filterCasesOwner.capture()) return;
                  const value = event.target.value;
                  if (value === 'all' || caseFilterOptions.some(item => String(item.id) === value)) setCaseFilter(value);
                }}
                disabled={counterpartyFilter === 'all' || !canViewCases || filterClientCasesLoading || Boolean(filterCasesError)}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                aria-label="Фильтр по делу"
                data-testid="task-case-filter"
              >
                <option value="all">{counterpartyFilter === 'all' ? 'Сначала выберите контрагента' : 'Все дела контрагента'}</option>
                {caseFilter !== 'all' && !caseFilterOptions.some(item => String(item.id) === caseFilter) ? <option value={caseFilter}>Выбранное дело</option> : null}
                {caseFilterOptions.map((clientCase) => (
                  <option key={clientCase.id} value={String(clientCase.id)}>{clientCase.label}</option>
                ))}
              </SystemSelect>
              {canViewCases && filterCasesError ? <div role="alert" className="mt-1 text-xs text-rose-700">{extractDisplayErrorMessage(filterCasesError, 'Не удалось загрузить дела.')} <button type="button" onClick={() => void refreshFilterCases()} className="underline">Повторить загрузку дел фильтра</button></div> : null}
            </div>
            <SystemSelect
              value={assigneeFilter}
              onChange={(event) => setAssigneeFilter(event.target.value)}
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Исполнитель"
            >
              <option value="all">Все исполнители</option>
              {assigneeFilterOptions.map((assignee) => (
                <option key={assignee.id} value={String(assignee.id)}>{assignee.label}</option>
              ))}
            </SystemSelect>

            <SystemSelect
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value as TaskJournalType | 'all')}
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Тип задачи"
            >
              <option value="all">Все типы</option>
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>

            <SystemSelect
              value={priorityFilter}
              onChange={(event) => setPriorityFilter(event.target.value as TaskJournalPriority | 'all')}
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Приоритет"
              data-testid="task-priority-filter"
            >
              <option value="all">Все приоритеты</option>
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>
          </div>

          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between" data-testid="task-date-and-view-row">
            <div className="grid w-full gap-3 sm:grid-cols-2 xl:w-[380px] xl:shrink-0" data-testid="task-date-filter-row">
              <label className="relative block">
              <span className="pointer-events-none absolute left-3 top-1 text-[10px] font-semibold text-slate-400">Дата с</span>
              <SystemDateInput
                type="date"
                value={dateFromFilter}
                onChange={(event) => setDateFromFilter(event.target.value)}
                aria-label="Дата исполнения с"
                data-testid="task-date-from-filter"
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 pt-4 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              />
              </label>

              <label className="relative block">
              <span className="pointer-events-none absolute left-3 top-1 text-[10px] font-semibold text-slate-400">Дата по</span>
              <SystemDateInput
                type="date"
                value={dateToFilter}
                onChange={(event) => setDateToFilter(event.target.value)}
                aria-label="Дата исполнения по"
                data-testid="task-date-to-filter"
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 pt-4 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              />
              </label>
            </div>

            <div className="flex min-w-0 max-w-full flex-wrap justify-start gap-2 xl:justify-end" data-testid="task-view-controls">
            {viewMode !== 'timeline' ? (
              <div className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" data-testid="task-period-control">
                {(['day', 'week', 'month', 'all'] as PeriodMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setPeriodMode(mode)}
                    aria-pressed={periodMode === mode}
                    data-testid={`task-period-${mode}`}
                    className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${periodMode === mode ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {mode === 'day' ? 'День' : mode === 'week' ? 'Неделя' : mode === 'month' ? 'Месяц' : 'Весь период'}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" aria-label="Цветовая схема календаря задач">
              <span className="inline-flex items-center gap-1 px-2 text-sm font-semibold text-slate-500">
                <Palette className="h-4 w-4" />
                Цвет
              </span>
              {TASK_CALENDAR_COLOR_MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCalendarColorMode(option.value)}
                  aria-pressed={calendarColorMode === option.value}
                  data-testid={`task-color-mode-${option.value}`}
                  className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${calendarColorMode === option.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" aria-label="Стратегия конфликтов календаря задач">
              <span className="inline-flex items-center gap-1 px-2 text-sm font-semibold text-slate-500">
                <ShieldAlert className="h-4 w-4" />
                Конфликты
              </span>
              {TASK_CALENDAR_CONFLICT_POLICY_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCalendarConflictPolicy(option.value)}
                  aria-pressed={calendarConflictPolicy === option.value}
                  data-testid={`task-conflict-policy-${option.value}`}
                  className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${calendarConflictPolicy === option.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" aria-label="Порог предупреждений о загрузке календаря задач">
              <span className="inline-flex items-center gap-1 px-2 text-sm font-semibold text-slate-500">
                <AlarmClock className="h-4 w-4" />
                Загрузка
              </span>
              {TASK_CALENDAR_LOAD_WARNING_MODE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setCalendarLoadWarningMode(option.value)}
                  aria-pressed={calendarLoadWarningMode === option.value}
                  data-testid={`task-load-warning-${option.value}`}
                  className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${calendarLoadWarningMode === option.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" data-testid="task-view-mode-control">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-pressed={viewMode === 'list'}
                data-testid="task-view-list"
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${viewMode === 'list' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                <ListFilter className="h-4 w-4" />
                Список
              </button>
              <button
                type="button"
                onClick={() => setViewMode('board')}
                aria-pressed={viewMode === 'board'}
                data-testid="task-view-board"
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${viewMode === 'board' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                <LayoutGrid className="h-4 w-4" />
                Доска
              </button>
              {canViewTaskCalendar && (
                <>
                  <button
                    type="button"
                    onClick={() => setViewMode('calendar')}
                    aria-pressed={viewMode === 'calendar'}
                    data-testid="task-view-calendar"
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${viewMode === 'calendar' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    <CalendarDays className="h-4 w-4" />
                    Календарь
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('timeline')}
                    aria-pressed={viewMode === 'timeline'}
                    data-testid="task-view-timeline"
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition ${viewMode === 'timeline' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    <CalendarClock className="h-4 w-4" />
                    Нагрузка
                  </button>
                </>
              )}
            </div>
            </div>
          </div>
        </section>
          </div>
        </div>

        {viewMode === 'list' ? (
          <TaskJournalColumnSettings
            settings={taskTableLayoutSettings}
            sortBy={sortBy}
            sortDir={sortDir}
            onSortSelect={(nextSortBy, nextSortDir) => {
              setSortBy(nextSortBy);
              setSortDir(nextSortDir);
            }}
          />
        ) : null}

        {billingAnalysisMode && !isApprovalsMode && (categorizedBillingTaskCount > 0 || (selectedBillingCategory && taskListSummary)) ? (
          <TaskBillingAnalysisPanel
            billingAnalysis={billingAnalysis}
            unbilledEntry={Boolean(initialBillingFilter)}
            billingFilter={selectedBillingCategory}
            showingAllTasks={viewMode === 'list' && !selectedBillingCategory && statusFilter === 'all' && metricFilter === 'none'}
            responsibleName={taskSettings.financialDocumentsResponsibleUserName}
            selectedCount={selectedTasksForInvoice.length}
            canCreateInvoice={Boolean(onCreateInvoiceDraft) && !selectedTasks.some(task => task.status === 'cancelled')}
            canReconcile={canReconcile}
            showReconciliation={canReadReconciliation}
            onBillingFilterClick={handleBillingFilterClick}
            onShowAllTasks={showAllBillingTasks}
            onCreateInvoice={() => createInvoiceFromTasks(selectedTasks)}
            onReconcile={() => {
              if (canReconcile && reconciliationAnchor) {
                openBillingReconciliation(reconciliationAnchor, selectedTasksForInvoice.map(task => task.id));
              }
            }}
          />
        ) : null}
        {activeReconciliation ? (
          <TaskBillingReconciliation
            isAdmin={isAdminUser}
            allowActualInvoicesWithoutCase={taskSettings.allowActualInvoicesWithoutCase}
            anchor={activeReconciliation.anchor}
            initialIds={activeReconciliation.initialIds}
            fixedSelection={activeReconciliation.fixedSelection}
            requireBillingPreview={Boolean(initialBillingFilter)}
            identityKey={reconciliationScope}
            canLink={isAdminUser || permissions.accounts.canEdit}
            canCreate={!activeReconciliation.review && Boolean(onCreateInvoiceDraft)}
            canEdit={!activeReconciliation.review && (isAdminUser || permissions.tasks.canEdit || permissions.tasks.canEditOthers)}
            canEditTask={task => !isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, permissions.tasks)}
            returningToBilling={Boolean(activeReconciliation.review)}
            onChanged={onTaskBillingChanged}
            onCreate={selection => { if (createInvoiceFromTasks(selection)) setBillingReconciliation(null); }}
            onClose={() => {
              setBillingReconciliation(null);
              activeReconciliation.review?.resume();
            }}
          />
        ) : null}
        {billingAnalysisMode && !isApprovalsMode && !loading && !taskListLoadError && categorizedBillingTaskCount === 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600">
            <p role="status">Нет задач для анализа оплаты по текущим фильтрам.</p>
            {!selectedBillingCategory && statusFilter !== 'all' ? (
              <button type="button" onClick={showAllBillingTasks} className="font-semibold text-blue-700 underline">Все задачи</button>
            ) : null}
          </div>
        ) : null}

        {viewMode === 'list' && !isApprovalsMode && selectedTasksForBulk.length > 0 && !hasInvoiceOnlySelection ? (
          <TaskBulkActionsPanel
            key={bulkDraftScope}
            currentUserId={currentUserId}
            taskSettings={taskSettings}
            deadlinePolicyReady={taskSettingsReady}
            onRetryDeadlinePolicy={taskSettingsLoadError ? () => void refreshTaskMetadata() : undefined}
            selectedTasks={selectedTasksForBulk}
            canChangeAuthor={isAdminUser}
            authorsReady={canReadTaskAssignees && !assigneeSnapshot.loading && !assigneeSnapshot.error}
            canViewCases={canViewCases}
            canChooseClient={canViewClients || canViewLegalEntities}
            counterpartyOptions={counterpartyOptions}
            assignees={assigneeOptions}
            saving={bulkSaving || bulkBilling.busy}
            deleting={bulkDeleting}
            canDelete={canDeleteTasks}
            requiresCompletionApproval={selectedTasksForBulk.some((task) => requiresTaskCompletionApproval(task, taskSettings, currentUserId))}
            onApply={handleBulkUpdate}
            onDelete={handleBulkDelete}
            onClear={clearBulkSelection}
            onBilling={bulkBilling.beginSelection}
          />
        ) : null}

        {!embedded && !isApprovalsMode && canCreateTasks && canViewCases && taskSettings.caseInactivityAutomationEnabled ? (
          <TaskAutomationPanel
            currentUserId={currentUserId}
            candidates={automationCandidates}
            summary={automationSummary}
            activeState={automationStateFilter}
            search={automationSearch}
            loadingPage={automationPageLoading}
            loadingMore={automationLoadingMore}
            loadError={automationLoadError}
            summaryLoadError={automationSummaryLoadError}
            lastRefreshedAt={automationLastRefreshedAt}
            creatingCaseId={creatingAutomationCaseId}
            creatingAll={creatingAutomationAll}
            creationLimit={taskSettings.caseInactivityLimit}
            onCreate={createAutomationTask}
            onCreateManual={openTaskCreateForAutomationCandidate}
            onCreateAll={createAllAutomationTasks}
            onLoadMore={loadMoreAutomationCandidates}
            onRetry={retryAutomationCandidates}
            onRefresh={() => requestAutomationCandidatesReload(automationCandidates.length > 0)}
            onSearchChange={changeAutomationSearch}
            onStateChange={changeAutomationStateFilter}
            onOpenCase={onOpenCase}
          />
        ) : null}

        {viewMode === 'list' ? (
          <div>
          <div className={`mb-2 flex flex-wrap items-center gap-2 ${pinTableHeader ? 'sticky top-[calc(4rem+1px)] z-10 bg-slate-50 py-1' : ''}`}>
            <label className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-500 focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100">
              <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
              <input
                value={search}
                onChange={(event) => {
                  if (event.target.value !== search) clearBulkSelection();
                  setSearch(event.target.value);
                  setCounterpartySearchOpen(false);
                }}
                aria-label="Поиск задач над таблицей"
                placeholder="Поиск по контрагенту, делу или задаче"
                className="min-w-0 flex-1 bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400"
              />
            </label>
            {!embedded ? (
              <label className="flex min-h-10 shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">
                <SystemCheckbox
                  checked={pinTableHeader}
                  onChange={(event) => changeTableHeaderPin(event.target.checked)}
                />
                Закрепить шапку
              </label>
            ) : null}
          </div>
          {loading ? (
            <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-500 shadow-sm">
              Загружаем журнал задач...
            </div>
          ) : (
          <>
            <TaskTable
              tasks={filteredTasks}
              highlightedTaskId={highlightedTaskId}
              currentUserId={currentUserId}
              isAdminUser={isAdminUser}
              taskSettings={taskSettings}
              taskPermissions={permissions.tasks}
              selectedTaskIds={selectedTaskIds}
              selectableTaskIds={selectableTaskIds}
              allVisibleSelected={allVisibleBulkSelected}
              onOpenClient={onOpenClient}
              onOpenCase={onOpenCase}
              onOpenLegalEntity={onOpenLegalEntity}
              onToggleTaskSelection={toggleTaskSelection}
              onToggleAllVisibleSelection={toggleAllVisibleSelection}
              onEdit={openTaskEditor}
              onDelete={handleDelete}
              canDeleteTasks={canDeleteTasks}
              onStatusChange={setTaskStatus}
              onToggleControl={toggleTaskControl}
              onDone={handleQuickTaskCompletion}
              onReviewDeadlineChange={openDeadlineChangeDecisionPrompt}
              onReviewApproval={openApprovalDecisionPrompt}
              sortBy={sortBy}
              sortDir={sortDir}
              onSortChange={handleSortChange}
              layoutSettings={taskTableLayoutSettings}
              timeZoneId={effectiveTaskJournalTimeZoneId}
              headerPinned={pinTableHeader}
            />
            <TablePagination
              page={taskPage}
              totalPages={Math.max(1, Math.ceil(taskListTotal / taskTableLayoutSettings.pageSize))}
              totalItems={taskListTotal}
              pageSize={taskTableLayoutSettings.pageSize}
              pageSizeOptions={[10, 25, 50, 100]}
              onPageChange={(page) => {
                if (page === taskPage || bulkBilling.busy || debouncedSearch !== search) return;
                setSelectedTaskIds(new Set());
                setTasks([]);
                setLoading(true);
                setTaskPageState({ filterKey: listFilterKey, page });
              }}
              onPageSizeChange={taskTableLayoutSettings.setPageSize}
              className="mt-2 rounded-xl border border-slate-200"
              recordsLabel="Задач найдено"
            />
          </>
          )}
          </div>
        ) : viewMode === 'board' ? (
          <div>
            <div className="mb-3 flex flex-wrap items-center gap-2" aria-label="Группировка доски задач">
              <span className="text-sm font-semibold text-slate-700">Показать задачи:</span>
              <button
                type="button"
                onClick={() => setBoardGroupMode('due')}
                aria-pressed={boardGroupMode === 'due'}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition ${boardGroupMode === 'due' ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300'}`}
              >
                По срокам
              </button>
              <button
                type="button"
                onClick={() => { setBoardGroupMode('status'); setStatusFilter('all'); setPeriodMode('all'); }}
                aria-pressed={boardGroupMode === 'status'}
                className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition ${boardGroupMode === 'status' ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300'}`}
              >
                По статусу
              </button>
              <span className="text-xs text-slate-500">При смене статуса карточка перемещается между этапами доски «По статусу».</span>
            </div>
          <TaskBoard
            columns={boardColumns}
            highlightedTaskId={highlightedTaskId}
            currentUserId={currentUserId}
            isAdminUser={isAdminUser}
            taskSettings={taskSettings}
            taskPermissions={permissions.tasks}
            onEdit={openTaskEditor}
            onDone={handleQuickTaskCompletion}
            onAccept={(task) => void setTaskStatus(task, 'inProgress')}
            onReviewDeadlineChange={openDeadlineChangeDecisionPrompt}
            onReviewApproval={openApprovalDecisionPrompt}
            onOpenClient={onOpenClient}
            onOpenCase={onOpenCase}
            onOpenLegalEntity={onOpenLegalEntity}
            approvalQuickActionMode={taskSettings.approvalQuickActionMode}
            canCompleteTask={(task) => canCompleteTaskForCurrentUser(
              task,
              currentUserId,
              isAdminUser,
              taskSettings,
              permissions.tasks,
            )}
          />
          </div>
        ) : calendarSelectionUnavailable ? (
          <section role="status" className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-600" data-testid="task-calendar-selection-unavailable">
            {assigneeSnapshot.loading ? 'Загружаем выбранные календари сотрудников…' : 'Выбранные календари появятся после повторной загрузки списка сотрудников.'}
          </section>
        ) : viewMode === 'calendar' ? (
          <>
            {!embedded ? (
            <CaseCalendarEventsPanel
              events={visibleCaseCalendarEvents}
              summary={visibleCaseCalendarSummary}
              timeZoneId={effectiveTaskJournalTimeZoneId}
              loading={caseCalendarLoading}
              canExport={canExportCases}
              exporting={caseCalendarExporting}
              reminderPreset={icsReminderPreset}
              onReminderPresetChange={setIcsReminderPreset}
              onExport={() => void handleCaseCalendarExport()}
            />
            ) : null}
            <TaskCalendar
              tasks={calendarTasks}
              workloadUserIds={workloadUserIds}
              timeZoneId={effectiveTaskJournalTimeZoneId}
              mode={periodMode}
              colorMode={calendarColorMode}
              completedTaskCalendarAction={completedTaskCalendarAction}
              loadWarningMode={calendarLoadWarningMode}
              anchorDate={calendarAnchorDate}
              selectedDate={calendarSelectedDate}
              highlightedTaskId={highlightedTaskId}
              loading={loading}
              onPrevious={() => shiftCalendarPeriod(-1)}
              onNext={() => shiftCalendarPeriod(1)}
              onToday={resetCalendarPeriod}
              onSelectDate={setCalendarSelectedDate}
              onCreateDate={canCreateTasks ? openTaskCreateForDate : undefined}
              onMoveTask={handleCalendarTaskMove}
              onOpenMove={openCalendarMove}
              deadlinePolicyReady={taskSettingsReady}
              onResizeTask={handleCalendarTaskResize}
              onEdit={openTaskEditor}
              onDone={handleQuickTaskCompletion}
              onReviewApproval={openApprovalDecisionPrompt}
              currentUserId={currentUserId}
              isAdminUser={isAdminUser}
              taskSettings={taskSettings}
              taskPermissions={permissions.tasks}
              movingTaskId={calendarMovingTaskId}
              resizingTaskId={calendarResizingTaskId}
              readOnly={Boolean(offlineCalendarSnapshot)}
            />
          </>
        ) : (
          <>
            {!embedded ? (
            <CaseCalendarEventsPanel
              events={visibleCaseCalendarEvents}
              summary={visibleCaseCalendarSummary}
              timeZoneId={effectiveTaskJournalTimeZoneId}
              loading={caseCalendarLoading}
              canExport={canExportCases}
              exporting={caseCalendarExporting}
              reminderPreset={icsReminderPreset}
              onReminderPresetChange={setIcsReminderPreset}
              onExport={() => void handleCaseCalendarExport()}
            />
            ) : null}
            <TaskTimelineCalendar
              tasks={calendarTasks}
              workloadUserIds={workloadUserIds}
              timeZoneId={effectiveTaskJournalTimeZoneId}
              colorMode={calendarColorMode}
              completedTaskCalendarAction={completedTaskCalendarAction}
              anchorDate={calendarAnchorDate}
              highlightedTaskId={highlightedTaskId}
              loading={loading}
              assigneeFilter={assigneeFilter}
              onPrevious={() => shiftTimelineWeek(-1)}
              onNext={() => shiftTimelineWeek(1)}
              onToday={resetCalendarPeriod}
              onCreateDate={canCreateTasks ? openTaskCreateForDate : undefined}
              onMoveTask={handleTimelineTaskMove}
              onOpenMove={openCalendarMove}
              deadlinePolicyReady={taskSettingsReady}
              onEdit={openTaskEditor}
              onDone={handleQuickTaskCompletion}
              onReviewApproval={openApprovalDecisionPrompt}
              currentUserId={currentUserId}
              isAdminUser={isAdminUser}
              taskSettings={taskSettings}
              taskPermissions={permissions.tasks}
              movingTaskId={calendarMovingTaskId}
              readOnly={Boolean(offlineCalendarSnapshot)}
            />
          </>
        )}
      </div>

      {moveTarget ? (
        <TaskCalendarMoveDialog task={moveTarget} timeZoneId={effectiveTaskJournalTimeZoneId}
          busy={calendarMovingTaskId !== null} blockConflicts={calendarConflictPolicy === 'block'}
          onClose={() => setMoveDraft(null)}
          onMove={dueAt => void moveScheduledTask(moveTarget, dueAt, getCalendarDateForTaskValue(dueAt), viewMode === 'timeline')} />
      ) : null}

      {bulkBilling.hasDraft && !activeReconciliation?.review ? <button type="button" onClick={bulkBilling.begin} disabled={bulkBilling.busy}
        className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Открыть зафиксированный учёт задач</button> : null}
      {bulkBilling.error ? <p role="alert" className="text-sm text-rose-700">{bulkBilling.error}</p> : null}
      {bulkBilling.dialog}
      {modal && taskSettingsReady ? (
        <TaskCardComponent
          key={`${modal.task ? `edit-${modal.task.id}` : 'create'}-${currentUserId}-${modal.recoveredApproval ? modal.task?.updatedAt ?? 'reloaded' : 'initial'}`}
          presentation="modal"
          state={modal}
          calendarView={shouldUseCalendarVisibility}
          calendarConflictPolicy={calendarConflictPolicy}
          assignees={assignees}
          assigneesAllowed={canReadTaskAssignees}
          assigneesLoading={assigneeSnapshot.loading}
          assigneesError={assigneeSnapshot.error}
          onRetryAssignees={assigneeSnapshot.refresh}
          captureAssignees={assigneeSnapshot.capture}
          caseReferenceScope={caseReferenceScope}
          wizardReferenceScope={wizardReferenceScope}
          clients={clients}
          legalEntities={legalEntities}
          counterpartyOptions={counterpartyOptions}
          canViewCases={canViewCases}
          currentUserId={currentUserId}
          currentUserName={currentUserName}
          userTimeZoneId={currentTimeZoneId}
          isAdminUser={isAdminUser}
          taskSettings={taskSettings}
          notificationDefaults={taskNotificationDefaults}
          canSwitchToEdit={canEditModalTask}
          canCompleteTask={canCompleteModalTask}
          canDeleteTask={canDeleteModalTask}
          canDuplicateTask={canCreateTasks}
          canSendFilesToYandexDisk={canSendTaskFilesToYandexDisk}
          externalUploadStatusRevision={externalUploadStatusRevision}
          onOpenClient={onOpenClient}
          onOpenCase={onOpenCase}
          onOpenLegalEntity={onOpenLegalEntity}
          onClose={closeTaskModal}
          onEnableEdit={() => setModal((current) => current?.task ? { ...current, mode: 'edit' } : current)}
          onSave={handleSave}
          onTaskUpdated={handleTaskUpdated}
          onResultSave={handleResultSave}
          onCompleteWithoutApproval={completeCardWithoutApproval}
          onApprovalDecision={handleApprovalDecision}
          onReviewDeadlineChange={(task, request) => {
            closeTaskModal();
            openDeadlineChangeDecisionPrompt(task, request);
          }}
          onReviewApproval={(task, participant) => {
            closeTaskModal();
            openApprovalDecisionPrompt(task, participant);
          }}
          onDelete={handleDelete}
          onDuplicate={handleDuplicateTask}
        />
      ) : modal ? (
        <TaskCardSettingsGate presentation="modal" failed={taskSettingsLoadError}
          onRetry={() => void refreshTaskMetadata()} onClose={closeTaskModal} />
      ) : null}

      {creationWizard ? (
        <TaskBillingCreateWizard
          key={JSON.stringify([currentUserId, creationWizard.defaults])}
          checkContract={taskSettings.requireContractOnTaskCreation}
          referenceScope={wizardReferenceScope}
          canContinue={canCreateTasks && (isAdminUser || permissions.tasks.canView)}
          counterpartyOptions={counterpartyOptions}
          initialDefaults={creationWizard.defaults}
          autoLoadBilling={creationWizard.autoLoadBilling}
          canViewCases={canViewCases}
          onCancel={() => setCreationWizard(null)}
          onContinue={(defaults) => {
            setCreationWizard(null);
            setModal({ mode: 'create', dueAt: creationWizard.dueAt, defaults });
            setHighlightedTaskId(null);
            onRouteTaskChange?.(null);
          }}
        />
      ) : null}
      {quickCreateOpen ? (
        <QuickTaskCreateModal
          saving={quickCreateSaving}
          onCancel={() => setQuickCreateOpen(false)}
          onSubmit={(values) => void handleQuickTaskCreate(values)}
        />
      ) : null}
      {completionPromptTask ? (
        <TaskCompletionResultPrompt
          key={completionPromptTask.id}
          task={completionPromptTask}
          statusOnly
          forApproval={completionTarget !== 'done'}
          preview={listPreview}
          canUseException={listExceptionAllowed}
          result={completionPromptResult}
          error={completionPromptError}
          saving={completionPromptSaving}
          onResultChange={(value) => {
            setCompletionPromptResult(value);
            if (completionPromptError) setCompletionPromptError(null);
          }}
          requireCompletionResult={requireCompletionResult}
          onSubmit={submitCompletionPrompt}
          onClose={() => { if (!completionPromptSaving) setCompletionPromptTask(null); }}
        />
      ) : null}
      {taskDecisionDialogs}
      </div>
    </TaskStickerStylesProvider>
  );
}

function TaskCompletionResultPrompt({
  task,
  statusOnly,
  taskTitle,
  forApproval,
  preview,
  canUseException = false,
  withoutApproval = false,
  result,
  error,
  saving,
  requireCompletionResult,
  onResultChange,
  onSubmit,
  onClose,
}: {
  task?: TaskJournalItem;
  taskTitle?: string;
  statusOnly: boolean;
  forApproval: boolean;
  preview: CompletionPreview;
  canUseException?: boolean;
  withoutApproval?: boolean;
  result: string;
  error: string | null;
  saving: boolean;
  requireCompletionResult: boolean;
  onResultChange: (value: string) => void;
  onSubmit: (files: File[], reason?: string) => Promise<void>;
  onClose: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(withoutApproval ? '' : null);
  const [reasonError, setReasonError] = useState(false);
  const [resultError, setResultError] = useState(false);
  const submitting = useRef(false);
  const byException = reason !== null;
  const eyebrow = byException ? 'Завершение без согласования' : forApproval ? 'Отправка на согласование' : 'Завершение задачи';
  const submitLabel = byException ? 'Подтвердить завершение без согласования' : forApproval ? 'Отправить на согласование' : 'Завершить задачу';
  const keepsInBillingQueue = task?.billingStatus === 'unbilled' && (!forApproval || byException);
  // Status-only saves keep the stored result when the request has no text.
  const previousResult = task && isReturnedForResultReview(task) ? task.result.trim() : '';
  const keepsPreviousResult = Boolean(forApproval && (statusOnly || byException) && previousResult);
  const wouldReuseResult = keepsPreviousResult && !result.trim();
  const submitDisabled = saving || wouldReuseResult
    || (byException ? !canUseException : forApproval && shouldWaitForReviewer(preview));
  const submit = async () => {
    if (submitDisabled || submitting.current) return;
    if (byException && !reason.trim()) {
      setReasonError(true);
      return;
    }
    if (requireCompletionResult && !result.trim()) {
      setResultError(true);
      return;
    }
    submitting.current = true;
    try {
      await onSubmit(selectedFiles, reason?.trim());
    } finally {
      submitting.current = false;
    }
  };

  const selectFiles = (files: FileList | null) => {
    if (!files?.length) return;

    const incoming = Array.from(files);
    const invalidFile = incoming.find((file) => file.size <= 0 || file.size > MAX_TASK_COMPLETION_FILE_BYTES);
    if (invalidFile) {
      setFileError(
        invalidFile.size <= 0
          ? `Файл «${invalidFile.name}» пуст.`
          : `Файл «${invalidFile.name}» превышает допустимый размер 25 МБ.`,
      );
      return;
    }

    setFileError(null);
    setSelectedFiles((current) => {
      const known = new Set(current.map((file) => `${file.name}:${file.size}:${file.lastModified}`));
      return [
        ...current,
        ...incoming.filter((file) => !known.has(`${file.name}:${file.size}:${file.lastModified}`)),
      ];
    });
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={eyebrow}
      className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-900/40 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6">
      <div className="max-h-[calc(100vh-2rem)] w-full max-w-[min(42rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-600">{eyebrow}</p>
            <h2 className="mt-2 text-xl font-semibold text-slate-900">Добавить результат по задаче</h2>
            <p className="mt-2 line-clamp-2 text-sm text-slate-500">{task?.title ?? taskTitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
            aria-label="Закрыть окно результата"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {forApproval && !byException && preview ? (
          <div className="mt-3">
            <CompletionRouteNotice preview={preview} saving={saving}
              hasManualSteps={Boolean(task?.participants?.some((entry) => entry.role === 'approver' && entry.userId != null))}
              exceptionAction={canUseException ? (
                <button type="button" disabled={saving} onClick={() => setReason('')}
                  className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900">
                  Завершить без согласования
                </button>
              ) : null} />
          </div>
        ) : null}
        {keepsInBillingQueue ? (
          <div className="mt-4 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900" data-testid="task-completion-billing-notice">
            <WalletCards className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
            <div>
              <div className="font-semibold">Завершение не уберёт задачу из контроля оплаты</div>
              <p className="mt-1 leading-5 text-rose-800">Работа перейдёт в завершённые, но останется в очереди «Платные задачи без счёта», пока бухгалтер или ответственный не включит её в счёт.</p>
            </div>
          </div>
        ) : null}

        {byException ? (
          <label className="mt-4 block text-sm font-semibold text-slate-700">
            Причина завершения без согласования
            <textarea
              className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
              value={reason}
              maxLength={2000}
              rows={3}
              required
              disabled={saving}
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(false);
              }}
            />
          </label>
        ) : null}
        {reasonError ? <p role="alert" className="mt-1 text-sm text-rose-700">Укажите причину завершения без согласования.</p> : null}
        {byException && !canUseException ? <p role="alert" className="mt-1 text-sm text-rose-700">Завершение без согласования недоступно.</p> : null}
        <label className="mt-5 block text-sm font-semibold text-slate-700" htmlFor="task-completion-result">
          Результат
        </label>
        <textarea
          id="task-completion-result"
          value={result}
          onChange={(event) => {
            setResultError(false);
            onResultChange(event.target.value);
          }}
          className="mt-2 block w-full max-h-[40vh] min-h-[120px] resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50 sm:min-h-[160px]"
          rows={7}
          placeholder={TASK_COMPLETION_RESULT_HINT}
          autoFocus
          disabled={saving}
        />
        {wouldReuseResult ? (
          <p role="status" className="mt-2 text-sm text-amber-800">
            При пустом поле сохранится прежний результат. Введите новый текст или верните прежний и проверьте его.{' '}
            <button type="button" disabled={saving} onClick={() => onResultChange(previousResult)}
              className="font-semibold underline underline-offset-2">Вернуть прежний текст</button>
          </p>
        ) : (
          <p className="mt-2 text-sm text-slate-500">
            {requireCompletionResult || keepsPreviousResult ? TASK_COMPLETION_RESULT_HINT : 'Можно оставить пустым, если результат не требуется.'}
          </p>
        )}
        {task?.id ? (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              data-testid="task-completion-file-input"
              onChange={(event) => {
                selectFiles(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
              disabled={saving}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-blue-300 hover:text-blue-700 disabled:cursor-wait disabled:opacity-60"
              >
                <Paperclip className="h-4 w-4" />
                Прикрепить файл
              </button>
              <span className="text-xs text-slate-500">До 25 МБ на файл. Можно выбрать несколько файлов.</span>
            </div>
            {selectedFiles.length > 0 ? (
              <ul className="mt-3 space-y-2" aria-label="Файлы результата">
                {selectedFiles.map((file) => {
                  const key = `${file.name}:${file.size}:${file.lastModified}`;
                  return (
                    <li key={key} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                      <span className="min-w-0 truncate text-slate-700" title={file.name}>
                        {file.name} <span className="text-xs text-slate-400">({formatFileSize(file.size)})</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedFiles((current) => current.filter((item) => `${item.name}:${item.size}:${item.lastModified}` !== key))}
                        disabled={saving}
                        className="shrink-0 rounded-md p-1 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:cursor-wait disabled:opacity-60"
                        aria-label={`Убрать файл ${file.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {fileError ? <p className="mt-2 text-sm font-semibold text-rose-600">{fileError}</p> : null}
          </div>
        ) : null}
        {resultError ? <p role="alert" className="mt-2 text-sm font-semibold text-rose-600">
          {forApproval && !byException ? TASK_APPROVAL_RESULT_REQUIRED_MESSAGE : TASK_COMPLETION_RESULT_REQUIRED_MESSAGE}
        </p> : null}
        {error ? <p role="alert" className="mt-2 text-sm font-semibold text-rose-600">{error}</p> : null}

        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitDisabled}
            className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {saving ? 'Сохраняем...' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskDecisionSnoozeMenu({
  disabled,
  onSnooze,
}: {
  disabled?: boolean;
  onSnooze: (minutes: number) => void;
}) {
  return (
    <details className="relative">
      <summary
        className={`inline-flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 ${
          disabled ? 'pointer-events-none opacity-60' : ''
        }`}
      >
        <Clock3 className="h-3.5 w-3.5" />
        Отложить
      </summary>
      <div className="absolute right-0 z-10 mt-2 w-36 overflow-hidden rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
        {FORCED_TASK_SNOOZE_OPTIONS.map((option) => (
          <button
            key={option.minutes}
            type="button"
            onClick={() => onSnooze(option.minutes)}
            disabled={disabled}
            className="block w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {option.label}
          </button>
        ))}
      </div>
    </details>
  );
}

function TaskApprovalDecisionPrompt({
  state,
  revisionText,
  revisionDueAt,
  error,
  saving,
  onRevisionTextChange,
  onRevisionDueAtChange,
  onApprove,
  onApproveComplete,
  onApproveReturnToAssignee,
  onReturnToRevision,
  onSnooze,
}: {
  state: Exclude<ApprovalDecisionPromptState, null>;
  revisionText: string;
  revisionDueAt: string;
  error: string | null;
  saving: 'approve' | 'approveComplete' | 'approveReturn' | 'revision' | null;
  onRevisionTextChange: (value: string) => void;
  onRevisionDueAtChange: (value: string) => void;
  onApprove: () => void;
  onApproveComplete: () => void;
  onApproveReturnToAssignee: () => void;
  onReturnToRevision: () => void;
  onSnooze: (minutes: number) => void;
}) {
  const { task, participant } = state;
  const approvers = getOrderedApprovers(task);
  const isFinalApprover = approvers.every((item) => item === participant || item.approvalStatus === 'approved');
  const decisionDisabled = Boolean(saving) || error === APPROVAL_VERSION_CONFLICT;
  const resultText = task.result.trim() || 'Результат по задаче не заполнен.';

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-950/55 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6">
      <div
        className="max-h-[calc(100vh-2rem)] w-full max-w-[min(48rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-emerald-200 bg-white p-4 shadow-2xl sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-approval-decision-title"
        data-testid="task-approval-decision-prompt"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-700">Согласование задачи</p>
            <h2 id="task-approval-decision-title" className="mt-2 text-xl font-semibold text-slate-950">
              У вас задача на согласовании
            </h2>
            <p className="mt-2 line-clamp-2 text-sm text-slate-600">{task.title}</p>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Требует решения
            </span>
            <TaskDecisionSnoozeMenu disabled={Boolean(saving)} onSnooze={onSnooze} />
          </div>
        </div>

        <div className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 sm:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Согласующий</div>
            <div className="mt-1 font-semibold text-slate-900">{getParticipantDisplayName(participant) || 'Не указано'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Исполнитель</div>
            <div className="mt-1 font-semibold text-slate-900">{task.assigneeName || 'Не указан'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Постановщик</div>
            <div className="mt-1 font-medium">{task.authorName || 'Не указан'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Срок задачи</div>
            <div className="mt-1 font-medium">{formatDateTime(task.dueAt)}</div>
          </div>
        </div>

        {task.description ? (
          <div className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm leading-6 text-slate-700">
            <div className="mb-1 text-xs font-semibold uppercase text-slate-400">Описание задачи</div>
            <div className="whitespace-pre-wrap">{task.description}</div>
          </div>
        ) : null}

        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm leading-6 text-emerald-950">
          <div className="mb-1 text-xs font-semibold uppercase text-emerald-700">Результат исполнителя</div>
          <div className="whitespace-pre-wrap">{resultText}</div>
        </div>

        <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="task-approval-revision-due-at">
          Срок доработки
        </label>
        <SystemDateInput
          id="task-approval-revision-due-at"
          type="datetime-local"
          value={revisionDueAt}
          onChange={(event) => onRevisionDueAtChange(event.target.value)}
          className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
          disabled={Boolean(saving)}
          aria-label="Срок доработки"
        />
        <p className="mt-2 text-sm text-slate-500">
          Заполняется только при возврате на доработку. Если оставить пустым, срок задачи не изменится.
        </p>

        <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="task-approval-revision-comment">
          Комментарий для возврата на доработку
        </label>
        <textarea
          id="task-approval-revision-comment"
          value={revisionText}
          onChange={(event) => onRevisionTextChange(event.target.value)}
          className="mt-2 block w-full min-h-[104px] resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
          rows={4}
          placeholder="Если задача требует правок, укажите что именно нужно исправить."
          disabled={Boolean(saving)}
        />
        {error ? <p className="mt-2 text-sm font-semibold text-rose-600">{error}</p> : null}

        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onReturnToRevision}
            disabled={decisionDisabled}
            className="w-full rounded-xl border border-orange-200 bg-white px-4 py-2.5 text-sm font-semibold text-orange-700 transition hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {saving === 'revision' ? 'Возвращаем...' : 'Вернуть на доработку'}
          </button>
          {isFinalApprover ? (
            <>
              <button
                type="button"
                onClick={onApproveReturnToAssignee}
                disabled={decisionDisabled}
                className="w-full rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
              >
                {saving === 'approveReturn' ? 'Согласовываем...' : 'Согласовать и отправить исполнителю'}
              </button>
              <button
                type="button"
                onClick={onApproveComplete}
                disabled={decisionDisabled}
                className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
              >
                {saving === 'approveComplete' ? 'Согласовываем...' : 'Согласовать и завершить'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onApprove}
              disabled={decisionDisabled}
              className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
            >
              {saving === 'approve' ? 'Согласовываем...' : 'Согласовать'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function TaskDeadlineChangeDecisionPrompt({
  state,
  restricted,
  approvedDueAt,
  comment,
  error,
  saving,
  onApprovedDueAtChange,
  onCommentChange,
  onApprove,
  onReject,
  onSnooze,
}: {
  state: Exclude<DeadlineChangeDecisionPromptState, null>;
  restricted?: boolean;
  approvedDueAt: string;
  comment: string;
  error: string | null;
  saving: 'approve' | 'reject' | null;
  onApprovedDueAtChange: (value: string) => void;
  onCommentChange: (value: string) => void;
  onApprove: () => void;
  onReject: () => void;
  onSnooze: (minutes: number) => void;
}) {
  const { task, request } = state;
  const stale = isStaleDeadlineRequest(task, request, restricted);
  const rejectDisabled = Boolean(saving) || !comment.trim();

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-950/55 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6">
      <div
        className="max-h-[calc(100vh-2rem)] w-full max-w-[min(46rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="deadline-change-decision-title"
        data-testid="deadline-change-decision-prompt"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-700">Запрос переноса срока</p>
            <h2 id="deadline-change-decision-title" className="mt-2 text-xl font-semibold text-slate-950">
              У вас запросили перенос срока по задаче
            </h2>
            <p className="mt-2 line-clamp-2 text-sm text-slate-600">{task.title}</p>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
              <TimerReset className="h-3.5 w-3.5" />
              Требует решения
            </span>
            <TaskDecisionSnoozeMenu disabled={Boolean(saving)} onSnooze={onSnooze} />
          </div>
        </div>

        <div className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 sm:grid-cols-2">
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Запросил</div>
            <div className="mt-1 font-semibold text-slate-900">{request.requestedByName || 'Не указано'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Постановщик</div>
            <div className="mt-1 font-semibold text-slate-900">{request.reviewerName || task.authorName || 'Не указано'}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Текущий срок</div>
            <div className="mt-1 font-medium">{formatDateTime(request.actualDueAt ?? task.dueAt)}</div>
          </div>
          <div>
            <div className="text-xs font-semibold uppercase text-slate-400">Запрошенный исполнителем срок</div>
            <div className="mt-1 font-semibold text-blue-700">{formatDateTime(request.requestedDueAt)}</div>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-950">
          <span className="font-semibold">Причина переноса:</span> {request.reason || 'Не указана'}
        </div>

        <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="deadline-change-approved-due-at">
          Новый срок задачи
        </label>
        <SystemDateInput
          id="deadline-change-approved-due-at"
          type="datetime-local"
          value={approvedDueAt}
          onChange={(event) => onApprovedDueAtChange(event.target.value)}
          className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
          disabled={Boolean(saving) || stale}
          aria-label="Новый срок задачи"
          autoFocus
        />
        <p className="mt-2 text-sm text-slate-500">
          {stale
            ? 'Срок уже изменился. Укажите причину и нажмите «Отказать», чтобы закрыть прежний запрос.'
            : 'По умолчанию указана дата, которую запросил исполнитель. Ее можно изменить перед согласованием.'}
        </p>

        <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="deadline-change-decision-comment">
          Комментарий к решению
        </label>
        <textarea
          id="deadline-change-decision-comment"
          value={comment}
          onChange={(event) => onCommentChange(event.target.value)}
          className="mt-2 block w-full min-h-[96px] resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
          rows={4}
          placeholder="Для отказа укажите причину. Для согласования комментарий можно оставить пустым."
          disabled={Boolean(saving)}
        />
        {error ? <p className="mt-2 text-sm font-semibold text-rose-600">{error}</p> : null}

        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onReject}
            disabled={rejectDisabled}
            className="w-full rounded-xl border border-rose-200 bg-white px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {saving === 'reject' ? 'Отклоняем...' : 'Отказать'}
          </button>
          <button
            type="button"
            onClick={onApprove}
            disabled={Boolean(saving) || stale || !approvedDueAt}
            className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
          >
            {saving === 'approve' ? 'Согласовываем...' : 'Согласовать перенос'}
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskAutomationPanel({
  currentUserId,
  candidates,
  summary,
  activeState,
  search,
  loadingPage,
  loadingMore,
  loadError,
  summaryLoadError,
  lastRefreshedAt,
  creatingCaseId,
  creatingAll,
  creationLimit,
  onCreate,
  onCreateManual,
  onCreateAll,
  onLoadMore,
  onRetry,
  onRefresh,
  onSearchChange,
  onStateChange,
  onOpenCase,
}: {
  currentUserId: number | null;
  candidates: TaskJournalCaseAutomationCandidate[];
  summary: TaskJournalCaseAutomationSummary;
  activeState: AutomationCandidateStateFilter;
  search: string;
  loadingPage: boolean;
  loadingMore: boolean;
  loadError: string | null;
  summaryLoadError: string | null;
  lastRefreshedAt: string | null;
  creatingCaseId: number | null;
  creatingAll: boolean;
  creationLimit: number;
  onCreate: (candidate: TaskJournalCaseAutomationCandidate) => void;
  onCreateManual: (candidate: TaskJournalCaseAutomationCandidate) => void;
  onCreateAll: () => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onRefresh: () => void;
  onSearchChange: (value: string) => void;
  onStateChange: (state: AutomationCandidateStateFilter) => void;
  onOpenCase?: (caseId: number, clientId?: number | null) => void | Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(() => readTaskAutomationPanelCollapsed(currentUserId));
  const loadedSummary = summarizeAutomationCandidates(candidates);
  const effectiveSummary = summary.totalCount >= candidates.length
    ? { ...summary, criticalCount: summary.criticalCount ?? loadedSummary.criticalCount ?? 0 }
    : loadedSummary;
  const readyCount = effectiveSummary.readyCount;
  const actionableCount = activeState === 'critical'
    ? effectiveSummary.criticalCount ?? 0
    : activeState === 'waiting' || activeState === 'paused'
      ? 0
      : readyCount;
  const overview = AUTOMATION_CANDIDATE_OVERVIEW[activeState];
  const stateTotal = getAutomationCandidateStateCount(effectiveSummary, activeState);
  const hasMore = candidates.length < stateTotal;
  const orderedCandidates = [...candidates].sort((left, right) => {
    const rank = (candidate: TaskJournalCaseAutomationCandidate) => candidate.isEscalated
      ? 0
      : getAutomationCandidateState(candidate) === 'ready'
        ? 1
        : getAutomationCandidateState(candidate) === 'waiting'
          ? 2
          : 3;
    return rank(left) - rank(right) || (left.daysUntilControl ?? 0) - (right.daysUntilControl ?? 0);
  });
  const filteredCandidates = activeState === 'all'
    ? orderedCandidates
    : activeState === 'critical'
      ? orderedCandidates.filter((candidate) => candidate.isEscalated)
      : orderedCandidates.filter((candidate) => getAutomationCandidateState(candidate) === activeState);
  const visibleCandidates = expanded ? filteredCandidates : filteredCandidates.slice(0, 6);
  const toggleCollapsed = () => {
    setCollapsed((value) => {
      const next = !value;
      writeTaskAutomationPanelCollapsed(currentUserId, next);
      return next;
    });
  };

  return (
    <section
      data-automation-active-state={activeState}
      data-automation-collapsed={collapsed ? 'true' : 'false'}
      className={`pp-automation-panel mb-4 rounded-2xl border p-3 shadow-sm ${activeState === 'critical' ? 'pp-automation-panel-critical' : ''}`}
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 flex-1">
          <div className="pp-automation-panel-kicker text-xs font-semibold uppercase tracking-[0.16em]">Автоконтроль дел</div>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">{overview.title}</h2>
          {!collapsed ? <p className="mt-1 text-sm text-slate-600">{overview.description}</p> : null}
          {!collapsed && effectiveSummary.nextStateChangeAt ? (
            <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-amber-900">
              <CalendarClock className="h-3.5 w-3.5 shrink-0" />
              Ближайшее изменение состояния: {getAutomationNextStateChangeLabel(effectiveSummary.nextStateChangeKind)} — {formatDateTime(effectiveSummary.nextStateChangeAt)}
            </div>
          ) : null}
          {!collapsed && lastRefreshedAt ? (
            <div className="mt-1.5 text-xs text-slate-500">
              Данные обновлены: {formatDateTime(lastRefreshedAt)}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          <div
            aria-label={`${overview.countLabel}: ${stateTotal}`}
            className="pp-automation-panel-count inline-flex w-fit items-center gap-2 rounded-full border px-3 py-1 text-sm font-semibold"
          >
            <ClipboardList className="h-4 w-4" />
            {stateTotal}
          </div>
          {collapsed && activeState !== 'critical' ? (
            <div aria-label={summaryLoadError ? 'Критических дел: данные не обновлены' : `Критических дел: ${effectiveSummary.criticalCount ?? 0}`} className="inline-flex w-fit items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-3 py-1 text-sm font-semibold text-rose-700">
              Критические: {summaryLoadError ? 'данные не обновлены' : effectiveSummary.criticalCount ?? 0}
            </div>
          ) : null}
          {collapsed && (loadError || summaryLoadError) ? (
            <span role="status" className="text-xs font-medium text-amber-900">Данные автоконтроля требуют обновления</span>
          ) : null}
          {!collapsed ? (
            <>
              <button
                type="button"
                onClick={onRefresh}
                disabled={loadingPage}
                aria-label="Обновить очередь автоконтроля"
                className="inline-flex w-fit items-center gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm font-semibold text-amber-900 transition hover:border-amber-400 hover:bg-amber-50 disabled:cursor-wait disabled:opacity-60"
              >
                {loadingPage ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {loadingPage ? 'Обновляем...' : 'Обновить'}
              </button>
              <button
                type="button"
                onClick={onCreateAll}
                disabled={creatingAll || loadingPage || Boolean(loadError) || actionableCount === 0}
                className="pp-automation-panel-action inline-flex w-fit items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Plus className="h-4 w-4" />
                {creatingAll
                  ? 'Создаем...'
                  : loadingPage
                    ? 'Обновляем очередь...'
                  : activeState === 'waiting'
                    ? 'Срок ещё не наступил'
                    : activeState === 'paused'
                      ? 'Создание приостановлено'
                      : actionableCount <= Math.max(1, creationLimit)
                        ? `${activeState === 'critical' ? 'Создать критические' : 'Создать наступившие'} (${actionableCount})`
                        : `${activeState === 'critical' ? 'Создать критические' : 'Создать наступившие'} (${Math.max(1, creationLimit)} из ${actionableCount})`}
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-controls="task-automation-panel-content"
            className="inline-flex w-fit items-center gap-2 rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900 transition hover:border-amber-500 hover:bg-amber-50"
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            {collapsed ? 'Развернуть' : 'Свернуть'}
          </button>
        </div>
      </div>

      <div id="task-automation-panel-content">
      {!collapsed ? (
        <>
      <label className="relative mt-3 block max-w-2xl">
        <span className="sr-only">Поиск в автоконтроле</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={search}
          maxLength={120}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Найти дело, контрагента или ответственного"
          className="w-full rounded-xl border border-amber-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
        />
      </label>

      <div className="mt-3 flex flex-wrap gap-2" aria-label="Состояния автоконтроля">
        {([
          ['all', 'Все', effectiveSummary.totalCount],
          ['critical', 'Критические', effectiveSummary.criticalCount ?? 0],
          ['ready', 'Пора создать', readyCount],
          ['waiting', 'Ожидают срока', effectiveSummary.waitingCount],
          ['paused', 'Приостановлены', effectiveSummary.pausedCount],
        ] as const).map(([state, label, count]) => (
          <button
            key={state}
            type="button"
            onClick={() => { onStateChange(state); setExpanded(false); }}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${activeState === state
              ? state === 'critical'
                ? 'pp-automation-critical-filter-active'
                : 'border-amber-500 bg-amber-600 text-white'
              : state === 'critical'
                ? 'pp-automation-critical-filter'
                : 'border-amber-200 bg-white text-amber-800 hover:bg-amber-100'}`}
          >
            {label}: {count}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-slate-500">Критические дела уже входят в общий счётчик «Пора создать».</p>

      {loadError ? (
        <div role="alert" className="mt-3 flex flex-col gap-3 rounded-xl border border-rose-300 bg-rose-50 px-3 py-3 text-rose-900 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
            <div>
              <div className="text-sm font-semibold">Очередь автоконтроля временно недоступна</div>
              <div className="mt-0.5 text-xs text-rose-800">{loadError}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onRetry}
            disabled={loadingPage}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-semibold text-rose-800 transition hover:bg-rose-100 disabled:cursor-wait disabled:opacity-60"
          >
            <Loader2 className={`h-4 w-4 ${loadingPage ? 'animate-spin' : ''}`} />
            {loadingPage ? 'Повторяем...' : 'Повторить загрузку'}
          </button>
        </div>
      ) : null}

      {!loadError && summaryLoadError ? (
        <div role="status" className="mt-3 flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-100/70 px-3 py-3 text-amber-950 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-2">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div>
              <div className="text-sm font-semibold">Уточняем общие счётчики</div>
              <div className="mt-0.5 text-xs text-amber-900">{summaryLoadError}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onRetry}
            disabled={loadingPage}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900 transition hover:bg-amber-50 disabled:cursor-wait disabled:opacity-60"
          >
            <Loader2 className={`h-4 w-4 ${loadingPage ? 'animate-spin' : ''}`} />
            {loadingPage ? 'Уточняем...' : 'Уточнить счётчики'}
          </button>
        </div>
      ) : null}

      <div className="mt-3 grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {visibleCandidates.map((candidate) => {
          const automationState = getAutomationCandidateState(candidate);
          const canCreateControlTask = automationState === 'ready';
          const isCreatingControlTask = canCreateControlTask && creatingCaseId === candidate.clientCaseId;
          const presentation = candidate.isEscalated
            ? AUTOMATION_CANDIDATE_PRESENTATION.critical
            : AUTOMATION_CANDIDATE_PRESENTATION[automationState];
          const suggestedAssigneeName = candidate.suggestedAssigneeUserId
            ? candidate.suggestedAssigneeName?.trim() || 'не определён'
            : 'не определён';
          const inferredFallbackAssignee = Boolean(
            candidate.suggestedAssigneeUserId
            && candidate.suggestedAssigneeUserId !== candidate.responsibleUserId,
          );
          const fallbackReason = candidate.responsibleUserId
            ? 'ответственный недоступен'
            : 'ответственный не назначен';
          const suggestedAssigneeHint = candidate.suggestedAssigneeSource === 'currentUser'
            ? `${fallbackReason} · вы будете исполнителем`
            : candidate.suggestedAssigneeSource === 'configuredDefault' ||
                (!candidate.suggestedAssigneeSource && inferredFallbackAssignee)
              ? `${fallbackReason} · резервный исполнитель`
              : '';
          const suggestedAssigneeTimeZoneId = candidate.suggestedAssigneeTimeZoneId?.trim() || '';
          const suggestedAssigneeTimeZoneLabel = suggestedAssigneeTimeZoneId
            ? USER_TIME_ZONE_OPTIONS.find((option) => option.value === suggestedAssigneeTimeZoneId)?.label
              || suggestedAssigneeTimeZoneId
            : '';
          const suggestedDueAtLabel = candidate.suggestedDueAt
            ? suggestedAssigneeTimeZoneId
              ? formatDateTimeInTimeZone(candidate.suggestedDueAt, suggestedAssigneeTimeZoneId)
              : formatDateTime(candidate.suggestedDueAt)
            : '';
          const responsibleVacationUntilLabel = formatIsoDateKey(candidate.responsibleVacationUntilDate);
          const avatarTone = AUTOMATION_CANDIDATE_AVATAR_TONES[Math.abs(candidate.clientCaseId) % AUTOMATION_CANDIDATE_AVATAR_TONES.length];

          return (
          <article
            key={candidate.clientCaseId}
            data-automation-state={automationState}
            data-automation-critical={candidate.isEscalated ? 'true' : undefined}
            className={`min-w-0 rounded-2xl border p-3 shadow-sm transition-shadow hover:shadow-md ${presentation.card}`}
          >
            <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
              <div className="flex min-w-0 max-w-full items-start gap-3">
                <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full ring-1 ${avatarTone}`}>
                  <UsersRound className="h-5 w-5" />
                </span>
                <div className="min-w-0 pt-0.5">
                  <div className="truncate text-sm font-bold leading-5 text-slate-900">{getAutomationCandidateOwnerName(candidate)}</div>
                  <div className="mt-0.5 truncate text-xs font-medium uppercase tracking-wide text-slate-500">{candidate.clientCaseTitle}</div>
                </div>
              </div>
              <span className={`max-w-full rounded-full px-2 py-1 text-xs font-semibold sm:shrink-0 ${presentation.badge}`}>
                {getAutomationCandidateStateLabel(candidate, automationState)}
              </span>
            </div>
            {candidate.isEscalated ? (
              <div className="pp-automation-critical-marker mt-3 inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold">
                Критический срок
              </div>
            ) : null}
            <div
              data-testid={`task-automation-explanation-${candidate.clientCaseId}`}
              className="mt-3 grid gap-2 text-sm"
            >
              <section className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-3" data-testid={`task-automation-reason-${candidate.clientCaseId}`}>
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-rose-600 ring-1 ring-rose-200">
                  <FileText className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-rose-700">Почему дело здесь</div>
                  <div className="mt-1 font-semibold leading-5 text-slate-800">{candidate.reason}</div>
                </div>
              </section>
              <section className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/90 px-3 py-3" data-testid={`task-automation-next-step-${candidate.clientCaseId}`}>
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200">
                  <MessageSquare className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-slate-600">Что произойдёт дальше</div>
                  <div className="mt-1 text-xs leading-5 text-slate-700">{getAutomationCandidateNextStep(candidate, automationState)}</div>
                </div>
              </section>
            </div>
            <div data-testid={`task-automation-responsible-${candidate.clientCaseId}`} className={`mt-2 flex items-center gap-2 rounded-xl px-2 py-2 text-xs font-semibold ${candidate.responsibleName?.trim() ? 'bg-blue-50 text-slate-700' : 'bg-amber-50 text-amber-800'}`}>
              <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${candidate.responsibleName?.trim() ? 'bg-blue-100 text-blue-600' : 'bg-amber-100 text-amber-700'}`}>
                <UsersRound className="h-3.5 w-3.5" />
              </span>
              <span>Ответственный: {candidate.responsibleName?.trim() || 'не назначен'}</span>
            </div>
            <div className="mt-2 grid gap-2 rounded-xl border border-slate-100 bg-slate-50/90 px-3 py-2.5 text-xs text-slate-600" data-testid={`task-automation-activity-${candidate.clientCaseId}`}>
              <div className="flex items-start gap-2">
                <History className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>
                  Последнее движение: {candidate.lastActivityAt ? formatDateTime(candidate.lastActivityAt) : 'не определено'}
                  {candidate.lastActivityAt ? ` · ${getAutomationActivitySourceLabel(candidate.lastActivitySource)}` : ''}
                </span>
              </div>
              <div className="flex items-start gap-2">
                <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>
                  {automationState === 'paused'
                    ? responsibleVacationUntilLabel
                      ? `Ответственный отсутствует до ${responsibleVacationUntilLabel} включительно`
                      : 'Следующий контроль появится после возобновления'
                    : `${automationState === 'ready' ? 'Срок контроля' : 'Следующий контроль'}: ${candidate.nextControlAt ? formatDateTime(candidate.nextControlAt) : 'не определён'}`}
                </span>
              </div>
            </div>
            <section
              data-testid={`task-automation-suggestion-${candidate.clientCaseId}`}
              className="mt-2 rounded-xl border border-amber-200 bg-amber-50/50 p-2.5"
            >
              <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.12em] text-amber-800">
                При создании задачи
              </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded-lg border border-amber-100 bg-white px-2.5 py-2 shadow-sm">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                      <UsersRound className="h-3.5 w-3.5 shrink-0" />
                      Исполнитель
                    </div>
                    <div className="mt-1 font-semibold text-slate-800">{suggestedAssigneeName}</div>
                    {suggestedAssigneeHint ? (
                      <div className="mt-0.5 text-[11px] font-medium text-slate-500">{suggestedAssigneeHint}</div>
                    ) : null}
                  </div>
                  <div className="rounded-lg border border-amber-100 bg-white px-2.5 py-2 shadow-sm">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                      <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                      Срок задачи
                    </div>
                    <div className="mt-1 font-semibold text-slate-800">{suggestedDueAtLabel || 'не определён'}</div>
                    {suggestedAssigneeTimeZoneLabel ? (
                      <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                        {suggestedAssigneeTimeZoneLabel}{suggestedAssigneeTimeZoneId ? ' · время исполнителя' : ''}
                      </div>
                    ) : null}
                  </div>
                </div>
            </section>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-xs text-slate-500">Закрытых задач: {candidate.completedTaskCount}</div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-700 bg-rose-600 px-2.5 py-1 text-xs font-bold text-white shadow-sm">
                  <XCircle className="h-3.5 w-3.5" />
                  Нет активных задач
                </span>
              </div>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                {onOpenCase ? (
                  <button
                    type="button"
                    onClick={() => void onOpenCase(candidate.clientCaseId, candidate.clientId ?? null)}
                    aria-label={`Открыть дело ${candidate.clientCaseTitle}`}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 sm:w-auto"
                  >
                    <Eye className="h-4 w-4" />
                    Открыть дело
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid={`task-automation-create-${candidate.clientCaseId}`}
                  disabled={isCreatingControlTask}
                  onClick={() => canCreateControlTask ? onCreate(candidate) : onCreateManual(candidate)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
                >
                  <Plus className="h-4 w-4" />
                  {isCreatingControlTask
                    ? 'Создаем...'
                    : canCreateControlTask
                      ? 'Создать контрольную задачу'
                      : 'Поставить задачу'}
                </button>
              </div>
            </div>
          </article>
          );
        })}
      </div>
      {!loadError && loadingPage && filteredCandidates.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-amber-200 bg-white/70 px-3 py-4 text-sm text-slate-600">
          Загружаем дела этой категории...
        </div>
      ) : !loadError && filteredCandidates.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-amber-200 bg-white/70 px-3 py-4 text-sm text-slate-600">
          В этой категории дел без активных задач нет.
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
        {!loadError || candidates.length > 0 ? (
          <span className="text-slate-600">
            Загружено {candidates.length} из {stateTotal}
          </span>
        ) : null}
      {filteredCandidates.length > 6 ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="font-semibold text-amber-800 hover:text-amber-950"
        >
          {expanded ? 'Свернуть список' : `Показать загруженные (${filteredCandidates.length})`}
        </button>
      ) : null}
        {!loadError && !loadingPage && hasMore && (expanded || filteredCandidates.length <= 6) ? (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-wait disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            {loadingMore ? 'Загружаем...' : `Загрузить ещё (${Math.min(100, stateTotal - candidates.length)})`}
          </button>
        ) : null}
        </div>
        </>
      ) : null}
      </div>
    </section>
  );
}

function MetricCard({
  label,
  value,
  icon: Icon,
  tone,
  active,
  onClick,
}: {
  label: string;
  value: number;
  icon: typeof ClipboardList;
  tone: 'blue' | 'rose' | 'emerald' | 'amber';
  active?: boolean;
  onClick?: () => void;
}) {
  const toneClass = {
    blue: 'bg-blue-50 text-blue-700',
    rose: 'bg-rose-50 text-rose-700',
    emerald: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-700',
  }[tone];

  return (
    <button
      type="button"
      data-testid={`task-metric-${label}`}
      aria-pressed={active}
      onClick={onClick}
      className={`w-full rounded-2xl border bg-white px-5 py-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-blue-200 hover:shadow-md ${
        active ? 'border-blue-400 ring-2 ring-blue-100' : 'border-slate-200'
      }`}
    >
      <div className="relative flex min-h-[68px] items-center justify-center text-center">
        <div className="min-w-0 px-12">
          <div className="text-sm text-slate-500">{label}</div>
          <div className="mt-2 text-3xl font-semibold text-slate-900">{value}</div>
        </div>
        <div className={`absolute right-0 top-1/2 -translate-y-1/2 rounded-xl p-3 ${toneClass}`}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </button>
  );
}

type BulkTaskLinks = {
  fields: Pick<TaskJournalBulkUpdatePayload, 'authorUserId' | 'clientId' | 'legalEntityId' | 'clientCaseId' | 'clientBillingClassification'>;
  description: string;
  owner: DocumentDeliveryRead;
};

type TaskBulkDraft = {
  assigneeUserId: string;
  priority: TaskJournalPriority | '';
  status: TaskJournalStatus | '';
  dueAt: string;
};

type TaskBulkActionsProps = {
  selectedTasks: TaskJournalItem[];
  currentUserId: number | null;
  taskSettings: TaskJournalSettingsDto;
  deadlinePolicyReady: boolean;
  onRetryDeadlinePolicy?: () => void;
  canChangeAuthor: boolean;
  authorsReady: boolean;
  canViewCases: boolean;
  canChooseClient: boolean;
  counterpartyOptions: LookupSelectOption[];
  assignees: TaskJournalAssignee[];
  saving: boolean;
  deleting: boolean;
  canDelete: boolean;
  requiresCompletionApproval: boolean;
  onApply: (draft: TaskBulkDraft, links?: BulkTaskLinks) => void;
  onDelete: () => void;
  onClear: () => void;
  onBilling: () => void;
};

const emptyBulkDraft: TaskBulkDraft = { assigneeUserId: '', priority: '', status: '', dueAt: '' };

function TaskBulkActionsPanel(props: TaskBulkActionsProps) {
  const rows = props.selectedTasks;
  const key = JSON.stringify(rows.map(row => [row.id, row.updatedAt]));
  const [session, setSession] = useState({ key, rows, draft: emptyBulkDraft });

  // Keep ordinary edits only when removing rows. Links and confirmations always
  // belong to the exact selection, including each task's version.
  if (session.key !== key) {
    const previous = new Map(session.rows.map(row => [row.id, row.updatedAt]));
    const narrowed = rows.length < session.rows.length
      && rows.every(row => previous.has(row.id) && previous.get(row.id) === row.updatedAt);
    setSession({ key, rows, draft: narrowed ? session.draft : emptyBulkDraft });
    return null;
  }

  return (
    <TaskBulkSelection
      key={key}
      {...props}
      draft={session.draft}
      changeDraft={fields => setSession(current => current.key === key
        ? { ...current, draft: { ...current.draft, ...fields } }
        : current)}
    />
  );
}

function TaskBulkSelection({
  draft,
  changeDraft,
  selectedTasks,
  currentUserId,
  taskSettings,
  deadlinePolicyReady,
  onRetryDeadlinePolicy,
  canChangeAuthor,
  authorsReady,
  canViewCases,
  canChooseClient,
  counterpartyOptions,
  assignees,
  saving,
  deleting,
  canDelete,
  requiresCompletionApproval,
  onApply,
  onDelete,
  onClear,
  onBilling,
}: TaskBulkActionsProps & {
  draft: TaskBulkDraft;
  changeDraft: (fields: Partial<TaskBulkDraft>) => void;
}) {
  const { assigneeUserId, priority, status, dueAt } = draft;
  const busy = saving || deleting;

  const [authorId, setAuthorId] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [searchPending, setSearchPending] = useState(false);
  const [caseId, setCaseId] = useState('');
  const [classification, setClassification] = useState<'' | 'internal' | 'billable'>('');
  const author = canChangeAuthor && authorsReady ? assignees.find(user => String(user.id) === authorId) : undefined;
  const executor = assignees.find(user => String(user.id) === assigneeUserId);
  const nextDueAt = dueAt ? fromLocalInputValue(dueAt) : null;
  const blockedMoves = deadlinePolicyReady && nextDueAt && executorDeadlineRestricted(taskSettings)
    ? selectedTasks.filter(task => parseInstant(task.dueAt).getTime() !== parseInstant(nextDueAt).getTime()
      && isDirectDeadlineMoveBlocked(task, currentUserId, canChangeAuthor, taskSettings,
        author?.id ?? task.authorUserId, executor ? executor.id === currentUserId : undefined, status || task.status)).length
    : 0;
  const client = canChooseClient ? counterpartyOptions.find(option => option.value === counterparty) : undefined;
  const [kind, rawId] = counterparty.split(':');
  const clientId = client && kind === 'client' ? Number(rawId) : undefined;
  const legalEntityId = client && kind === 'legal' ? Number(rawId) : undefined;
  const caseOwner = useDocumentDeliveryOwner(counterparty);
  const { cases, loading, error, refresh } = useClientCases(clientId, {
    enabled: canViewCases && Boolean(client),
    legalEntityId,
  }, caseOwner);
  const openCases = !canViewCases || !client || loading || error ? [] : cases.filter(item =>
    (clientId ? item.clientId === clientId : item.legalEntityId === legalEntityId) && !isClosedClientCase(item));
  const selectedCase = openCases.find(item => String(item.id) === caseId);
  const needsBilling = Boolean(client) && selectedTasks.some(task => !task.clientId && !task.legalEntityId);
  const needsCase = selectedTasks.some(task => task.clientBillingClassification === 'billable');
  // Never infer consent to unlink an existing case or to classify the work.
  const hasLinkedCase = selectedTasks.some(task => task.clientCaseId);
  const firstBinding = needsBilling && !needsCase && !hasLinkedCase
    && selectedTasks.every(task => !task.clientId && !task.legalEntityId);
  const caseChoice = caseId || (firstBinding ? 'none' : '');
  const clientOnly = caseChoice === 'none' && !needsCase;
  const incomplete = Boolean(dueAt && !deadlinePolicyReady)
    || searchPending || Boolean(authorId && !author) || Boolean(assigneeUserId && !executor)
    || Boolean(counterparty && (!client || (!clientOnly && !selectedCase) || (needsBilling && !classification)));
  const owner = useDocumentDeliveryOwner(JSON.stringify([
    author?.id, counterparty, client?.label, selectedCase?.id, clientOnly, classification, incomplete,
    assigneeUserId, priority, status, dueAt,
  ]));

  function applyChanges() {
    if (busy || incomplete) return;
    if (!author && !client) return onApply(draft);
    const captured = owner.capture();
    if (!captured) return;
    const fields: BulkTaskLinks['fields'] = {};
    const changes: string[] = [];
    if (author) {
      fields.authorUserId = author.id;
      changes.push(`Постановщик — ${author.name}.`);
    }
    if (client) {
      if (clientId) fields.clientId = clientId;
      else if (legalEntityId) fields.legalEntityId = legalEntityId;
      else return;
      fields.clientCaseId = selectedCase?.id ?? null;
      changes.push(selectedCase
        ? `Клиент — ${client.label}, дело — ${selectedCase.title}.`
        : `Клиент — ${client.label}, без дела.`);
      if (clientOnly && hasLinkedCase) changes.push('Прежние связи с делами будут сняты.');
      if (needsBilling && classification) {
        fields.clientBillingClassification = classification;
        changes.push(`Задачи без клиента станут ${classification === 'billable' ? 'платными' : 'внутренними'}.`);
      }
    }
    if (executor) changes.push(`Исполнитель — ${executor.name} (заменит всех исполнителей).`);
    changes.push(nextDueAt ? `Срок — ${formatDateTime(nextDueAt)}.` : 'Срок не изменится.');
    if (priority) changes.push(`Приоритет — ${getPriorityLabel(priority)}.`);
    if (status) changes.push(`Статус — ${getStatusLabel(status)}.`);
    onApply(draft, { fields, description: changes.join(' '), owner: captured });
  }

  return (
    <section className="mb-4 rounded-2xl border border-blue-100 bg-blue-50/70 px-4 py-3 shadow-sm" data-testid="task-bulk-actions">
      {(canChangeAuthor || canChooseClient) && (
        <div className="mb-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {canChangeAuthor && (
            <label className="block min-w-0">
              <span className="text-xs font-semibold text-slate-500">Постановщик</span>
              <SystemSelect aria-label="Массово изменить постановщика" value={authorId}
                onChange={event => setAuthorId(event.target.value)} disabled={busy || !authorsReady}
                className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700">
                <option value="">Не менять</option>
                {assignees.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
              </SystemSelect>
            </label>
          )}
          {canChooseClient && (
            <>
              <div className="min-w-0">
                <LookupSelect label="Клиент для выбранных задач" presentation="inline-search" value={counterparty}
                  options={counterpartyOptions} disabled={busy} onSearchPendingChange={setSearchPending}
                  placeholder="Не менять" emptyOptionLabel="Не менять" searchPlaceholder="ФИО, название, ИНН или телефон"
                  onChange={value => {
                    if (counterparty === value) return;
                    setCounterparty(value);
                    setCaseId('');
                    setClassification('');
                  }} />
                {searchPending && <p role="status" className="mt-1 text-xs text-slate-700">Выберите клиента из списка или нажмите Esc.</p>}
              </div>
              <div className="min-w-0">
                <label className="block">
                  <span className="text-xs font-semibold text-slate-500">Дело</span>
                  <SystemSelect aria-label="Дело для выбранных задач" value={caseChoice}
                    disabled={busy || !client || searchPending || loading || Boolean(error)}
                    onChange={event => { setCaseId(event.target.value); setClassification(''); }}
                    className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700">
                    {!firstBinding && <option value="">{!client ? 'Не менять' : loading ? 'Загрузка дел…' : needsCase ? 'Выберите дело' : 'Выберите вариант'}</option>}
                    {client && !needsCase && <option value="none">Только клиент, без дела</option>}
                    {openCases.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                  </SystemSelect>
                </label>
                {client && error ? (
                  <button type="button" className="mt-1 text-xs font-semibold text-blue-700" onClick={() => void refresh()}>
                    Не удалось загрузить дела. Повторить
                  </button>
                ) : client && needsCase ? (
                  <p className="mt-1 text-xs text-slate-700">Для платных задач обязательно открытое дело.</p>
                ) : clientOnly && hasLinkedCase ? (
                  <p role="status" className="mt-1 text-xs text-amber-900">Прежние связи с делами будут сняты.</p>
                ) : firstBinding && loading ? (
                  <p role="status" className="mt-1 text-xs text-slate-700">Загружаем дела…</p>
                ) : null}
              </div>
              {needsBilling && (
                <label className="block min-w-0">
                  <span className="text-xs font-semibold text-slate-500">Учёт при первой привязке</span>
                  <SystemSelect aria-label="Учёт при первой привязке" value={classification} required
                    disabled={busy || searchPending || (!selectedCase && !clientOnly)}
                    onChange={event => setClassification(event.target.value as typeof classification)}
                    className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700">
                    <option value="">Выберите учёт</option>
                    <option value="internal">Внутренние</option>
                    {selectedCase && <option value="billable">Платные</option>}
                  </SystemSelect>
                  {clientOnly && (
                    <span className="mt-1 block text-xs text-slate-700">Для платной задачи выберите дело.</span>
                  )}
                </label>
              )}
            </>
          )}
        </div>
      )}
      {!deadlinePolicyReady && (
        <div role={onRetryDeadlinePolicy ? 'alert' : 'status'} className="mb-2 text-sm text-amber-900">
          {onRetryDeadlinePolicy ? (
            <>
              Не удалось загрузить правила переноса срока.{' '}
              <button type="button" className="font-semibold underline" disabled={busy}
                onClick={onRetryDeadlinePolicy}>Повторить загрузку</button>
            </>
          ) : 'Загружаем правила переноса срока…'}
          {dueAt && (
            <button type="button" className="ml-2 font-semibold underline" disabled={busy}
              onClick={() => changeDraft({ dueAt: '' })}>Оставить прежние сроки</button>
          )}
        </div>
      )}
      {blockedMoves > 0 && (
        <div role="status" className="mb-2 text-sm text-amber-900">
          Срок нельзя изменить напрямую у задач: {blockedMoves}. Проверьте исполнителя и постановщика.
          {author || client ? ' Без разрешения на перенос вся операция будет отклонена.' : ' Эти задачи будут пропущены.'}
          {' '}<button type="button" className="font-semibold underline" disabled={busy}
            onClick={() => changeDraft({ dueAt: '' })}>Оставить прежние сроки</button>
        </div>
      )}
      {assigneeUserId && (
        <p role="status" className="mb-2 text-sm text-amber-900">
          Выбранный сотрудник заменит всех исполнителей в изменённых задачах. Ответственные по клиентам и делам останутся прежними.
        </p>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 flex-[1_1_44rem] gap-3 sm:grid-cols-2 xl:grid-cols-[5rem_repeat(4,minmax(0,1fr))]">
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.14em] text-blue-700">Выбрано</div>
            <div className="mt-2 text-lg font-semibold text-slate-900">{selectedTasks.length}</div>
          </div>
          <label className="block">
            <span className="text-xs font-semibold text-slate-500">Исполнитель</span>
            <SystemSelect
              value={assigneeUserId}
              disabled={busy}
              onChange={(event) => changeDraft({ assigneeUserId: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Массово назначить исполнителя"
            >
              <option value="">Не менять</option>
              {assignees.map((assignee) => (
                <option key={assignee.id} value={String(assignee.id)}>{assignee.name}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-500">Приоритет</span>
            <SystemSelect
              value={priority}
              disabled={busy}
              onChange={(event) => changeDraft({ priority: event.target.value as TaskBulkDraft['priority'] })}
              className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Массово изменить приоритет"
            >
              <option value="">Не менять</option>
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-500">Статус</span>
            <SystemSelect
              value={status}
              disabled={busy}
              onChange={(event) => changeDraft({ status: event.target.value as TaskBulkDraft['status'] })}
              className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Массово изменить статус"
            >
              <option value="">Не менять</option>
              {taskWorkflowStatusOptions(undefined, requiresCompletionApproval, true).map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>
          </label>
          <label className="block sm:col-span-2 xl:col-span-1">
            <span className="text-xs font-semibold text-slate-500">Срок</span>
            <SystemDateInput
              type="datetime-local"
              value={dueAt}
              disabled={busy || !deadlinePolicyReady}
              commitOnBlur
              applyLabel="Выбрать срок"
              onChange={(event) => { if (deadlinePolicyReady) changeDraft({ dueAt: event.target.value }); }}
              className="mt-1 h-10 w-full rounded-xl border border-blue-100 bg-white px-3 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
              aria-label="Массово изменить срок"
            />
          </label>
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onBilling} disabled={busy}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-blue-100 bg-white px-3 text-sm font-semibold disabled:opacity-60">Изменить учёт выбранных</button>
          <button
            type="button"
            onClick={onClear}
            disabled={busy}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-blue-100 bg-white px-4 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Снять выбор
          </button>
          {canDelete ? (
            <button
              type="button"
              onClick={onDelete}
              disabled={busy}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-4 text-sm font-semibold text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Trash2 className="h-4 w-4" />
              {deleting ? 'Удаляем...' : 'Удалить выбранные'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={applyChanges}
            disabled={busy || incomplete}
            className="inline-flex h-10 items-center justify-center rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? 'Сохраняем...' : 'Применить'}
          </button>
        </div>
      </div>
    </section>
  );
}

function TaskTable({
  tasks,
  highlightedTaskId,
  currentUserId,
  isAdminUser,
  taskSettings,
  taskPermissions,
  selectedTaskIds,
  selectableTaskIds,
  allVisibleSelected,
  onOpenClient,
  onOpenCase,
  onOpenLegalEntity,
  onToggleTaskSelection,
  onToggleAllVisibleSelection,
  onEdit,
  onDelete,
  canDeleteTasks,
  onStatusChange,
  onToggleControl,
  onDone,
  onReviewDeadlineChange,
  onReviewApproval,
  sortBy,
  sortDir,
  onSortChange,
  layoutSettings,
  timeZoneId,
  headerPinned,
}: {
  tasks: TaskJournalItem[];
  highlightedTaskId: number | null;
  currentUserId: number | null;
  isAdminUser: boolean;
  taskSettings: TaskJournalSettingsDto;
  taskPermissions: TaskSectionPermissions;
  selectedTaskIds: Set<number>;
  selectableTaskIds: Set<number>;
  allVisibleSelected: boolean;
  onOpenClient?: (clientId: number, caseId?: number | null) => void | Promise<void>;
  onOpenCase?: (caseId: number, clientId?: number | null) => void | Promise<void>;
  onOpenLegalEntity?: (legalEntityId: number) => void | Promise<void>;
  onToggleTaskSelection: (taskId: number, checked: boolean) => void;
  onToggleAllVisibleSelection: (checked: boolean) => void;
  onEdit: (task: TaskJournalItem) => void;
  onDelete: (task: TaskJournalItem) => void;
  canDeleteTasks: boolean;
  onStatusChange: (task: TaskJournalItem, status: TaskJournalStatus) => void;
  onToggleControl: (task: TaskJournalItem) => void;
  onDone: (task: TaskJournalItem) => void;
  onReviewDeadlineChange: (task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest) => void;
  onReviewApproval: (task: TaskJournalItem, participant: TaskJournalParticipant) => void;
  sortBy: TaskJournalSortKey;
  sortDir: 'asc' | 'desc';
  onSortChange: (sortBy: TaskJournalSortKey) => void;
  layoutSettings: TaskTableLayoutSettings;
  timeZoneId: string;
  headerPinned: boolean;
}) {
  const {
    handleResizeStart,
    setColumnWidths,
    getColumnWidth,
    getTableWidth,
    orderedVisibleColumns,
  } = layoutSettings;
  const columnCount = orderedVisibleColumns.length + 1;
  const actionsPinned = orderedVisibleColumns.at(-1) === 'actions';
  // Reserve the pinned actions, selection column and surrounding page/cell padding on narrow screens.
  const counterpartyViewportReserve = getColumnWidth('actions') + 112;

  const getColumnStyle = (columnKey: TaskTableColumnKey) => {
    const width = getColumnWidth(columnKey);
    return { width, minWidth: width, maxWidth: width };
  };

  const renderResizeHandle = (columnKey: TaskTableColumnKey, label: string) => (
    <div
      role="separator"
      aria-label={`Изменить ширину колонки ${label}`}
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={TASK_COLUMN_MIN_WIDTH}
      aria-valuemax={Math.max(4096, getColumnWidth(columnKey))}
      aria-valuenow={getColumnWidth(columnKey)}
      aria-valuetext={`${getColumnWidth(columnKey)} пикс.`}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const key = event.key;
        if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home') return;
        event.preventDefault();
        event.stopPropagation();
        setColumnWidths(previous => {
          const width = previous[columnKey] ?? getColumnWidth(columnKey);
          const next = key === 'Home' ? TASK_COLUMN_MIN_WIDTH
            : key === 'ArrowRight' ? Math.min(Math.max(width, 4096), width + 10) : Math.max(TASK_COLUMN_MIN_WIDTH, width - 10);
          return next === width ? previous : { ...previous, [columnKey]: next };
        });
      }}
      onMouseDown={(event) => handleResizeStart(columnKey, event)}
      className="absolute right-0 top-2 z-30 h-[calc(100%-1rem)] w-1 cursor-col-resize touch-none rounded-full bg-transparent transition hover:bg-blue-300 focus-visible:bg-blue-500 focus-visible:ring-2 focus-visible:ring-blue-700 active:bg-blue-500"
    />
  );

  const renderSortIcon = (columnKey: TaskJournalSortKey) => {
    if (sortBy !== columnKey) {
      return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />;
    }

    return sortDir === 'desc'
      ? <ArrowDown className="h-3.5 w-3.5 text-blue-600" />
      : <ArrowUp className="h-3.5 w-3.5 text-blue-600" />;
  };

  const renderSortHeader = (columnKey: TaskJournalSortKey, label: string) => {
    return (
      <th
        key={columnKey}
        data-testid={`task-column-header-${columnKey}`}
        aria-sort={sortBy === columnKey ? (sortDir === 'desc' ? 'descending' : 'ascending') : undefined}
        className="relative px-2 py-4 sm:px-3 xl:px-4"
        style={getColumnStyle(columnKey)}
      >
        <button
          type="button"
          onClick={() => onSortChange(columnKey)}
          className={`inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left uppercase tracking-[0.16em] transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 ${
            sortBy === columnKey ? 'text-blue-700' : 'text-slate-500'
          }`}
          aria-label={`Сортировать по колонке ${label}`}
        >
          <span>{label}</span>
          {renderSortIcon(columnKey)}
        </button>
        {renderResizeHandle(columnKey, label)}
      </th>
    );
  };

  return (
    <div data-testid="task-table-card" className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div
        data-testid="task-table-scroll"
        className={`max-w-full overflow-x-auto overscroll-x-contain ${headerPinned ? 'isolate max-h-[max(12rem,calc(100dvh-12rem))] scroll-pt-16 focus-visible:outline-blue-500 focus-visible:outline-offset-[-2px]' : ''}`}
        tabIndex={headerPinned ? 0 : undefined}
        role={headerPinned ? 'region' : undefined}
        aria-label={headerPinned ? 'Прокручиваемая таблица задач' : undefined}
      >
        <table data-testid="task-table" className="pp-task-journal-table w-max min-w-full table-fixed" style={{ width: getTableWidth(48) }}>
          <thead className={`border-b border-slate-200 bg-slate-50 ${headerPinned ? 'sticky top-0 z-20 shadow-sm' : ''}`}>
            <tr className="text-left text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
              <th className="w-10 px-2 py-4 sm:px-3 xl:w-12 xl:px-4">
                <SystemCheckbox
                  type="checkbox"
                  checked={allVisibleSelected}
                  indeterminate={!allVisibleSelected && tasks.some((task) => selectableTaskIds.has(task.id) && selectedTaskIds.has(task.id))}
                  disabled={selectableTaskIds.size === 0}
                  onChange={(event) => onToggleAllVisibleSelection(event.target.checked)}
                  aria-label="Выбрать все задачи на странице"
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
              </th>
              {orderedVisibleColumns.map((key) => key === 'actions' ? <th
                key={key}
                data-testid="task-column-header-actions"
                className={`${actionsPinned ? 'sticky right-0 z-20 shadow-[-10px_0_18px_-18px_rgba(15,23,42,0.55)]' : 'relative'} bg-slate-50 px-3 py-4 text-center xl:px-4`}
                style={getColumnStyle('actions')}
              >
                Действия
                {renderResizeHandle('actions', 'Действия')}
              </th> : renderSortHeader(key, TASK_JOURNAL_TABLE_COLUMNS.find((column) => column.key === key)!.label))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {tasks.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="px-4 py-12 text-center text-sm text-slate-500">
                  По текущим фильтрам задач нет.
                </td>
              </tr>
            ) : tasks.map((task, taskIndex) => {
              const TypeIcon = getTypeMeta(task.type).icon;
              const isOverdue = isTaskOverdue(task);
              const isHighlighted = highlightedTaskId === task.id;
              const taskAssignees = getTaskParticipants(task, 'assignee');
              const approvalSummary = getApprovalSummary(task);
              const pendingDeadlineRequests = getPendingDeadlineChangeRequests(task);
              const pendingDeadlineRequest = pendingDeadlineRequests[0] ?? null;
              const reviewableDeadlineRequest = getReviewableDeadlineChangeRequest(task, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges);
              const reviewableApprovalParticipant = getReviewableApprovalParticipant(task, currentUserId);
              const isAwaitingApproval = isTaskAwaitingApproval(task);
              const useSeparateApprovalAction = isAwaitingApproval
                && taskSettings.approvalQuickActionMode === 'separateButton';
              const approvalActionDisabled = isAwaitingApproval && !reviewableApprovalParticipant;
              const completionActionDisabled = isAwaitingApproval
                && (taskSettings.approvalQuickActionMode === 'separateButton' || approvalActionDisabled);
              const taskObservers = getTaskParticipants(task, 'observer');
              const isReadOnly = isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
              const canCompleteTask = canCompleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
              const approvalOnly = !canCompleteTask && canSubmitResultForReview(task, currentUserId,
                shouldRouteTaskCompletion(task, taskSettings, currentUserId));
              const actionLabel = approvalOnly ? 'Отправить на согласование' : taskCompletionLabel(task, taskSettings, currentUserId);
              const counterpartyName = getTaskClientName(task);
              const caseTitle = getTaskCaseTitle(task);
              const taskDescription = task.description || 'Описание не заполнено';
              const canSelectTask = selectableTaskIds.has(task.id);
              const canOpenCounterparty = Boolean(
                (task.clientId && onOpenClient) || (task.legalEntityId && onOpenLegalEntity),
              );
              const canOpenCase = Boolean(task.clientCaseId && onOpenCase);
              const taskDateKey = getTaskDateKey(task.dueAt, timeZoneId);
              const previousTaskDateKey = taskIndex > 0
                ? getTaskDateKey(tasks[taskIndex - 1].dueAt, timeZoneId)
                : null;
              const showDateSeparator = sortBy === 'dueAt' && taskDateKey !== previousTaskDateKey;
              const dateLabel = formatDateHeadingInTimeZone(task.dueAt, timeZoneId);
              const openCounterparty = () => {
                if (task.clientId && onOpenClient) {
                  void onOpenClient(task.clientId, task.clientCaseId ?? null);
                  return;
                }

                if (task.legalEntityId && onOpenLegalEntity) {
                  void onOpenLegalEntity(task.legalEntityId);
                }
              };
              const openCase = () => {
                if (task.clientCaseId && onOpenCase) {
                  void onOpenCase(task.clientCaseId, task.clientId ?? null);
                }
              };

              return (
                <Fragment key={task.id}>
                  {showDateSeparator ? (
                    <tr
                      role="separator"
                      aria-label={`Задачи на ${dateLabel}`}
                      className="pp-date-group-separator"
                    >
                      <th colSpan={columnCount} scope="rowgroup" className="px-4 py-2 text-left text-sm font-semibold">
                        {dateLabel}
                      </th>
                    </tr>
                  ) : null}
                  <tr
                    className={`group align-top transition ${
                      isHighlighted ? 'bg-blue-50/70 ring-1 ring-inset ring-blue-200' : 'hover:bg-slate-50'
                    }`}
                  >
                  <td className="px-2 py-4 sm:px-3 xl:px-4">
                    <SystemCheckbox
                      type="checkbox"
                      checked={selectedTaskIds.has(task.id)}
                      disabled={!canSelectTask}
                      onChange={(event) => onToggleTaskSelection(task.id, event.target.checked)}
                      aria-label={`Выбрать задачу ${task.title}`}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  </td>
                  <TaskTableColumns columns={orderedVisibleColumns}>
                  <td data-task-column="counterparty" className="px-2 py-4 sm:px-3 xl:px-4" style={getColumnStyle('counterparty')}>
                    <div className="min-w-0 [overflow-wrap:anywhere]" style={{ maxWidth: actionsPinned ? `min(100%, max(24px, calc(100vw - ${counterpartyViewportReserve}px)))` : '100%' }}>
                    {canOpenCounterparty ? (
                      <button
                        type="button"
                        onClick={openCounterparty}
                        className="block max-w-full text-left font-semibold text-blue-700 underline-offset-2 transition hover:text-blue-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                        title="Открыть карточку контрагента"
                      >
                        {counterpartyName}
                      </button>
                    ) : (
                      <div className="font-semibold text-slate-900">{counterpartyName}</div>
                    )}
                    {caseTitle ? (
                      canOpenCase ? (
                        <button
                          type="button"
                          onClick={openCase}
                          className="mt-1 block max-w-full text-left text-sm text-slate-600 underline-offset-2 transition hover:text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                          title="Открыть карточку дела"
                        >
                          {caseTitle}
                        </button>
                      ) : (
                        <div className="mt-1 text-sm text-slate-500">{caseTitle}</div>
                      )
                    ) : null}
                    {task.salesRequestId ? (
                      <a
                        href={`/?ppTab=requests&requestId=${task.salesRequestId}`}
                        className="mt-1 block max-w-full text-left text-sm text-blue-700 underline-offset-2 hover:underline"
                        title="Открыть заявку"
                      >
                        Открыть заявку №{task.salesRequestId}
                      </a>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {task.isUnderControl ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                          <ShieldAlert className="h-3 w-3" />
                          На контроле
                        </span>
                      ) : null}
                      {task.tags.map((tag) => (
                        <span key={tag} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">{tag}</span>
                      ))}
                    </div>
                    </div>
                  </td>
                  <td data-task-column="title" className="px-2 py-4 sm:px-3 xl:px-4" style={getColumnStyle('title')}>
                    <button
                      type="button"
                      onClick={() => onEdit(task)}
                      title={task.title}
                      aria-label={`Открыть задачу ${task.title}`}
                      data-testid={`task-title-link-${task.id}`}
                      className="block max-w-full text-left font-semibold text-blue-700 underline-offset-2 transition hover:text-blue-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      {task.title}
                    </button>
                    <div className="mt-1 line-clamp-2 text-sm text-slate-500" title={taskDescription}>{taskDescription}</div>
                    <div
                      className="mt-3 flex max-w-full flex-nowrap items-center gap-1.5"
                      data-testid={`task-meta-badges-${task.id}`}
                    >
                      <TaskPriorityBadge priority={task.priority} compact />
                      <TaskBillingBadge task={task} compact />
                    </div>
                    {task.recurrenceEnabled && <div className="mt-1.5"><TaskRecurrenceBadge /></div>}
                    {pendingDeadlineRequest ? (
                      <div
                        className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800"
                        data-testid={`task-deadline-change-request-badge-${task.id}`}
                        title={pendingDeadlineRequest.reason || undefined}
                      >
                        <TimerReset className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          Запрос переноса срока
                          {pendingDeadlineRequests.length > 1 ? ` (${pendingDeadlineRequests.length})` : ''}
                        </span>
                      </div>
                    ) : null}
                  </td>
                  <td data-task-column="assignee" className="px-2 py-4 text-sm text-slate-600 sm:px-3 xl:px-4" style={getColumnStyle('assignee')}>
                    <div className="font-semibold text-slate-700">
                      {taskAssignees.map(getParticipantDisplayName).filter(Boolean).join(', ') || task.assigneeName}
                    </div>
                    {approvalSummary ? (
                      <div className="mt-2 text-xs text-violet-600">
                        {approvalSummary}
                      </div>
                    ) : null}
                    {taskObservers.length > 0 ? (
                      <div className="mt-1 text-xs text-slate-400">
                        Наблюдают: {taskObservers.map(getParticipantDisplayName).filter(Boolean).join(', ')}
                      </div>
                    ) : null}
                  </td>
                  <td data-task-column="author" className="px-2 py-4 text-sm text-slate-600 sm:px-3 xl:px-4" style={getColumnStyle('author')}>
                    <div className="font-semibold text-slate-700">{getTaskAuthorName(task)}</div>
                  </td>
                  <td data-task-column="dueAt" className="px-2 py-4 sm:px-3 xl:px-4" style={getColumnStyle('dueAt')}>
                    <div className={isOverdue ? 'font-semibold text-rose-600' : 'font-medium text-slate-800'}>{formatDateTime(task.dueAt)}</div>
                    <div className="mt-1 text-xs text-slate-500">{formatRelative(task.dueAt)}</div>
                    <div className="mt-1 text-xs font-semibold text-slate-500">Длительность: {formatDuration(task.plannedDurationMinutes)}</div>
                  </td>
                  <td data-task-column="type" className="px-2 py-4 sm:px-3 xl:px-4" style={getColumnStyle('type')}>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                      <TypeIcon className="h-3.5 w-3.5" />
                      {getTypeMeta(task.type).label}
                    </span>
                  </td>
                  <td
                    data-task-column="result"
                    className="whitespace-normal break-words px-4 py-4 text-sm text-slate-600"
                    style={getColumnStyle('result')}
                    title={task.result || undefined}
                  >
                    {task.result || '—'}
                  </td>
                  <td data-task-column="status" className="px-2 py-4 sm:px-3 xl:px-4" style={getColumnStyle('status')}>
                    {isReadOnly ? (
                      <div>
                        <span className={`inline-flex rounded-xl px-3 py-2 text-sm font-semibold ${statusClass(task.status)}`}>
                          {getStatusLabel(task.status)}
                        </span>
                        {isOverdue ? <div className="mt-1 text-xs font-semibold text-rose-600">Просрочена</div> : null}
                      </div>
                    ) : (
                      <div>
                        <SystemSelect
                          value={task.status}
                          onChange={(event) => onStatusChange(task, event.target.value as TaskJournalStatus)}
                          className={`rounded-xl border-0 px-3 py-2 text-sm font-semibold outline-none ${statusClass(task.status)}`}
                        >
                          {taskWorkflowStatusOptions(task.status, requiresTaskCompletionApproval(task, taskSettings, currentUserId), false, canCompleteTask).map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </SystemSelect>
                        {isOverdue ? <div className="mt-1 text-xs font-semibold text-rose-600">Просрочена</div> : null}
                      </div>
                    )}
                  </td>
                  <td
                    data-task-column="actions"
                    className={`${actionsPinned ? 'sticky right-0 z-10 shadow-[-10px_0_18px_-18px_rgba(15,23,42,0.55)]' : ''} px-2 py-4 sm:px-3 xl:px-4 ${isHighlighted ? 'bg-blue-50' : 'bg-white group-hover:bg-slate-50'}`}
                    style={getColumnStyle('actions')}
                  >
                    <div
                      data-testid={`task-actions-${task.id}`}
                      className="grid grid-cols-[repeat(auto-fit,minmax(2.25rem,1fr))] place-items-center gap-1"
                    >
                      {reviewableDeadlineRequest ? (
                        <button
                          type="button"
                          onClick={() => onReviewDeadlineChange(task, reviewableDeadlineRequest)}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-amber-600 transition hover:bg-amber-50 hover:text-amber-700"
                          title="Рассмотреть запрос переноса срока"
                          aria-label="Рассмотреть запрос переноса срока"
                        >
                          <TimerReset className="h-4 w-4" />
                        </button>
                      ) : null}
                      {useSeparateApprovalAction ? (
                        <button
                          type="button"
                          onClick={() => reviewableApprovalParticipant && onReviewApproval(task, reviewableApprovalParticipant)}
                          disabled={!reviewableApprovalParticipant}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-violet-600 transition hover:bg-violet-50 hover:text-violet-700 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
                          title={reviewableApprovalParticipant ? 'Рассмотреть согласование' : 'Задача находится на согласовании у другого сотрудника'}
                          aria-label="Рассмотреть согласование"
                        >
                          <Scale className="h-4 w-4" />
                        </button>
                      ) : null}
                      {(task.status === 'new' || task.status === 'waiting' || task.status === 'revision')
                        && (!isReadOnly || isTaskExecutorForUser(task, currentUserId)) ? (
                        <button type="button" onClick={() => onStatusChange(task, 'inProgress')} className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-blue-600 transition hover:bg-blue-50 hover:text-blue-700" title="Принять в работу" aria-label="Принять в работу">
                          <Play className="h-4 w-4" />
                        </button>
                      ) : null}
                      {!isReadOnly ? (
                        <button
                          type="button"
                          onClick={() => onToggleControl(task)}
                          className={`inline-flex h-9 w-9 items-center justify-center rounded-xl transition ${task.isUnderControl ? 'text-rose-600 hover:bg-rose-50 hover:text-rose-700' : 'text-slate-400 hover:bg-rose-50 hover:text-rose-600'}`}
                          title={task.isUnderControl ? 'Снять с контроля' : 'Поставить на контроль'}
                        >
                          <ShieldAlert className="h-4 w-4" />
                        </button>
                      ) : null}
                      {canCompleteTask || approvalOnly || isAwaitingApproval ? (
                        <button
                          type="button"
                          onClick={() => onDone(task)}
                          disabled={completionActionDisabled}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-emerald-600 transition hover:bg-emerald-50 hover:text-emerald-700 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-transparent"
                          title={completionActionDisabled
                            ? taskSettings.approvalQuickActionMode === 'separateButton'
                              ? 'Задача находится на согласовании. Используйте отдельный значок согласования.'
                              : 'Задача находится на согласовании у другого сотрудника.'
                            : isAwaitingApproval
                              ? 'Открыть окно согласования'
                              : actionLabel}
                          aria-label={isAwaitingApproval ? 'Действие по согласованию' : actionLabel}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                        </button>
                      ) : null}
                      <button type="button" onClick={() => onEdit(task)} className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-900" title="Просмотр">
                        <Eye className="h-4 w-4" />
                      </button>
                      {canDeleteTasks && canDeleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions) ? (
                        <button type="button" onClick={() => onDelete(task)} className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-rose-500 transition hover:bg-rose-50 hover:text-rose-700" title="Удалить">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      ) : null}
                    </div>
                  </td>
                  </TaskTableColumns>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TaskRecurrenceBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">
      <Repeat2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      Повторяется
    </span>
  );
}

function TaskBillingBadge({
  task,
  className = '',
  compact = false,
}: {
  task: TaskJournalItem;
  className?: string;
  compact?: boolean;
}) {
  const billingStatus = task.billingStatus;
  const unpaidContract = billingStatus === 'internal' && hasTaskBillingContract(task);
  const stickerKey: TaskStickerKey = billingStatus === 'unbilled'
    ? 'billing.unbilled'
    : billingStatus === 'invoiced'
      ? 'billing.invoiced'
      : billingStatus === 'fixed'
        ? 'billing.fixed'
        : task.clientId || task.legalEntityId
          ? 'billing.unpaid'
          : 'billing.internal';
  if (!billingStatus || billingStatus === 'legacy') return null;

  const invoiceSuffix = billingStatus === 'invoiced' && task.billingInvoiceNumber
    ? ` №${task.billingInvoiceNumber}`
    : '';

  return (
    <TaskStickerBadge
      stickerKey={stickerKey}
      compact={compact}
      className={className}
      labelSuffix={invoiceSuffix}
      label={unpaidContract ? (compact ? 'НЕОПЛ. ПО ДОГОВОРУ' : 'НЕОПЛАЧИВАЕМАЯ ПО ДОГОВОРУ') : undefined}
      title={unpaidContract ? 'Неоплачиваемая по договору' : undefined}
      testId={`task-billing-badge-${task.id}`}
      icon={<WalletCards className={`${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} shrink-0`} />}
    />
  );
}

function TaskBillingEditDialog({
  isAdmin,
  task: initialTask,
  taskSettings,
  canEdit,
  scopeKey,
  onClose,
  onUpdated,
}: {
  task: TaskJournalItem;
  isAdmin: boolean;
  taskSettings: TaskJournalSettingsDto;
  canEdit: boolean;
  scopeKey: string;
  onClose: () => void;
  onUpdated: (updated: TaskJournalItem) => void | Promise<void>;
}) {
  const toast = useToast();
  // The decision uses the version explicitly opened by the user, never a silently refreshed card token.
  const [task] = useState(() => ({ ...initialTask }));
  const hasContractContext = hasTaskBillingContract(task);
  const [preserveContractConfirmed, setPreserveContractConfirmed] = useState(false);
  const [coveredByContract, setCoveredByContract] = useState(false);
  const [confirmedContractReview, setConfirmedContractReview] = useState(false);
  const [billingReason, setBillingReason] = useState('');
  const contractModeAllowed = taskSettings.contractTaskBillingMode === 'allowFutureClassification';
  const mounted = useRef(false);
  const savingRef = useRef(false);
  const live = useRef({ scopeKey, canEdit });
  live.current = { scopeKey, canEdit };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const currentScope = () => mounted.current && live.current.scopeKey === scopeKey && live.current.canEdit;
  const [classification, setClassification] = useState<'billable' | 'internal'>(
    task.clientBillingClassification === 'billable' ? 'billable' : 'internal',
  );
  const [contractId, setContractId] = useState(task.billingContractId ? String(task.billingContractId) : '');
  const [context, setContext] = useState<TaskBillingContext | null>(null);
  const [contextLoading, setContextLoading] = useState(Boolean(task.clientCaseId) && !hasContractContext);
  const [invoiceOptions, setInvoiceOptions] = useState<TaskBillingInvoiceOption[]>([]);
  const [invoiceLoading, setInvoiceLoading] = useState(task.billingStatus === 'unbilled');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [invoiceAccessError, setInvoiceAccessError] = useState('');
  const [confirmedInvoiceContents, setConfirmedInvoiceContents] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const isInvoiced = task.billingStatus === 'invoiced';

  useEffect(() => {
    if (!task.clientCaseId || hasContractContext) return;
    let active = true;
    apiService.getTaskBillingContext({
      clientId: task.clientId ?? undefined,
      legalEntityId: task.legalEntityId ?? undefined,
      clientCaseId: task.clientCaseId,
    }).then((result) => {
      if (active) setContext(result);
    }).catch((loadError) => {
      if (active) setError(extractDisplayErrorMessage(loadError, 'Не удалось загрузить договоры по делу.'));
    }).finally(() => {
      if (active) setContextLoading(false);
    });
    return () => { active = false; };
  }, [hasContractContext, task.clientId, task.clientCaseId, task.legalEntityId]);

  useEffect(() => {
    if (task.billingStatus !== 'unbilled') return;
    let active = true;
    apiService.getTaskBillingInvoices(task.id).then((items) => {
      if (active) setInvoiceOptions(items);
    }).catch((loadError) => {
      if (active) setInvoiceAccessError(extractDisplayErrorMessage(loadError, 'Нет доступа к списку счетов.'));
    }).finally(() => {
      if (active) setInvoiceLoading(false);
    });
    return () => { active = false; };
  }, [task.billingStatus, task.id]);

  const searchInvoices = async () => {
    setInvoiceLoading(true);
    setInvoiceAccessError('');
    setInvoiceId('');
    try {
      setInvoiceOptions(await apiService.getTaskBillingInvoices(task.id, invoiceSearch));
    } catch (loadError) {
      setInvoiceAccessError(extractDisplayErrorMessage(loadError, 'Не удалось найти счета.'));
    } finally {
      setInvoiceLoading(false);
    }
  };

  const saveClassification = async () => {
    if (savingRef.current || !currentScope() || isInvoiced || (coveredByContract && !billingReason.trim())
      || (hasContractContext && (!contractModeAllowed || !preserveContractConfirmed))) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      if (hasContractContext) {
        const freshSettings = await apiService.getTaskJournalSettings();
        if (!currentScope()) return;
        if (freshSettings.contractTaskBillingMode !== 'allowFutureClassification') {
          setError('Изменение договорных задач отключено в настройках. Договор и суммы сохранены.');
          return;
        }
      }
      if (!currentScope()) return;
      const updated = await apiService.updateTaskBillingClassification(
        task.id, classification, hasContractContext ? task.billingContractId ?? null
          : classification === 'billable' && contractId ? Number(contractId) : null,
        { expectedUpdatedAt: task.updatedAt ?? null, ...(hasContractContext ? { allowContractClassification: true } : {}),
          ...(billingReason.trim() ? { billingReason: billingReason.trim() } : {}), ...(coveredByContract ? { coveredByContract } : {}),
          ...(coveredByContract && isAdmin && confirmedContractReview ? { confirmedContractReview: true } : {}) },
      );
      if (!currentScope()) return;
      await onUpdated(updated);
      if (!currentScope()) return;
      toast.success('Учёт задачи обновлён.', 'Журнал задач');
      onClose();
    } catch (saveError) {
      if (currentScope()) setError(extractDisplayErrorMessage(saveError, 'Не удалось изменить учёт задачи.'));
    } finally {
      savingRef.current = false;
      if (mounted.current && live.current.scopeKey === scopeKey) setSaving(false);
    }
  };

  const linkInvoice = async () => {
    if (!invoiceId || !confirmedInvoiceContents) return;
    setSaving(true);
    setError('');
    try {
      const updated = await apiService.linkTaskBillingInvoice(task.id, Number(invoiceId), confirmedInvoiceContents);
      await onUpdated(updated);
      toast.success('Задача связана со счётом. Сумма счёта не менялась.', 'Журнал задач');
      onClose();
    } catch (saveError) {
      setError(extractDisplayErrorMessage(saveError, 'Не удалось связать задачу со счётом.'));
    } finally {
      setSaving(false);
    }
  };

  const nextContractId = hasContractContext ? task.billingContractId ?? null
    : classification === 'billable' && contractId ? Number(contractId) : null;
  const classificationChanged = classification !== task.clientBillingClassification
    || nextContractId !== (task.billingContractId ?? null);
  const alreadyUnpaid = hasContractContext && task.clientBillingClassification === 'internal';
  const unchangedUnpaid = alreadyUnpaid && !classificationChanged;

  return (
    <div className="fixed inset-0 z-[2500] flex items-center justify-center bg-slate-950/50 p-3" role="dialog" aria-modal="true" aria-label="Учёт задачи и счёт">
      <div className="max-h-[calc(100vh-1.5rem)] w-full max-w-xl space-y-3 overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold text-slate-900">Учёт задачи и счёт</h3>
            <p className="mt-1 text-sm text-slate-600">{task.title}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Закрыть учёт задачи" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        {isInvoiced ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Задача уже включена в счёт №{task.billingInvoiceNumber || task.billingInvoiceId}. Чтобы изменить её оплату, сначала исправьте или аннулируйте счёт в финансовом разделе.
          </div>
        ) : (
          <section className="space-y-2 rounded-xl border border-slate-200 p-3">
            <div className="text-sm font-semibold text-slate-800">Изменить тип оплаты</div>
            <SystemSelect aria-label="Тип оплаты задачи" value={coveredByContract ? 'covered' : classification} disabled={saving || !canEdit}
              onChange={(event) => {
                setConfirmedContractReview(false);
                setCoveredByContract(event.target.value === 'covered');
                setClassification(event.target.value === 'billable' ? 'billable' : 'internal');
                setBillingReason('');
                setPreserveContractConfirmed(false);
              }} className="form-input w-full">
              <option value="internal">{hasContractContext ? 'Неоплачиваемая по договору' : 'Неоплачиваемая / внутренняя'}</option>
              {hasContractContext ? <option value="covered" disabled={!contractModeAllowed || alreadyUnpaid}>Работа уже учтена в договоре</option> : null}
              <option value="billable" disabled={!task.clientCaseId}>Платная</option>
            </SystemSelect>
            {unchangedUnpaid ? <p className="text-sm text-slate-700">Задача уже отмечена как неоплачиваемая по договору. Отдельный счёт не требуется. Повторно сохранять этот выбор не нужно.</p> : null}
            {classification === 'internal' && !unchangedUnpaid ? <label className="block text-sm">Причина для истории задачи{coveredByContract ? ' (обязательно)' : ' (по желанию)'}
              <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 focus:border-blue-600 focus:outline-blue-600" disabled={saving || !canEdit} maxLength={300} value={billingReason}
                required={coveredByContract} onChange={event => { setConfirmedContractReview(false); setBillingReason(event.target.value); }} />
            </label> : null}
            {coveredByContract && isAdmin ? <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={confirmedContractReview} disabled={saving || !canEdit || !billingReason.trim()}
                onChange={event => setConfirmedContractReview(event.target.checked)} />
              Как администратор подтверждаю сверку актов и оплат по договору. У задачи нет своего счёта и расчёта с исполнителем.
            </label> : null}
            {hasContractContext ? <div className="space-y-2 text-xs text-slate-700">
              <p>Договор №{task.billingContractNumber || task.billingContractId || 'не определён'} · {task.billingMode === 'Fixed' ? 'фиксированная оплата' : task.billingMode === 'Actual' ? 'по факту' : 'режим требует проверки'}. Договор, его сумма и прошлые начисления сохраняются. Фиксированная оплата не становится отдельным счётом.</p>
              {contractModeAllowed ? !unchangedUnpaid && <label className="flex items-start gap-2"><input type="checkbox" checked={preserveContractConfirmed} disabled={saving || !canEdit} onChange={(event) => setPreserveContractConfirmed(event.target.checked)} />Подтверждаю смену только будущего учёта без изменения договора и его суммы</label>
                : <p className="text-amber-800">Изменение договорных задач запрещено настройкой журнала. Сохранённые договор и учёт остаются без изменений.</p>}
            </div> : null}
            {!hasContractContext && classification === 'billable' && task.clientCaseId ? (
              <SystemSelect aria-label="Договор для оплаты задачи" value={contractId} onChange={(event) => setContractId(event.target.value)} disabled={contextLoading || !context} className="form-input w-full">
                <option value="">Без договора — выставить счёт по факту</option>
                {context?.contracts.map((contract) => <option key={contract.id} value={contract.id}>№{contract.number} · {contract.billingMode === 'Fixed' ? 'фиксированная оплата' : 'по факту'}</option>)}
              </SystemSelect>
            ) : null}
            {!task.clientCaseId && !hasContractContext ? (
              <p className="text-xs text-slate-600">
                Для платного учёта нужны контрагент и дело.
                {task.clientBillingClassification !== 'internal' ? ' Без дела можно выбрать «Неоплачиваемая / внутренняя» и нажать «Сохранить тип оплаты».' : ''}
              </p>
            ) : null}
            <button type="button" onClick={() => void saveClassification()} disabled={!canEdit || !classificationChanged || saving || (coveredByContract && !billingReason.trim()) || (hasContractContext && (!contractModeAllowed || !preserveContractConfirmed)) || (!hasContractContext && classification === 'billable' && (contextLoading || !context))} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Сохранить тип оплаты</button>
          </section>
        )}
        {task.billingStatus === 'unbilled' ? (
          <section className="space-y-2 rounded-xl border border-slate-200 p-3">
            <div className="text-sm font-semibold text-slate-800">Привязать ранее выставленный счёт</div>
            {!task.clientCaseId ? <p className="text-xs text-slate-700">
              {isCaseFreeTaskGroup([task], taskSettings.allowActualInvoicesWithoutCase)
                ? 'Подойдёт счёт без дела по тому же действующему договору с оплатой по факту.'
                : 'Для привязки нужен счёт по делу. Проверьте настройки журнала и договор задачи.'}
            </p> : null}
            <p className="text-xs text-slate-600">Привязка помечает задачу как учтённую, но не меняет сумму или услуги в счёте. Убедитесь, что работа уже входит в выбранный счёт.</p>
            <div className="flex gap-2">
              <input aria-label="Номер счёта" value={invoiceSearch} onChange={(event) => setInvoiceSearch(event.target.value)} className="form-input min-w-0 flex-1" placeholder="Номер счёта" />
              <button type="button" onClick={() => void searchInvoices()} disabled={invoiceLoading} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">Найти</button>
            </div>
            {invoiceAccessError ? <p className="text-xs text-amber-700">{invoiceAccessError} Для привязки нужны права на работу со счетами.</p> : null}
            <SystemSelect aria-label="Ранее выставленный счёт" value={invoiceId} onChange={(event) => { setInvoiceId(event.target.value); setConfirmedInvoiceContents(false); }} disabled={invoiceLoading || invoiceOptions.length === 0} className="form-input w-full">
              <option value="">{invoiceLoading ? 'Загружаем счета…' : invoiceOptions.length ? 'Выберите счёт' : 'Подходящих счетов нет'}</option>
              {invoiceOptions.map((invoice) => <option key={invoice.id} value={invoice.id}>№{invoice.number} · {new Intl.NumberFormat('ru-RU').format(invoice.amount)} ₽</option>)}
            </SystemSelect>
            <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" checked={confirmedInvoiceContents} onChange={(event) => setConfirmedInvoiceContents(event.target.checked)} disabled={!invoiceId} />Подтверждаю, что работа по задаче уже учтена в этом счёте</label>
            <button type="button" onClick={() => void linkInvoice()} disabled={!invoiceId || !confirmedInvoiceContents || saving} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Привязать счёт</button>
          </section>
        ) : null}
        {error ? <div role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{error}</div> : null}
      </div>
    </div>
  );
}

function TaskBoard({
  columns,
  highlightedTaskId,
  currentUserId,
  isAdminUser,
  taskSettings,
  taskPermissions,
  onEdit,
  onDone,
  onAccept,
  onReviewDeadlineChange,
  onReviewApproval,
  onOpenClient,
  onOpenCase,
  onOpenLegalEntity,
  approvalQuickActionMode,
  canCompleteTask,
}: {
  columns: Array<{ key: string; title: string; tone: string; items: TaskJournalItem[] }>;
  highlightedTaskId: number | null;
  currentUserId: number | null;
  isAdminUser: boolean;
  taskSettings: TaskJournalSettingsDto;
  taskPermissions: TaskSectionPermissions;
  onEdit: (task: TaskJournalItem) => void;
  onDone: (task: TaskJournalItem) => void;
  onAccept: (task: TaskJournalItem) => void;
  onReviewDeadlineChange: (task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest) => void;
  onReviewApproval: (task: TaskJournalItem, participant: TaskJournalParticipant) => void;
  onOpenClient?: (clientId: number, caseId?: number | null) => void | Promise<void>;
  onOpenCase?: (caseId: number, clientId?: number | null) => void | Promise<void>;
  onOpenLegalEntity?: (legalEntityId: number) => void | Promise<void>;
  approvalQuickActionMode: TaskJournalSettingsDto['approvalQuickActionMode'];
  canCompleteTask: (task: TaskJournalItem) => boolean;
}) {
  return (
    <div data-testid="task-board" className="flex max-w-full gap-3 overflow-x-auto pb-2">
      {columns.map((column) => (
        <section key={column.key} data-testid={`task-board-column-${column.key}`} className="min-h-[360px] w-[280px] min-w-[280px] flex-1 rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className={`border-b px-3 py-2.5 ${column.tone === 'rose' ? 'border-rose-200 bg-rose-50' : column.tone === 'blue' ? 'border-blue-200 bg-blue-50' : column.tone === 'emerald' ? 'border-emerald-200 bg-emerald-50' : column.tone === 'amber' ? 'border-amber-200 bg-amber-50' : column.tone === 'violet' ? 'border-violet-200 bg-violet-50' : 'border-slate-200 bg-slate-50'}`}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-slate-900">{column.title}</h2>
              <span className="rounded-full bg-white px-2.5 py-1 text-xs font-bold text-slate-700">{column.items.length}</span>
            </div>
          </div>
          <div className="space-y-3 p-3">
            {column.items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 px-3 py-8 text-center text-sm text-slate-400">
                Нет задач
              </div>
            ) : column.items.map((task) => {
              const TypeIcon = getTypeMeta(task.type).icon;
              const isHighlighted = highlightedTaskId === task.id;
              const reviewableDeadlineRequest = getReviewableDeadlineChangeRequest(task, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges);
              const reviewableApprovalParticipant = getReviewableApprovalParticipant(task, currentUserId);
              const isAwaitingApproval = isTaskAwaitingApproval(task);
              const useSeparateApprovalAction = isAwaitingApproval && approvalQuickActionMode === 'separateButton';
              const completionActionDisabled = isAwaitingApproval
                && (useSeparateApprovalAction || !reviewableApprovalParticipant);
              const canComplete = canCompleteTask(task);
              const approvalOnly = !canComplete && canSubmitResultForReview(task, currentUserId,
                shouldRouteTaskCompletion(task, taskSettings, currentUserId));
              const actionLabel = approvalOnly ? 'Отправить на согласование' : taskCompletionLabel(task, taskSettings, currentUserId);
              const canAccept = (task.status === 'new' || task.status === 'waiting' || task.status === 'revision')
                && (isTaskExecutorForUser(task, currentUserId)
                  || !isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions));
              const clientName = getTaskClientName(task);
              const caseTitle = getTaskCaseTitle(task);
              return (
                <article
                  key={task.id}
                  data-testid={`task-board-card-${task.id}`}
                  className={`rounded-xl border bg-white p-3 shadow-sm ${
                    isHighlighted ? 'border-blue-300 ring-2 ring-blue-100' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <TaskPriorityBadge priority={task.priority} />
                    <button type="button" onClick={() => onEdit(task)} className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" title="Просмотр">
                      <Eye className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="mt-2">
                    {(task.clientId && onOpenClient) || (task.legalEntityId && onOpenLegalEntity) ? (
                      <button type="button" onClick={() => task.clientId && onOpenClient ? void onOpenClient(task.clientId, task.clientCaseId ?? null) : task.legalEntityId && onOpenLegalEntity ? void onOpenLegalEntity(task.legalEntityId) : undefined} className="max-w-full truncate text-left text-xs font-bold uppercase tracking-wide text-blue-700 hover:underline" title="Открыть карточку клиента">{clientName}</button>
                    ) : <span className="text-xs font-bold uppercase tracking-wide text-slate-600">{clientName}</span>}
                  </div>
                  {caseTitle ? (
                    task.clientCaseId && onOpenCase ? (
                      <button type="button" onClick={() => void onOpenCase(task.clientCaseId!, task.clientId ?? null)} className="mt-1 block max-w-full truncate text-left text-xs font-semibold text-blue-700 hover:underline" title="Открыть дело">{caseTitle}</button>
                    ) : <div className="mt-1 text-xs text-slate-500">{caseTitle}</div>
                  ) : null}
                  <button type="button" onClick={() => onEdit(task)} className="mt-2 block text-left text-sm font-bold leading-5 text-slate-900 hover:text-blue-700 hover:underline" title="Открыть задачу">{task.title}</button>
                  <span className={`mt-2 inline-flex rounded-lg px-2 py-1 text-xs font-bold ${statusClass(task.status)}`}>{getStatusLabel(task.status)}</span>
                  <TaskBillingBadge task={task} className="mt-2" />
                  {task.recurrenceEnabled && <div className="mt-2"><TaskRecurrenceBadge /></div>}
                  <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                    <TypeIcon className="h-3.5 w-3.5" />
                    {getTypeMeta(task.type).label}
                  </div>
                  {canAccept ? (
                    <button type="button" onClick={() => onAccept(task)} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100" title="Принять в работу">
                      <Play className="h-4 w-4" />
                      Принять в работу
                    </button>
                  ) : null}
                  <div className="mt-2 text-xs text-slate-500">
                    Исполнитель: {getTaskAssigneeNames(task).join(', ') || task.assigneeName}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    Поручил: {getTaskAuthorName(task)}
                  </div>
                  <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                    <Clock3 className="h-3.5 w-3.5" />
                    {formatDateTime(task.dueAt)}
                    <span>•</span>
                    {formatDuration(task.plannedDurationMinutes)}
                  </div>
                  {reviewableDeadlineRequest ? (
                    <button
                      type="button"
                      onClick={() => onReviewDeadlineChange(task, reviewableDeadlineRequest)}
                      className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-amber-200 px-3 py-2 text-sm font-semibold text-amber-700 transition hover:bg-amber-50"
                    >
                      <TimerReset className="h-4 w-4" />
                      Рассмотреть перенос срока
                    </button>
                  ) : null}
                  {useSeparateApprovalAction ? (
                    <button
                      type="button"
                      onClick={() => reviewableApprovalParticipant && onReviewApproval(task, reviewableApprovalParticipant)}
                      disabled={!reviewableApprovalParticipant}
                      className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-violet-200 px-3 py-2 text-sm font-semibold text-violet-700 transition hover:bg-violet-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-transparent"
                      title={reviewableApprovalParticipant ? 'Рассмотреть согласование' : 'Задача находится на согласовании у другого сотрудника'}
                    >
                      <Scale className="h-4 w-4" />
                      Рассмотреть согласование
                    </button>
                  ) : null}
                  {canComplete || approvalOnly || isAwaitingApproval ? (
                    <button
                      type="button"
                      onClick={() => onDone(task)}
                      disabled={completionActionDisabled}
                      className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 px-3 py-2 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-transparent"
                      title={completionActionDisabled
                        ? useSeparateApprovalAction
                          ? 'Задача находится на согласовании. Используйте отдельный значок согласования.'
                          : 'Задача находится на согласовании у другого сотрудника.'
                        : isAwaitingApproval
                          ? 'Открыть окно согласования'
                          : actionLabel}
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {isAwaitingApproval ? 'Согласование' : actionLabel}
                    </button>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function CaseCalendarEventsPanel({
  events,
  summary,
  timeZoneId,
  loading,
  canExport,
  exporting,
  reminderPreset,
  onReminderPresetChange,
  onExport,
}: {
  events: CaseCalendarEvent[];
  summary: CaseCalendarSummary | null;
  timeZoneId: string;
  loading: boolean;
  canExport: boolean;
  exporting: boolean;
  reminderPreset: IcsReminderPreset;
  onReminderPresetChange: (value: IcsReminderPreset) => void;
  onExport: () => void;
}) {
  const visibleEvents = events.slice(0, 12);
  const totalEventCount = summary?.totalEventCount ?? events.length;
  const overdueCount = summary?.overdueCount ?? events.filter((event) => event.isOverdue).length;
  const warningCount = summary?.warningCount ?? events.filter((event) => event.isWarning).length;
  const courtEventCount = summary?.courtEventCount ?? events.filter((event) => event.kind === 'court').length;
  const proceduralDeadlineCount = summary?.proceduralDeadlineCount ?? events.filter((event) => event.kind === 'procedural-deadline').length;

  return (
    <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
            <CalendarClock className="h-4 w-4" />
            Сроки и суд
          </div>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">Календарь дел</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
          {canExport ? (
            <>
              <label className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-700">
                <Bell className="h-3.5 w-3.5 text-slate-500" />
                <SystemSelect
                  value={reminderPreset}
                  onChange={(event) => onReminderPresetChange(event.target.value as IcsReminderPreset)}
                  data-testid="case-calendar-ics-reminder-preset"
                  className="bg-transparent text-xs font-semibold text-slate-700 outline-none"
                >
                  {ICS_REMINDER_PRESET_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </SystemSelect>
              </label>
              <button
                type="button"
                onClick={onExport}
                disabled={exporting || loading}
                className="inline-flex items-center justify-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className={`h-3.5 w-3.5 ${exporting ? 'animate-pulse' : ''}`} />
                {exporting ? 'ICS...' : 'ICS'}
              </button>
            </>
          ) : null}
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-600">{totalEventCount} событий</span>
          {proceduralDeadlineCount > 0 ? <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-sky-700">Сроков: {proceduralDeadlineCount}</span> : null}
          {courtEventCount > 0 ? <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-indigo-700">Судов: {courtEventCount}</span> : null}
          {warningCount > 0 ? <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-700">Близко: {warningCount}</span> : null}
          {overdueCount > 0 ? <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-700">Просрочено: {overdueCount}</span> : null}
        </div>
      </div>

      {loading ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
          Загружаем сроки и судебные события...
        </div>
      ) : visibleEvents.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
          На выбранный период сроков и судебных событий нет.
        </div>
      ) : (
        <div className="mt-4 grid gap-2 lg:grid-cols-2 2xl:grid-cols-3">
          {visibleEvents.map((event) => (
            <article key={event.id} className={`rounded-xl border px-3 py-3 ${getCaseCalendarEventTone(event)}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{event.title}</div>
                  <div className="mt-1 truncate text-xs opacity-80">{event.caseTitle}</div>
                </div>
                <span className="shrink-0 rounded-full bg-white/80 px-2 py-1 text-xs font-semibold text-slate-700">
                  {formatCaseCalendarEventDate(event, timeZoneId)}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5 text-xs font-semibold">
                <span className="rounded-full bg-white/70 px-2 py-1 text-slate-700">{getCaseCalendarEventKindLabel(event.kind)}</span>
                {event.courtName ? <span className="rounded-full bg-white/70 px-2 py-1 text-slate-700">{event.courtName}</span> : null}
                {event.responsibleName ? <span className="rounded-full bg-white/70 px-2 py-1 text-slate-700">{event.responsibleName}</span> : null}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function getCaseCalendarEventKindLabel(kind: string) {
  switch (kind) {
    case 'court':
      return 'Суд';
    case 'procedural-deadline':
      return 'Процессуальный срок';
    case 'case-deadline':
      return 'Срок дела';
    default:
      return kind;
  }
}

function getCaseCalendarEventTone(event: CaseCalendarEvent) {
  if (event.isOverdue) {
    return 'border-rose-200 bg-rose-50 text-rose-900';
  }

  if (event.isWarning) {
    return 'border-amber-200 bg-amber-50 text-amber-900';
  }

  if (event.kind === 'court') {
    return 'border-indigo-200 bg-indigo-50 text-indigo-900';
  }

  return 'border-slate-200 bg-slate-50 text-slate-900';
}

function formatCaseCalendarEventDate(event: CaseCalendarEvent, timeZoneId: string) {
  const start = new Date(event.startAt);
  if (Number.isNaN(start.getTime())) {
    return 'Дата не задана';
  }

  if (event.allDay) {
    return getTaskDateLabel(start, timeZoneId) || start.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' });
  }

  return `${getTaskDateLabel(start, timeZoneId) || start.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' })} ${formatTimeOnly(start, timeZoneId)}`;
}

function TaskTimelineCalendar({
  tasks,
  workloadUserIds,
  timeZoneId,
  colorMode,
  completedTaskCalendarAction,
  anchorDate,
  highlightedTaskId,
  loading,
  assigneeFilter,
  onPrevious,
  onNext,
  onToday,
  onCreateDate,
  onMoveTask,
  onOpenMove,
  deadlinePolicyReady,
  onEdit,
  onDone,
  onReviewApproval,
  currentUserId,
  isAdminUser,
  taskSettings,
  taskPermissions,
  movingTaskId,
  readOnly,
}: {
  tasks: TaskJournalItem[];
  workloadUserIds: ReadonlySet<number> | null;
  timeZoneId: string;
  colorMode: TaskCalendarColorMode;
  completedTaskCalendarAction: 'color' | 'hide';
  anchorDate: Date;
  highlightedTaskId: number | null;
  loading: boolean;
  assigneeFilter: string;
  onPrevious: () => void;
  onNext: () => void;
  onToday: () => void;
  onCreateDate?: (date: Date) => void;
  onMoveTask: (task: TaskJournalItem, dueAt: Date) => void;
  onOpenMove: (task: TaskJournalItem) => void;
  deadlinePolicyReady: boolean;
  onEdit: (task: TaskJournalItem) => void;
  onDone: (task: TaskJournalItem) => void;
  onReviewApproval: (task: TaskJournalItem, participant: TaskJournalParticipant) => void;
  currentUserId: number | null;
  isAdminUser: boolean;
  taskSettings: TaskJournalSettingsDto;
  taskPermissions: TaskSectionPermissions;
  movingTaskId: number | null;
  readOnly?: boolean;
}) {
  const [showAllWorkload, setShowAllWorkload] = useState(false);
  const visibleDays = useMemo(() => {
    const start = startOfWeek(anchorDate);
    return Array.from({ length: 7 }, (_, index) => addDays(start, index));
  }, [anchorDate]);
  const visibleDayKeys = useMemo(() => new Set(visibleDays.map(toLocalDateKey)), [visibleDays]);
  const hourLabels = useMemo(getTimelineHourLabels, []);
  const timelineHeight = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * TIMELINE_HOUR_HEIGHT;

  const { byDay: timelineDays, period: weekTasks } = useMemo(
    () => buildTaskCalendarPeriod(tasks, visibleDays, timeZoneId), [tasks, visibleDays, timeZoneId],
  );

  const weekWorkload = useMemo(() => {
    const byAssignee = new Map<string, { key: string; userId: number | null; name: string; count: number; duration: number; done: number }>();
    weekTasks.forEach(({ task, active, minutes }) => {
      getTaskWorkloadAssignees(task, workloadUserIds).forEach(({ key, userId, name }) => {
        const item = byAssignee.get(key) ?? { key, userId, name, count: 0, duration: 0, done: 0 };
        if (active) {
          item.count += 1;
          item.duration += minutes;
        }
        if (task.status.trim().toLowerCase() === 'done') {
          item.done += 1;
        }
        byAssignee.set(key, item);
      });
    });

    const values = Array.from(byAssignee.values())
      .filter((item) => item.count > 0 || item.done > 0)
      .sort((a, b) => b.duration - a.duration || b.count - a.count || a.name.localeCompare(b.name, 'ru'));
    return labelCalendarEmployees(values, person => person.userId);
  }, [weekTasks, workloadUserIds]);

  const timelineDayLayouts = useMemo(() => {
    const map = new Map<string, { placements: ReturnType<typeof buildTimelineTaskPlacements>; minWidth: number; laneCount: number }>();

    visibleDays.forEach((day) => {
      const key = toLocalDateKey(day);
      const placements = buildTimelineTaskPlacements(timelineDays.get(key)?.starts ?? []);
      const laneCount = Math.max(1, ...placements.map((placement) => placement.laneCount));
      map.set(key, {
        placements,
        minWidth: getTimelineDayMinWidth(laneCount),
        laneCount,
      });
    });

    return map;
  }, [timelineDays, visibleDays]);
  const timelineGridTemplateColumns = useMemo(
    () => `${TIMELINE_TIME_COLUMN_WIDTH}px ${visibleDays
      .map((day) => `minmax(${timelineDayLayouts.get(toLocalDateKey(day))?.minWidth ?? TIMELINE_DAY_MIN_WIDTH}px, 1fr)`)
      .join(' ')}`,
    [timelineDayLayouts, visibleDays],
  );
  const timelineMinWidth = useMemo(
    () => TIMELINE_TIME_COLUMN_WIDTH + visibleDays.reduce(
      (sum, day) => sum + (timelineDayLayouts.get(toLocalDateKey(day))?.minWidth ?? TIMELINE_DAY_MIN_WIDTH),
      0,
    ),
    [timelineDayLayouts, visibleDays],
  );

  const legend = colorMode === 'priority'
    ? [
      { label: 'Срочный приоритет', dotClassName: 'bg-rose-600' },
      { label: 'Высокий приоритет', dotClassName: 'bg-orange-500' },
      { label: 'Обычный приоритет', dotClassName: 'bg-sky-600' },
      { label: 'Низкий приоритет', dotClassName: 'bg-slate-500' },
    ]
    : colorMode === 'status'
      ? [
        { label: 'Новые', dotClassName: 'bg-sky-600' },
        { label: 'В работе', dotClassName: 'bg-blue-600' },
        { label: 'Ожидание', dotClassName: 'bg-amber-500' },
        { label: 'Согласование/доработка', dotClassName: 'bg-violet-600' },
        { label: 'Готово/согласовано', dotClassName: 'bg-emerald-600' },
        { label: 'Отменено', dotClassName: 'bg-slate-500' },
      ]
      : [
        { label: 'Выполненные/отмененные', dotClassName: 'bg-slate-500' },
        { label: 'Мои / выбранный исполнитель', dotClassName: 'bg-emerald-600' },
        { label: 'Высокий приоритет', dotClassName: 'bg-orange-500' },
        { label: 'Согласование/доработка', dotClassName: 'bg-violet-600' },
        { label: 'Просроченные', dotClassName: 'bg-rose-600' },
        { label: 'Остальные задачи', dotClassName: 'bg-sky-600' },
      ];

  const now = new Date();
  const nowParts = getZonedParts(now, activeTaskJournalTimeZoneId);
  const currentTaskDayKey = getCurrentTaskDayKey(now);
  const currentTimeTop =
    (((nowParts?.hour ?? now.getHours()) * 60 + (nowParts?.minute ?? now.getMinutes())) - TIMELINE_START_MINUTE) * TIMELINE_MINUTE_HEIGHT;
  const showCurrentTime = visibleDayKeys.has(currentTaskDayKey)
    && currentTimeTop >= 0
    && currentTimeTop <= timelineHeight;

  return (
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
            <CalendarClock className="h-4 w-4" />
            Календарь нагрузки
          </div>
          <h2 className="mt-2 text-xl font-semibold text-slate-900">{formatPeriodTitle(anchorDate, 'week')}</h2>
          <p className="mt-1 text-sm text-slate-500">
            {weekTasks.length > 0 ? `В недельной шкале задач: ${weekTasks.length}` : 'На неделе задач нет'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {legend.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600">
                <span className={`h-2.5 w-2.5 rounded-full ${item.dotClassName}`} />
                {item.label}
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onPrevious}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
            aria-label="Предыдущая неделя"
            title="Предыдущая неделя"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onToday}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Сегодня
          </button>
          <button
            type="button"
            onClick={onNext}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
            aria-label="Следующая неделя"
            title="Следующая неделя"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="px-6 py-12 text-center text-sm text-slate-500">Загружаем календарь нагрузки...</div>
      ) : (
        <div className="p-4">
          {weekWorkload.length > 0 ? (
            <div className="mb-4 flex flex-wrap gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3">
              {(showAllWorkload ? weekWorkload : weekWorkload.slice(0, 8)).map((item) => (
                <span key={item.key} className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 ring-1 ring-slate-200">
                  {item.label}: активных {item.count} · {formatTotalDuration(item.duration)}
                  {item.done > 0 ? ` · готово ${item.done}` : ''}
                </span>
              ))}
              {weekWorkload.length > 8 ? <button type="button" aria-expanded={showAllWorkload}
                onClick={() => setShowAllWorkload((value) => !value)} className="rounded-full px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
                {showAllWorkload ? 'Показать меньше' : `Ещё исполнителей: ${weekWorkload.length - 8}`}
              </button> : null}
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <div style={{ minWidth: timelineMinWidth }}>
              <div
                data-testid="task-timeline-header-grid"
                className="grid border-b border-slate-200 bg-slate-50"
                style={{ gridTemplateColumns: timelineGridTemplateColumns }}
              >
                <div className="px-3 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">{timeZoneId}</div>
                {visibleDays.map((day) => {
                  const key = toLocalDateKey(day);
                  const workload = timelineDays.get(key)!;
                  return (
                    <div key={key} className="border-l border-slate-200 px-3 py-3 text-center">
                      <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">{WEEKDAY_LABELS[visibleDays.indexOf(day)]}</div>
                      <div className="mt-1 text-2xl font-semibold text-slate-900">{day.getDate()}</div>
                      <div className="mt-1 text-xs text-slate-500">{workload.slots.length} · {formatTotalDuration(workload.minutes)}</div>
                      {onCreateDate ? (
                        <button
                          type="button"
                          onClick={() => onCreateDate(day)}
                          className="mt-2 inline-flex h-7 items-center justify-center rounded-lg border border-blue-200 bg-white px-2 text-xs font-semibold text-blue-700 transition hover:bg-blue-50"
                        >
                          <Plus className="mr-1 h-3.5 w-3.5" />
                          Задача
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div
                data-testid="task-timeline-body-grid"
                className="grid"
                style={{ gridTemplateColumns: timelineGridTemplateColumns }}
              >
                <div className="relative bg-slate-50" style={{ height: timelineHeight }}>
                  {hourLabels.map((hour, index) => (
                    <div
                      key={hour}
                      className="absolute left-0 right-0 -translate-y-2 px-3 text-right text-xs font-semibold text-slate-500"
                      style={{ top: index * TIMELINE_HOUR_HEIGHT }}
                    >
                      {String(hour).padStart(2, '0')}:00
                    </div>
                  ))}
                </div>

                {visibleDays.map((day) => {
                  const key = toLocalDateKey(day);
                  const placements = timelineDayLayouts.get(key)?.placements ?? [];
                  const isToday = key === currentTaskDayKey;

                  return (
                    <div
                      key={key}
                      data-testid={`task-timeline-day-${key}`}
                      className={`relative border-l border-slate-200 ${isToday ? 'bg-blue-50/30' : 'bg-white'}`}
                      style={{ height: timelineHeight }}
                      onDragOver={(event) => {
                        if (!readOnly && (event.dataTransfer.types.includes('application/x-task-id') || event.dataTransfer.types.includes('text/plain'))) {
                          event.preventDefault();
                          event.dataTransfer.dropEffect = 'move';
                        }
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (readOnly) return;
                        const taskId = Number(event.dataTransfer.getData('application/x-task-id') || event.dataTransfer.getData('text/plain'));
                        const task = tasks.find((item) => item.id === taskId);
                        if (!task) {
                          return;
                        }

                        const rect = event.currentTarget.getBoundingClientRect();
                        onMoveTask(task, buildTimelineDropDate(day, event.clientY - rect.top));
                      }}
                    >
                      {hourLabels.slice(0, -1).map((hour, index) => (
                        <div
                          key={hour}
                          className="absolute left-0 right-0 border-t border-slate-200"
                          style={{ top: index * TIMELINE_HOUR_HEIGHT }}
                        />
                      ))}
                      {showCurrentTime && isToday ? (
                        <div className="absolute left-0 right-0 z-20 border-t-2 border-rose-500" style={{ top: currentTimeTop }}>
                          <span className="absolute -top-2 left-1 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">сейчас</span>
                        </div>
                      ) : null}

                      {placements.map(({ task, top, height, lane, laneCount }) => {
                        const tone = getTimelineTaskTone(task, currentUserId, assigneeFilter, colorMode, completedTaskCalendarAction);
                        const isReadOnly = readOnly || isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                        const moveRestriction = taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                        const canMove = deadlinePolicyReady && !readOnly && !moveRestriction && isTaskJournalActive(task.status);
                        const canDrag = movingTaskId === null && canMove;
                        const canCompleteTask = canCompleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                        const isAwaitingApproval = isTaskAwaitingApproval(task);
                        const reviewableApprovalParticipant = getReviewableApprovalParticipant(task, currentUserId);
                        const useSeparateApprovalAction = isAwaitingApproval
                          && taskSettings.approvalQuickActionMode === 'separateButton';
                        const approvalCompletionDisabled = isAwaitingApproval
                          && (taskSettings.approvalQuickActionMode === 'separateButton'
                            || !reviewableApprovalParticipant);
                        const start = new Date(task.dueAt);
                        const end = new Date(start.getTime() + storedTaskDuration(task.plannedDurationMinutes) * 60 * 1000);
                        const width = `calc(${100 / laneCount}% - ${TIMELINE_TASK_LANE_GAP}px)`;
                        const left = `calc(${(lane * 100) / laneCount}% + ${TIMELINE_TASK_LANE_GAP / 2}px)`;
                        const isCompactTask = height < 52;

                        return (
                          <article
                            key={task.id}
                            draggable={canDrag}
                            data-testid={`task-timeline-task-${task.id}`}
                            onDragStart={(event) => {
                              if (!canDrag) {
                                event.preventDefault();
                                return;
                              }
                              event.dataTransfer.setData('application/x-task-id', String(task.id));
                              event.dataTransfer.setData('text/plain', String(task.id));
                              event.dataTransfer.effectAllowed = 'move';
                            }}
                            className={`absolute z-10 min-w-[7.25rem] overflow-hidden rounded-lg border-l-4 px-2 text-left text-xs shadow-sm transition hover:z-30 hover:ring-2 hover:ring-blue-200 ${isCompactTask ? 'py-1' : 'py-1.5'} ${tone.className} ${
                              movingTaskId === task.id ? 'opacity-60' : ''
                            } ${highlightedTaskId === task.id ? 'ring-2 ring-blue-300' : ''}`}
                            style={{ top, height, left, width }}
                            title={`${task.title}\n${formatTimeOnly(start)}-${formatTimeOnly(end)}${!isTaskJournalActive(task.status) ? `\nСтатус: ${tone.label}` : ''}\nИсполнитель: ${getTaskAssigneeNames(task).join(', ') || task.assigneeName}\nПоручил: ${getTaskAuthorName(task)}${moveRestriction ? `\n${moveRestriction}` : ''}`}
                          >
                            <div className="flex h-full items-start justify-between gap-1">
                              <button type="button" onClick={() => onEdit(task)} className="min-w-0 flex-1 text-left">
                                <span className="block truncate font-bold uppercase leading-4">{task.title}</span>
                                <span className={`block truncate font-semibold opacity-90 ${isCompactTask ? 'mt-0' : 'mt-0.5'}`}>
                                  {formatTimeOnly(start)}-{formatTimeOnly(end)}
                                  {!isTaskJournalActive(task.status) ? <> · <span>{tone.label}</span></> : null}
                                </span>
                                {!isCompactTask ? (
                                  <span className="mt-0.5 block truncate opacity-90">{getTaskAssigneeNames(task).join(', ')}</span>
                                ) : null}
                              </button>
                              {canMove && (task.clientId || task.legalEntityId) ? (
                                <button type="button" disabled={movingTaskId !== null} onClick={() => onOpenMove(task)} title="Перенести задачу"
                                  aria-label={`Перенести задачу «${task.title}»`}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/20 text-white hover:bg-white/30">
                                  <CalendarClock className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                              {!isReadOnly && useSeparateApprovalAction ? (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (reviewableApprovalParticipant) {
                                      onReviewApproval(task, reviewableApprovalParticipant);
                                    }
                                  }}
                                  disabled={!reviewableApprovalParticipant}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/20 text-white transition hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-40"
                                  title={reviewableApprovalParticipant ? 'Рассмотреть согласование' : 'Задача находится на согласовании у другого сотрудника'}
                                  aria-label="Рассмотреть согласование"
                                >
                                  <Scale className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                              {!isReadOnly && (canCompleteTask || isAwaitingApproval) ? (
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onDone(task);
                                  }}
                                  disabled={approvalCompletionDisabled}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white/20 text-white transition hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-40"
                                  title={approvalCompletionDisabled ? 'Задача находится на согласовании' : isAwaitingApproval ? 'Открыть окно согласования' : taskCompletionLabel(task, taskSettings, currentUserId)}
                                  aria-label={isAwaitingApproval ? 'Действие по согласованию' : taskCompletionLabel(task, taskSettings, currentUserId, 'Завершить задачу')}
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function CalendarTaskTooltip({ task }: { task: TaskJournalItem }) {
  const lines = buildTaskTooltipLines(task);
  return (
    <span
      data-testid={`task-calendar-tooltip-${task.id}`}
      className="pointer-events-none absolute left-2 right-2 top-full z-40 mt-1 hidden rounded-lg border border-slate-200 bg-white p-2 text-left text-xs font-normal text-slate-600 shadow-lg group-hover:block group-focus-visible:block"
    >
      <span className="block font-semibold text-slate-900">{lines[0]}</span>
      {lines.slice(1).map((line) => (
        <span key={line} className="mt-1 block leading-4">{line}</span>
      ))}
    </span>
  );
}

function TaskCalendar({
  tasks,
  workloadUserIds,
  timeZoneId,
  mode,
  colorMode,
  completedTaskCalendarAction,
  loadWarningMode,
  anchorDate,
  selectedDate,
  highlightedTaskId,
  loading,
  onPrevious,
  onNext,
  onToday,
  onSelectDate,
  onCreateDate,
  onMoveTask,
  onOpenMove,
  deadlinePolicyReady,
  onResizeTask,
  onEdit,
  onDone,
  onReviewApproval,
  currentUserId,
  isAdminUser,
  taskSettings,
  taskPermissions,
  movingTaskId,
  resizingTaskId,
  readOnly,
}: {
  tasks: TaskJournalItem[];
  workloadUserIds: ReadonlySet<number> | null;
  timeZoneId: string;
  mode: PeriodMode;
  colorMode: TaskCalendarColorMode;
  completedTaskCalendarAction: 'color' | 'hide';
  loadWarningMode: TaskCalendarLoadWarningMode;
  anchorDate: Date;
  selectedDate: Date;
  highlightedTaskId: number | null;
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onToday: () => void;
  onSelectDate: (date: Date) => void;
  onCreateDate?: (date: Date) => void;
  onMoveTask: (task: TaskJournalItem, date: Date) => void;
  onOpenMove: (task: TaskJournalItem) => void;
  deadlinePolicyReady: boolean;
  onResizeTask: (task: TaskJournalItem, deltaMinutes: -15 | 15) => void;
  onEdit: (task: TaskJournalItem) => void;
  onDone: (task: TaskJournalItem) => void;
  onReviewApproval: (task: TaskJournalItem, participant: TaskJournalParticipant) => void;
  currentUserId: number | null;
  isAdminUser: boolean;
  taskSettings: TaskJournalSettingsDto;
  taskPermissions: TaskSectionPermissions;
  movingTaskId: number | null;
  resizingTaskId: number | null;
  readOnly?: boolean;
}) {
  const visibleDays = useMemo(() => {
    if (mode === 'day') {
      return [startOfDay(anchorDate)];
    }

    if (mode === 'week') {
      const start = startOfWeek(anchorDate);
      return Array.from({ length: 7 }, (_, index) => addDays(start, index));
    }

    const firstDay = startOfMonth(anchorDate);
    const start = startOfWeek(firstDay);
    return Array.from({ length: 42 }, (_, index) => addDays(start, index));
  }, [anchorDate, mode]);

  const { byDay: calendarDays, period } = useMemo(
    () => buildTaskCalendarPeriod(tasks, visibleDays, timeZoneId), [tasks, visibleDays, timeZoneId],
  );
  const selected = useMemo(() => {
    // Narrowing the grid can leave the chosen day outside the new visible period.
    const key = toLocalDateKey(selectedDate);
    return calendarDays.get(key) ?? buildTaskCalendarPeriod(tasks, [selectedDate], timeZoneId).byDay.get(key)!;
  }, [calendarDays, selectedDate, tasks, timeZoneId]);
  const selectedTasks = selected.slots;
  const loadWarningThresholds = useMemo(
    () => getTaskCalendarLoadWarningThresholds(loadWarningMode),
    [loadWarningMode],
  );
  const conflictTaskIds = useMemo(() => buildTaskConflictTaskIds(tasks), [tasks]);
  const conflictDays = useMemo(() => {
    const days = new Set<string>();
    calendarDays.forEach(({ slots }, key) => {
      const candidates = slots.filter(slot => conflictTaskIds.has(slot.task.id));
      if (candidates.length > 1 && buildTaskConflictTaskIds(candidates.map(slot => slot.task)).size > 0) days.add(key);
    });
    return days;
  }, [calendarDays, conflictTaskIds]);
  const selectedWorkload = useMemo(() => {
    const byAssignee = new Map<string, {
      key: string;
      userId: number | null;
      name: string;
      count: number;
      urgent: number;
      duration: number;
      overlaps: number;
      latestEnd: number;
    }>();
    // Slots are ordered by instant and already clipped to the selected date.
    selected.slots.forEach(({ task, start, end, minutes, active }) => {
      if (!active) return;
      getTaskWorkloadAssignees(task, workloadUserIds).forEach(({ key, userId, name }) => {
        const item = byAssignee.get(key) ?? { key, userId, name, count: 0, urgent: 0, duration: 0, overlaps: 0, latestEnd: -Infinity };
        item.count += 1;
        item.duration += minutes;
        if (task.priority === 'high' || task.priority === 'urgent') item.urgent += 1;
        if (start < item.latestEnd) item.overlaps += 1;
        item.latestEnd = Math.max(item.latestEnd, end);
        byAssignee.set(key, item);
      });
    });

    const values = Array.from(byAssignee.values())
      .map(item => ({
        ...item,
        hasConflict:
          item.count >= loadWarningThresholds.assigneeWarningTaskCount ||
          item.duration >= loadWarningThresholds.assigneeWarningDurationMinutes ||
          item.overlaps > 0,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru'));
    return labelCalendarEmployees(values, person => person.userId);
  }, [loadWarningThresholds, selected, workloadUserIds]);
  const periodTaskCount = period.length;
  const calendarGridClass = mode === 'day' ? 'grid-cols-1' : 'grid-cols-7';
  const calendarMinWidthClass = mode === 'day' ? 'min-w-[320px]' : 'min-w-[860px]';

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-4 border-b border-slate-100 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
            <CalendarDays className="h-4 w-4" />
            Календарь задач
          </div>
          <h2 className="mt-2 text-xl font-semibold text-slate-900">{formatPeriodTitle(anchorDate, mode)}</h2>
          <p className="mt-1 text-sm text-slate-500">
            {periodTaskCount > 0 ? `Найдено задач в периоде: ${periodTaskCount}` : 'На выбранный период задач нет'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onPrevious}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
            aria-label="Предыдущий период"
            title="Предыдущий период"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onToday}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            Сегодня
          </button>
          <button
            type="button"
            onClick={onNext}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
            aria-label="Следующий период"
            title="Следующий период"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="px-6 py-12 text-center text-sm text-slate-500">Загружаем календарь задач...</div>
      ) : (
        <div data-testid="task-calendar-layout" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-3 sm:p-4 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
          <div data-testid="task-calendar-grid-scroll" className="min-w-0 max-w-full overflow-x-auto">
            <div data-testid="task-calendar-mobile-strip" className="mb-3 md:hidden">
              <div className="flex gap-2 overflow-x-auto pb-1">
                {visibleDays.map((day) => {
                  const key = toLocalDateKey(day);
                  const workload = calendarDays.get(key)!;
                  const hasConflict = conflictDays.has(key);
                  const hasHighLoad =
                    workload.activeCount >= loadWarningThresholds.warningTaskCount ||
                    workload.minutes >= loadWarningThresholds.warningDurationMinutes;
                  const isSelected = isSameDay(day, selectedDate);
                  const isCurrentMonth = mode !== 'month' || isSameMonth(day, anchorDate);

                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onSelectDate(day)}
                      aria-label={`Выбрать ${formatDateOnly(day)}`}
                      className={`min-w-[5.75rem] rounded-xl border px-3 py-2 text-left shadow-sm transition ${
                        isSelected
                          ? 'border-blue-300 bg-blue-50 text-blue-800 ring-2 ring-blue-100'
                          : hasConflict
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : hasHighLoad
                              ? 'border-amber-200 bg-amber-50 text-amber-700'
                              : isCurrentMonth
                                ? 'border-slate-200 bg-white text-slate-700'
                                : 'border-slate-100 bg-slate-50 text-slate-400'
                      }`}
                    >
                      <span className="block text-xs font-semibold uppercase">{WEEKDAY_LABELS[day.getDay() === 0 ? 6 : day.getDay() - 1]}</span>
                      <span className="mt-1 block text-lg font-semibold">{day.getDate()}</span>
                      <span className="mt-1 block text-xs font-medium">
                        {hasConflict ? 'Конфликт' : workload.slots.length > 0 ? `${workload.slots.length} задач` : 'Свободно'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {mode !== 'day' ? (
              <div className="mb-2 grid min-w-[860px] grid-cols-7 gap-2 text-center text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">
                {WEEKDAY_LABELS.map((label) => (
                  <div key={label}>{label}</div>
                ))}
              </div>
            ) : null}

            <div className={`grid gap-2 ${calendarMinWidthClass} ${calendarGridClass}`}>
              {visibleDays.map((day) => {
                const key = toLocalDateKey(day);
                const workload = calendarDays.get(key)!;
                const dayTasks = workload.starts;
                const isSelected = isSameDay(day, selectedDate);
                const isCurrentMonth = mode !== 'month' || isSameMonth(day, anchorDate);
                const isCurrentDay = key === getCurrentTaskDayKey();
                const hasCriticalLoad =
                  workload.activeCount >= loadWarningThresholds.criticalTaskCount ||
                  workload.minutes >= loadWarningThresholds.criticalDurationMinutes;
                const hasHighLoad =
                  workload.activeCount >= loadWarningThresholds.warningTaskCount ||
                  workload.minutes >= loadWarningThresholds.warningDurationMinutes;
                const dayLoadClass =
                  hasCriticalLoad
                    ? 'border-rose-200 bg-rose-50/70'
                    : hasHighLoad
                      ? 'border-amber-200 bg-amber-50/70'
                      : '';

                return (
                  <div
                    key={key}
                    data-testid={`task-calendar-day-${key}`}
                    onDragOver={(event) => {
                      if (!readOnly && (event.dataTransfer.types.includes('application/x-task-id') || event.dataTransfer.types.includes('text/plain'))) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                      }
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (readOnly) return;
                      const taskId = Number(event.dataTransfer.getData('application/x-task-id') || event.dataTransfer.getData('text/plain'));
                      const task = tasks.find((item) => item.id === taskId);
                      if (task) {
                        onMoveTask(task, day);
                      }
                    }}
                    className={`min-h-[128px] rounded-xl border p-2 transition ${
                      isSelected
                        ? 'border-blue-300 bg-blue-50/60 ring-2 ring-blue-100'
                        : isCurrentMonth
                          ? dayLoadClass || 'border-slate-200 bg-white'
                          : 'border-slate-100 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectDate(day)}
                        className="min-w-0 rounded-lg px-1 py-1 text-left transition hover:bg-white/70"
                      >
                        <span className={`block truncate text-sm font-semibold ${isCurrentMonth ? 'text-slate-900' : 'text-slate-400'}`}>
                          {mode === 'day' ? formatDateOnly(day) : day.getDate()}
                        </span>
                        {conflictDays.has(key) ? (
                          <span className="mt-0.5 block text-[11px] font-semibold text-rose-600">
                            Конфликт
                          </span>
                        ) : hasHighLoad ? (
                          <span className={`mt-0.5 block text-[11px] font-semibold ${hasCriticalLoad ? 'text-rose-600' : 'text-amber-600'}`}>
                            Высокая загрузка
                          </span>
                        ) : null}
                      </button>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {onCreateDate ? (
                          <button
                            type="button"
                            onClick={() => onCreateDate(day)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:border-blue-200 hover:text-blue-600"
                            title="Создать задачу на дату"
                            aria-label="Создать задачу на дату"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                        {isCurrentDay ? <span className="h-2 w-2 rounded-full bg-blue-500" /> : null}
                        {workload.slots.length > 0 ? (
                          <span className="rounded-full bg-slate-900 px-2 py-0.5 text-xs font-semibold text-white">{workload.slots.length}</span>
                        ) : null}
                      </span>
                    </div>

                    <div className="mt-2 space-y-1.5">
                      {dayTasks.slice(0, mode === 'day' ? 8 : 3).map((task) => {
                        const moveRestriction = taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                        const canDrag = movingTaskId === null && deadlinePolicyReady && !readOnly && !moveRestriction && isTaskJournalActive(task.status);
                        const hasTimeConflict = conflictTaskIds.has(task.id);
                        const calendarCardTone = getTaskCalendarCardTone(task, colorMode, completedTaskCalendarAction);
                        const tooltipTitle = [
                          ...buildTaskTooltipLines(task),
                          ...(hasTimeConflict ? ['Конфликт: задача пересекается по времени с другой задачей исполнителя.'] : []),
                          ...(moveRestriction ? [moveRestriction] : canDrag ? ['Перетащите карточку на другой день, чтобы перенести срок.'] : []),
                        ].join('\n');
                        return (
                          <button
                            key={task.id}
                            type="button"
                            draggable={canDrag}
                            data-testid={`task-calendar-task-${task.id}`}
                            onDragStart={(event) => {
                              if (!canDrag) {
                                event.preventDefault();
                                return;
                              }
                              event.dataTransfer.setData('application/x-task-id', String(task.id));
                              event.dataTransfer.setData('text/plain', String(task.id));
                              event.dataTransfer.effectAllowed = 'move';
                            }}
                            onClick={() => onEdit(task)}
                            title={tooltipTitle}
                            className={`group relative block w-full rounded-lg border px-2 py-1.5 text-left text-xs transition hover:border-blue-200 hover:bg-blue-50 ${
                              movingTaskId === task.id
                                ? 'border-blue-300 bg-blue-100 opacity-60'
                                : highlightedTaskId === task.id
                                  ? 'border-blue-300 bg-blue-50'
                                  : hasTimeConflict
                                    ? 'border-rose-200 bg-rose-50'
                                    : calendarCardTone
                            }`}
                          >
                            <span className="block truncate font-semibold text-slate-900">{task.title}</span>
                            <span className="mt-0.5 block truncate text-slate-500">{getTaskClientName(task)}</span>
                            <span className="mt-1 block text-[11px] font-semibold text-slate-400">{formatDuration(task.plannedDurationMinutes)}</span>
                            {hasTimeConflict ? (
                              <span className="mt-1 inline-flex rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                Конфликт
                              </span>
                            ) : null}
                            <CalendarTaskTooltip task={task} />
                          </button>
                        );
                      })}
                      {dayTasks.length > (mode === 'day' ? 8 : 3) ? (
                        <button
                          type="button"
                          onClick={() => onSelectDate(day)}
                          className="w-full rounded-lg px-2 py-1 text-left text-xs font-semibold text-blue-600 transition hover:bg-blue-50"
                        >
                          +{dayTasks.length - (mode === 'day' ? 8 : 3)} еще
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <aside className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70">
            <div className="border-b border-slate-200 px-4 py-4">
              <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Загрузка за день</div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-900">{formatDateOnly(selectedDate)}</h3>
                  <p className="mt-1 text-sm text-slate-500">
                    {selectedTasks.length > 0 ? `${selectedTasks.length} задач` : 'Задач нет'}
                  </p>
                  {selectedTasks.length > 0 ? (
                    <p className="mt-0.5 text-xs text-slate-500">Плановая загрузка: {formatTotalDuration(selected.minutes)}</p>
                  ) : null}
                </div>
                {onCreateDate ? (
                  <button
                    type="button"
                    onClick={() => onCreateDate(selectedDate)}
                    className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-50"
                  >
                    <Plus className="h-4 w-4" />
                    Создать
                  </button>
                ) : null}
              </div>
            </div>

            <div className="border-b border-slate-200 px-4 py-3">
              <div className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">Исполнители</div>
              {selectedWorkload.length === 0 ? (
                <div className="mt-2 text-sm text-slate-400">Загрузки нет</div>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {selectedWorkload.map((item) => (
                    <span
                      key={item.key}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${
                        item.hasConflict
                          ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-100'
                          : item.urgent > 0
                            ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-100'
                            : 'bg-white text-slate-600 ring-1 ring-slate-200'
                      }`}
                      title={item.hasConflict ? 'Есть риск перегруза или пересечение по времени' : undefined}
                    >
                      {item.label}: {item.count} · {formatTotalDuration(item.duration)}
                      {item.urgent > 0 ? ` · срочных ${item.urgent}` : ''}
                      {item.overlaps > 0 ? ` · пересечений ${item.overlaps}` : ''}
                    </span>
                  ))}
                </div>
              )}
              {selectedWorkload.some((item) => item.hasConflict) ? (
                <div className="mt-2 rounded-lg border border-rose-100 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  Есть риск конфликта: у исполнителя несколько задач на одно время или высокая дневная загрузка.
                </div>
              ) : null}
            </div>

            <div className="max-h-[460px] space-y-2 overflow-y-auto p-3">
              {selectedTasks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-white px-3 py-8 text-center text-sm text-slate-400">
                  На этот день задач не найдено
                </div>
              ) : selectedTasks.map(({ task }) => {
                const TypeIcon = getTypeMeta(task.type).icon;
                const isReadOnly = readOnly || isTaskReadOnlyForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                const resizeRestriction = taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                const resizeBlocked = readOnly || Boolean(resizeRestriction) || movingTaskId !== null || resizingTaskId === task.id;
                const canCompleteTask = canCompleteTaskForCurrentUser(task, currentUserId, isAdminUser, taskSettings, taskPermissions);
                const isAwaitingApproval = isTaskAwaitingApproval(task);
                const reviewableApprovalParticipant = getReviewableApprovalParticipant(task, currentUserId);
                const useSeparateApprovalAction = isAwaitingApproval
                  && taskSettings.approvalQuickActionMode === 'separateButton';
                const approvalCompletionDisabled = isAwaitingApproval
                  && (taskSettings.approvalQuickActionMode === 'separateButton'
                    || !reviewableApprovalParticipant);
                const isOverdue = isTaskOverdue(task);
                return (
                  <article key={task.id} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                    <div className="flex items-start justify-between gap-3">
                      <button type="button" onClick={() => onEdit(task)} className="min-w-0 text-left">
                        <div className="truncate text-sm font-semibold text-slate-900">{task.title}</div>
                        <div className="mt-1 truncate text-xs text-slate-500">{getTaskClientName(task)}</div>
                        {getTaskCaseTitle(task) ? <div className="mt-0.5 truncate text-xs text-slate-500">{getTaskCaseTitle(task)}</div> : null}
                      </button>
                      <div className="shrink-0 text-right">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${statusClass(task.status)}`}>
                          {getStatusLabel(task.status)}
                        </span>
                        {isOverdue ? <div className="mt-1 text-[11px] font-semibold text-rose-600">Просрочена</div> : null}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1">
                        <Clock3 className="h-3.5 w-3.5" />
                        {formatDateTime(task.dueAt)}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1">
                        <TimerReset className="h-3.5 w-3.5" />
                        {formatDuration(task.plannedDurationMinutes)}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-1">
                        <TypeIcon className="h-3.5 w-3.5" />
                        {getTypeMeta(task.type).label}
                      </span>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onResizeTask(task, -15)}
                        disabled={resizeBlocked || normalizeTaskDuration(task.plannedDurationMinutes) <= 15}
                        className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                        title={resizeRestriction ?? 'Уменьшить длительность на 15 минут'}
                      >
                        −15 мин
                      </button>
                      <button
                        type="button"
                        onClick={() => onResizeTask(task, 15)}
                        disabled={resizeBlocked || normalizeTaskDuration(task.plannedDurationMinutes) >= MAX_TASK_DURATION_MINUTES}
                        className="inline-flex h-9 flex-1 items-center justify-center rounded-xl border border-blue-200 bg-white text-sm font-semibold text-blue-700 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                        title={resizeRestriction ?? 'Увеличить длительность на 15 минут'}
                      >
                        +15 мин
                      </button>
                    </div>
                    {deadlinePolicyReady && !readOnly && isTaskJournalActive(task.status) && (task.clientId || task.legalEntityId)
                      && !taskDeadlineMoveRestriction(task, currentUserId, isAdminUser, taskSettings, taskPermissions) ? (
                      <button type="button" onClick={() => onOpenMove(task)} disabled={movingTaskId !== null}
                        aria-label={`Перенести задачу «${task.title}»`}
                        className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">
                        <CalendarClock className="h-4 w-4" /> Перенести
                      </button>
                    ) : null}
                    {!isReadOnly && useSeparateApprovalAction ? (
                      <button
                        type="button"
                        onClick={() => reviewableApprovalParticipant && onReviewApproval(task, reviewableApprovalParticipant)}
                        disabled={!reviewableApprovalParticipant}
                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-violet-200 px-3 py-2 text-sm font-semibold text-violet-700 transition hover:bg-violet-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-transparent"
                        title={reviewableApprovalParticipant ? 'Рассмотреть согласование' : 'Задача находится на согласовании у другого сотрудника'}
                      >
                        <Scale className="h-4 w-4" />
                        Рассмотреть согласование
                      </button>
                    ) : null}
                    {!isReadOnly && (canCompleteTask || isAwaitingApproval) ? (
                      <button
                        type="button"
                        onClick={() => onDone(task)}
                        disabled={approvalCompletionDisabled}
                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-200 px-3 py-2 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-transparent"
                        title={approvalCompletionDisabled ? 'Задача находится на согласовании' : isAwaitingApproval ? 'Открыть окно согласования' : taskCompletionLabel(task, taskSettings, currentUserId)}
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {isAwaitingApproval ? 'Согласование' : taskCompletionLabel(task, taskSettings, currentUserId)}
                      </button>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}

export function TaskDaySchedulePanel({
  tasks,
  selectedDueAt,
  plannedDurationMinutes,
  assigneeUserId,
  assigneeName,
  currentTaskId,
}: {
  tasks: TaskJournalItem[];
  selectedDueAt: string;
  plannedDurationMinutes: number | null | undefined;
  assigneeUserId?: number | null;
  assigneeName?: string;
  currentTaskId: number | null;
}) {
  const selectedDate = useMemo(() => parseLocalInputDate(selectedDueAt), [selectedDueAt]);
  const plannedDuration = storedTaskDuration(plannedDurationMinutes);
  const assigneeLabel = assigneeName?.trim() || 'Исполнитель не выбран';
  const hasAssigneeFilter = Boolean(assigneeUserId || assigneeName?.trim());

  const dayTasks = useMemo(() => {
    if (!selectedDate) {
      return [];
    }

    return tasks
      .filter((task) => {
        const due = new Date(task.dueAt);
        return !Number.isNaN(due.getTime()) && isSameTaskDay(task.dueAt, selectedDate);
      })
      .sort((a, b) => getTaskStartMinute(a) - getTaskStartMinute(b) || a.id - b.id);
  }, [selectedDate, tasks]);

  const activeDayTasks = useMemo(() => dayTasks.filter((task) => isTaskJournalActive(task.status)), [dayTasks]);
  const assigneeDayTasks = useMemo(
    () => dayTasks.filter((task) => taskMatchesAssignee(task, assigneeUserId, assigneeName)),
    [assigneeName, assigneeUserId, dayTasks],
  );
  const activeAssigneeDayTasks = useMemo(
    () => assigneeDayTasks.filter((task) => isTaskJournalActive(task.status)),
    [assigneeDayTasks],
  );
  const visibleScheduleTasks = hasAssigneeFilter ? assigneeDayTasks : dayTasks;
  const activeVisibleScheduleTasks = hasAssigneeFilter ? activeAssigneeDayTasks : activeDayTasks;
  const scheduleOwnerLabel = hasAssigneeFilter ? assigneeLabel : 'Все исполнители';

  const selectedStartMinute = selectedDate ? getMinuteOfDay(selectedDate) : null;
  const selectedEndMinute = selectedStartMinute === null ? null : selectedStartMinute + plannedDuration;
  const conflictSource = hasAssigneeFilter ? activeAssigneeDayTasks : activeDayTasks;
  const conflicts = selectedStartMinute === null || selectedEndMinute === null
    ? []
    : conflictSource.filter((task) =>
      task.id !== currentTaskId &&
      intervalsOverlap(selectedStartMinute, selectedEndMinute, getTaskStartMinute(task), getTaskEndMinute(task)));
  const visibleScheduleLoadMinutes = activeVisibleScheduleTasks.reduce((sum, task) => sum + storedTaskDuration(task.plannedDurationMinutes), 0);

  if (!selectedDate) {
    return (
      <section data-testid="task-day-schedule-panel" className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-500">
        Выберите дату и время, чтобы увидеть расписание и загрузку на день.
      </section>
    );
  }

  return (
    <section data-testid="task-day-schedule-panel" className="rounded-2xl border border-blue-100 bg-blue-50/40 p-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-blue-700">
            <CalendarClock className="h-4 w-4" />
            Расписание на день
          </div>
          <h3 className="mt-1 text-base font-semibold text-slate-900">
            {formatDateOnly(selectedDate)}, слот {formatTimeRange(selectedDate, plannedDuration)}
          </h3>
          <p className="mt-1 text-sm text-slate-500">
            {scheduleOwnerLabel}: {activeVisibleScheduleTasks.length} активных задач · {formatTotalDuration(visibleScheduleLoadMinutes)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs font-semibold">
          <span className="rounded-full bg-white px-3 py-1 text-slate-600 ring-1 ring-slate-200">
            Всего: {visibleScheduleTasks.length}
          </span>
          <span className="rounded-full bg-white px-3 py-1 text-slate-600 ring-1 ring-slate-200">
            Активных: {activeVisibleScheduleTasks.length} · {formatTotalDuration(visibleScheduleLoadMinutes)}
          </span>
          <span className={`rounded-full px-3 py-1 ring-1 ${conflicts.length > 0 ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200'}`}>
            {conflicts.length > 0 ? `Пересечения: ${conflicts.length}` : 'Свободно'}
          </span>
        </div>
      </div>

      {visibleScheduleTasks.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-blue-200 bg-white/70 px-4 py-5 text-sm text-slate-500">
          {hasAssigneeFilter ? 'На выбранный день у выбранного исполнителя задач пока нет.' : 'На выбранный день задач пока нет.'}
        </div>
      ) : (
        <div className="mt-4 max-h-64 space-y-2 overflow-y-auto pr-1">
          {visibleScheduleTasks.map((task) => {
            const start = new Date(task.dueAt);
            const duration = storedTaskDuration(task.plannedDurationMinutes);
            const isCurrent = task.id === currentTaskId;
            const sameAssignee = taskMatchesAssignee(task, assigneeUserId, assigneeName);
            const isConflict = conflicts.some((item) => item.id === task.id);
            const assigneeNames = getTaskAssigneeNames(task).join(', ');
            const isOverdue = isTaskOverdue(task);

            return (
              <article
                key={task.id}
                className={`rounded-xl border bg-white px-3 py-2 shadow-sm ${
                  isConflict
                    ? 'border-rose-200 ring-1 ring-rose-200'
                    : sameAssignee
                      ? 'border-blue-200'
                      : 'border-slate-200'
                }`}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">{formatTimeRange(start, duration)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${statusClass(task.status)}`}>
                        {getStatusLabel(task.status)}
                      </span>
                      {isOverdue ? (
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">
                          Просрочена
                        </span>
                      ) : null}
                      {isCurrent ? (
                        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-700">
                          Текущая
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 truncate text-sm font-semibold text-slate-800">{task.title}</p>
                    <p className="mt-0.5 truncate text-xs text-slate-500">{assigneeNames}</p>
                  </div>
                  <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${sameAssignee ? 'bg-blue-50 text-blue-700' : 'bg-slate-50 text-slate-500'}`}>
                    {formatDuration(duration)}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

const CREATION_CONFLICT_MESSAGE = 'У исполнителя уже есть задача на это время.';
type CreationScheduleResult = { text: string; conflict: boolean };

function parseWeekScheduleInput(value: string, timeZoneId: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const instant = parseInstant(fromTimeZoneDateTimeInput(value, timeZoneId));
  // A local time skipped by the spring clock change has no matching instant.
  return toTimeZoneDateTimeInput(instant, timeZoneId) === value ? instant : null;
}

function useNewTaskScheduleCheck(form: TaskForm, assignees: string[], enabled: boolean, calendarView: boolean, policy: TaskCalendarConflictPolicy) {
  const keys = JSON.stringify([...assignees].sort());
  const start = parseLocalInputDate(form.dueAt)?.getTime() ?? NaN;
  const duration = normalizeTaskDuration(form.plannedDurationMinutes);
  const { confirm } = useDialog();
  const toast = useToast();
  const [message, setMessage] = useState('');
  const active = useRef<(() => Promise<CreationScheduleResult>) | null>(null);

  useEffect(() => {
    setMessage('');
    if (!enabled || !Number.isFinite(start) || keys === '[]') return undefined;
    const controller = new AbortController();
    const next = { id: 0, start, end: start + duration * 60_000 };
    let pending: Promise<CreationScheduleResult> | undefined;
    // A fast save starts the same lookup immediately, even before the timer fires.
    const check = () => {
      pending ??= findScheduleConflict(next, JSON.parse(keys) as string[], calendarView, controller.signal)
        .then((conflict) => ({ text: conflict ? CREATION_CONFLICT_MESSAGE : '', conflict: Boolean(conflict) }))
        .catch(() => ({ text: 'Не удалось проверить занятость.', conflict: false }))
        .then((result) => {
          if (!controller.signal.aborted) setMessage(result.text);
          // Повторное создание в режиме запрета должно заново проверить тот же интервал.
          if (result.text && policy === 'block') pending = undefined;
          return result;
        });
      return pending;
    };
    const timer = window.setTimeout(check, 350);
    active.current = () => {
      window.clearTimeout(timer);
      return check();
    };
    return () => {
      active.current = null;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [start, duration, keys, calendarView, enabled, policy]);

  const confirmSchedule = async (isDraftCurrent: () => boolean): Promise<TaskCreationSchedule | null | undefined> => {
    const check = active.current;
    if (!check) return undefined;
    const canContinue = () => {
      if (active.current !== check) return false;
      if (isDraftCurrent()) return true;
      toast.info('Во время проверки занятости черновик изменился. Проверьте правки и нажмите «Создать задачу» ещё раз.', 'Журнал задач');
      return false;
    };
    const confirmWarning = async (description: string) => {
      const accepted = await confirm({
        title: 'Создать задачу на выбранное время?',
        description,
        confirmLabel: 'Создать всё равно',
        cancelLabel: 'Вернуться к расписанию',
      });
      return accepted && canContinue();
    };
    const { text, conflict } = await check();
    if (!canContinue()) return null;
    if (text) {
      if (policy === 'block') {
        toast.error(text + ' Выберите другое время или повторите проверку.', 'Журнал задач');
        return null;
      }
      if (!await confirmWarning(text)) return null;
      // Подтверждение ошибки загрузки не означает согласия на пересечение.
      if (conflict) return { confirmed: true };
    }
    return {
      confirmed: false,
      confirmConflict: async () => {
        if (!canContinue()) return false;
        setMessage(CREATION_CONFLICT_MESSAGE);
        return confirmWarning(CREATION_CONFLICT_MESSAGE);
      },
    };
  };
  return { message, confirmSchedule };
}

function TaskWeekScheduleDialog({
  open,
  calendarView,
  selectedDueAt,
  plannedDurationMinutes,
  assigneeUserId,
  assigneeName,
  assigneeConflictKeys,
  currentTaskId,
  taskTitle,
  readOnly,
  onClose,
  onApply,
}: {
  open: boolean;
  calendarView: boolean;
  selectedDueAt: string;
  plannedDurationMinutes: number | null | undefined;
  assigneeUserId?: number | null;
  assigneeName?: string;
  assigneeConflictKeys: string[];
  currentTaskId: number | null;
  taskTitle: string;
  readOnly: boolean;
  onClose: () => void;
  onApply: (dueAt: string, durationMinutes: number) => void;
}) {
  const timeZoneId = activeTaskJournalTimeZoneId;
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const handleDialogKeyDown = useModalFocusTrap(dialogRef, open, onClose, readOnly ? undefined : inputRef);
  const [draftInput, setDraftInput] = useState(selectedDueAt);
  const draftDate = useMemo(() => parseWeekScheduleInput(draftInput, timeZoneId), [draftInput, timeZoneId]);
  const [draftDuration, setDraftDuration] = useState(storedTaskDuration(plannedDurationMinutes));
  const [weekAnchor, setWeekAnchor] = useState(() => getCalendarDateForTaskValue(draftDate ?? new Date()));
  const [scheduleState, setScheduleState] = useState<{
    key: string;
    tasks: TaskJournalItem[];
    error: string | null;
  }>({ key: '', tasks: [], error: null });
  const [reloadVersion, setReloadVersion] = useState(0);
  const resizeStateRef = useRef<{ startY: number; duration: number } | null>(null);
  const weekStart = startOfWeek(weekAnchor);
  const weekFrom = fromTimeZoneDateTimeInput(`${toLocalDateKey(weekStart)}T00:00`, timeZoneId);
  const weekTo = fromTimeZoneDateTimeInput(`${toLocalDateKey(addDays(weekStart, 7))}T00:00`, timeZoneId);
  const assigneeKeysJson = JSON.stringify([...new Set(assigneeConflictKeys)].sort());
  // A retained multi-day duration can reach beyond the editor's normal eight-hour range.
  const endBuffer = Math.max(MAX_TASK_DURATION_MINUTES, storedTaskDuration(plannedDurationMinutes));
  const requestKey = JSON.stringify([currentTaskId, timeZoneId, weekFrom, weekTo, endBuffer, assigneeKeysJson, calendarView, reloadVersion]);
  const loadingSchedule = scheduleState.key !== requestKey;
  const scheduleError = !loadingSchedule ? scheduleState.error : null;
  const hasAssignees = assigneeConflictKeys.length > 0;

  useEffect(() => {
    // Prepare the selected week while closed too, so opening does not first
    // request a stale week left over from the initial mount or previous visit.
    const nextDate = parseWeekScheduleInput(selectedDueAt, timeZoneId);
    setDraftInput(selectedDueAt);
    setDraftDuration(storedTaskDuration(plannedDurationMinutes));
    setWeekAnchor(getCalendarDateForTaskValue(nextDate ?? new Date()));
    resizeStateRef.current = null;
  }, [open, currentTaskId, plannedDurationMinutes, selectedDueAt, timeZoneId]);

  useEffect(() => {
    // Returning to the previous week while a request is pending also requires a fresh check.
    setScheduleState({ key: '', tasks: [], error: null });
    if (!open) return undefined;
    const controller = new AbortController();
    // Eight hours is the maximum task duration. Include both adjoining edges:
    // an existing task can start before Monday, and a draft can end after Sunday.
    void loadTaskWeekSchedule({
      from: new Date(Date.parse(weekFrom) - MAX_TASK_DURATION_MINUTES * 60_000).toISOString(),
      to: new Date(Date.parse(weekTo) + endBuffer * 60_000 - 1).toISOString(),
      assigneeKeys: JSON.parse(assigneeKeysJson) as string[],
      calendarView,
      signal: controller.signal,
    }).then((loadedTasks) => {
      if (!controller.signal.aborted) setScheduleState({ key: requestKey, tasks: loadedTasks, error: null });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setScheduleState({ key: requestKey, tasks: [], error: extractDisplayErrorMessage(error, 'Не удалось загрузить занятость исполнителей.') });
      }
    });
    return () => controller.abort();
  }, [open, weekFrom, weekTo, endBuffer, assigneeKeysJson, calendarView, requestKey]);

  useEffect(() => {
    if (!open || readOnly) return undefined;
    const handlePointerMove = (event: PointerEvent) => {
      const resizeState = resizeStateRef.current;
      if (!resizeState) return;
      const minuteDelta = Math.round(((event.clientY - resizeState.startY) / TIMELINE_MINUTE_HEIGHT) / TIMELINE_SNAP_MINUTES) * TIMELINE_SNAP_MINUTES;
      setDraftDuration(minuteDelta === 0 ? resizeState.duration : normalizeTaskDuration(resizeState.duration + minuteDelta));
    };
    const handlePointerUp = () => {
      resizeStateRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      resizeStateRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [open, readOnly]);

  if (!open) return null;

  const visibleDays = Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(weekAnchor), index));
  const assigneeTasks = (loadingSchedule ? [] : scheduleState.tasks)
    .filter((task) => task.id !== currentTaskId)
    .filter((task) => isTaskJournalActive(task.status))
    .filter((task) => {
      if (assigneeConflictKeys.length > 0) {
        const taskKeys = getTaskAssigneeConflictKeys(task);
        return taskKeys.some((key) => assigneeConflictKeys.includes(key));
      }
      return taskMatchesAssignee(task, assigneeUserId, assigneeName);
    });
  const weekStartMs = parseInstant(weekFrom).getTime();
  const weekEndMs = parseInstant(weekTo).getTime();
  const scheduleTasks = assigneeTasks.filter(task => {
    const slot = taskScheduleInterval(task);
    return intervalsOverlap(weekStartMs, weekEndMs, slot.start, slot.end);
  });
  const draftStartMinute = draftDate ? getMinuteOfDay(draftDate) : 0;
  const conflicts = draftDate ? assigneeTasks.filter(task => {
    const slot = taskScheduleInterval(task);
    return intervalsOverlap(draftDate.getTime(), draftDate.getTime() + draftDuration * 60000, slot.start, slot.end);
  }) : [];
  const timelineHeight = (TIMELINE_END_HOUR - TIMELINE_START_HOUR) * TIMELINE_HOUR_HEIGHT;
  const draftTop = Math.max(0, (draftStartMinute - TIMELINE_START_MINUTE) * TIMELINE_MINUTE_HEIGHT);
  const draftHeight = Math.max(36, Math.min(timelineHeight - draftTop, draftDuration * TIMELINE_MINUTE_HEIGHT));
  const draftDayKey = draftDate ? getTaskDateKey(draftDate, timeZoneId) : '';
  const draftInVisibleWeek = visibleDays.some((day) => toLocalDateKey(day) === draftDayKey);
  const assigneeLabel = assigneeName?.trim() || 'исполнителя';

  const changeDraftInput = (value: string) => {
    if (readOnly) return;
    setDraftInput(value);
    const next = parseWeekScheduleInput(value, timeZoneId);
    if (next) setWeekAnchor(getCalendarDateForTaskValue(next));
  };

  const moveDraft = (day: Date, relativeY: number) => {
    if (readOnly) return;
    setDraftInput(toTimeZoneDateTimeInput(buildTimelineDropDate(day, relativeY), timeZoneId));
  };

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="Расписание задачи на неделю" onKeyDown={handleDialogKeyDown}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-3 backdrop-blur-sm" data-testid="task-week-schedule-dialog">
      <div className="flex max-h-[96dvh] w-full max-w-7xl flex-col overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <div className="flex items-center gap-2 text-lg font-semibold text-slate-950">
              <CalendarClock className="h-5 w-5 text-blue-600" />
              Расписание задачи на неделю
            </div>
            <p className="mt-1 text-sm text-slate-500">Введите дату и время или перетащите задачу. Длительность можно изменить кнопками внизу.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Закрыть расписание"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setWeekAnchor(addDays(weekAnchor, -7))} className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white" aria-label="Предыдущая неделя"><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" onClick={() => setWeekAnchor(getCurrentCalendarDate())} className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">Сегодня</button>
            <button type="button" onClick={() => setWeekAnchor(addDays(weekAnchor, 7))} className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white" aria-label="Следующая неделя"><ChevronRight className="h-4 w-4" /></button>
            <span className="ml-2 text-sm font-semibold text-slate-700">{formatPeriodTitle(weekAnchor, 'week')}</span>
          </div>
          <label className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-700">
            Начало ({timeZoneId})
            <input ref={inputRef} type="datetime-local" aria-label="Дата и время в расписании"
              className="h-9 max-w-full rounded-lg border border-slate-300 bg-white px-2 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              disabled={readOnly} aria-invalid={!draftDate} value={draftInput}
              onChange={event => changeDraftInput(event.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span className="rounded-full bg-white px-3 py-1.5 text-slate-600 ring-1 ring-slate-200">{assigneeLabel}</span>
            <span className="rounded-full bg-blue-50 px-3 py-1.5 text-blue-700 ring-1 ring-blue-200">
              {draftDate && <>{formatTimeRange(draftDate, draftDuration)} · </>}{formatDuration(draftDuration)}
            </span>
            <span role="status" className={`rounded-full px-3 py-1.5 ring-1 ${loadingSchedule || scheduleError || !hasAssignees || !draftInVisibleWeek ? 'bg-slate-100 text-slate-600 ring-slate-200' : conflicts.length > 0 ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200'}`}>
              {!draftInput ? 'Введите дату и время' : !draftDate ? 'Такого времени нет в выбранном часовом поясе'
                : loadingSchedule ? 'Загрузка занятости…' : scheduleError ? 'Занятость не проверена' : !hasAssignees ? 'Выберите исполнителя' : !draftInVisibleWeek ? 'Выберите время на этой неделе' : conflicts.length > 0 ? `Найдено пересечений: ${conflicts.length}` : 'Время свободно'}
            </span>
          </div>
        </div>

        {scheduleError ? (
          <div role="alert" className="flex items-center justify-between gap-3 border-b border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-800">
            <span>{scheduleError} Выбор времени доступен после загрузки расписания.</span>
            <button type="button" onClick={() => setReloadVersion((value) => value + 1)} className="shrink-0 rounded-lg border border-rose-300 px-3 py-1 font-semibold">Повторить загрузку</button>
          </div>
        ) : null}
        <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">Показаны доступные вам активные задачи всех выбранных исполнителей, независимо от фильтров журнала.</p>
        {conflicts.length > 0 ? (
          <div role="alert" className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-sm font-medium text-rose-800">
            Выберите свободный слот: задача пересекается с «{conflicts[0].title}» ({formatTimeRange(parseInstant(conflicts[0].dueAt), storedTaskDuration(conflicts[0].plannedDurationMinutes))}).
          </div>
        ) : null}

        <div className="min-h-36 flex-1 overflow-auto p-3">
          <div className="min-w-[980px] overflow-hidden rounded-xl border border-slate-200">
            <div className="grid grid-cols-[72px_repeat(7,minmax(128px,1fr))] border-b border-slate-200 bg-slate-50">
              <div className="px-2 py-3 text-center text-xs font-semibold text-slate-400">Время</div>
              {visibleDays.map((day, index) => (
                <div key={toLocalDateKey(day)} aria-current={toLocalDateKey(day) === draftDayKey ? 'date' : undefined}
                  className={`border-l border-slate-200 px-2 py-2 text-center ${toLocalDateKey(day) === draftDayKey ? 'bg-blue-50' : ''}`}>
                  <div className="text-xs font-semibold uppercase text-slate-400">{WEEKDAY_LABELS[index]}</div>
                  <div className="text-lg font-bold text-slate-800">{day.getDate()}</div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-[72px_repeat(7,minmax(128px,1fr))]">
              <div className="relative bg-slate-50" style={{ height: timelineHeight }}>
                {getTimelineHourLabels().map((hour, index) => <div key={hour} className="absolute right-2 -translate-y-2 text-xs font-semibold text-slate-500" style={{ top: index * TIMELINE_HOUR_HEIGHT }}>{String(hour).padStart(2, '0')}:00</div>)}
              </div>
              {visibleDays.map((day) => {
                const key = toLocalDateKey(day);
                const dayTasks = scheduleTasks.filter((task) => getTaskDateKey(task.dueAt) === key);
                return (
                  <div
                    key={key}
                    data-testid={`task-week-schedule-day-${key}`}
                    className={`relative border-l border-slate-200 ${key === draftDayKey ? 'bg-blue-50/30' : 'bg-white'}`}
                    style={{ height: timelineHeight }}
                    onClick={(event) => {
                      if (event.target !== event.currentTarget) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      moveDraft(day, event.clientY - rect.top);
                    }}
                    onDragOver={(event) => { if (!readOnly) event.preventDefault(); }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const rect = event.currentTarget.getBoundingClientRect();
                      moveDraft(day, event.clientY - rect.top);
                    }}
                  >
                    {getTimelineHourLabels().slice(0, -1).map((hour, index) => <div key={hour} className="pointer-events-none absolute left-0 right-0 border-t border-slate-200" style={{ top: index * TIMELINE_HOUR_HEIGHT }} />)}
                    {dayTasks.map((task) => {
                      const start = getTaskStartMinute(task);
                      const duration = storedTaskDuration(task.plannedDurationMinutes);
                      return (
                        <div key={task.id} className="absolute left-1 right-1 overflow-hidden rounded-md border border-slate-300 bg-slate-100 px-1.5 py-1 text-[11px] text-slate-700 shadow-sm" style={{ top: Math.max(0, (start - TIMELINE_START_MINUTE) * TIMELINE_MINUTE_HEIGHT), height: Math.max(28, duration * TIMELINE_MINUTE_HEIGHT) }} title={`${task.title} · ${formatTimeRange(parseInstant(task.dueAt), duration)}`}>
                          <div className="truncate font-semibold">{task.title}</div><div className="truncate">{formatTimeRange(parseInstant(task.dueAt), duration)}</div>
                        </div>
                      );
                    })}
                    {draftDate && key === draftDayKey ? (
                      <div
                        draggable={!readOnly}
                        data-testid="task-week-schedule-current"
                        onDragStart={(event) => { event.dataTransfer.setData('text/plain', 'current-task'); event.dataTransfer.effectAllowed = 'move'; }}
                        className={`absolute left-1 right-1 z-20 overflow-hidden rounded-lg border-2 px-2 py-1 text-xs text-white shadow-lg ${conflicts.length > 0 ? 'border-rose-800 bg-rose-600' : 'border-blue-800 bg-blue-600'} ${readOnly ? 'cursor-default' : 'cursor-grab'}`}
                        style={{ top: draftTop, height: draftHeight }}
                      >
                        <div className="truncate font-bold">{taskTitle.trim() || 'Текущая задача'}</div>
                        <div className="truncate font-semibold">{formatTimeRange(draftDate, draftDuration)}</div>
                        {!readOnly ? <button type="button" aria-label="Изменить длительность задачи" title="Потяните, чтобы изменить длительность" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); resizeStateRef.current = { startY: event.clientY, duration: draftDuration }; }} className="absolute bottom-0 left-0 right-0 h-3 cursor-ns-resize border-t border-white/60 bg-white/20" /> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <button type="button" disabled={readOnly || draftDuration <= 15} onClick={() => setDraftDuration((value) => normalizeTaskDuration(value - 15))} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-40">− 15 мин</button>
            <button type="button" disabled={readOnly || draftDuration >= 480} onClick={() => setDraftDuration((value) => normalizeTaskDuration(value + 15))} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold disabled:opacity-40">+ 15 мин</button>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600">Отмена</button>
            <button type="button" disabled={readOnly || !draftDate || loadingSchedule || Boolean(scheduleError) || !hasAssignees || !draftInVisibleWeek || conflicts.length > 0} onClick={() => onApply(draftInput, draftDuration)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-300" title={conflicts.length > 0 ? 'Сначала выберите свободное время' : 'Применить дату и длительность'}>Применить расписание</button>
          </div>
        </div>
      </div>
    </div>
  );
}

type TaskCardChrome = 'legacy' | 'modern';

function QuickTaskCreateModal({
  saving,
  onCancel,
  onSubmit,
}: {
  saving: boolean;
  onCancel: () => void;
  onSubmit: (values: { title: string; description: string; dueAt: string }) => void;
}) {
  const defaultDueAt = useMemo(() => {
    const value = new Date();
    value.setHours(value.getHours() + 2);
    value.setSeconds(0, 0);
    return toLocalInputValue(value.toISOString());
  }, []);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueAt, setDueAt] = useState(defaultDueAt);
  const canSubmit = Boolean(title.trim() && dueAt && !saving);

  return (
    <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-950/45 p-3" role="dialog" aria-modal="true" aria-labelledby="quick-task-title">
      <form
        className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl sm:p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) {
            onSubmit({ title, description, dueAt });
          }
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-[0.16em] text-amber-700">Создание без привязки</div>
            <h2 id="quick-task-title" className="mt-1 text-xl font-bold text-slate-900">Быстрая задача</h2>
          </div>
          <button type="button" onClick={onCancel} disabled={saving} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100" aria-label="Закрыть">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <label className="block text-sm font-semibold text-slate-700">
            Наименование задачи
            <input
              autoFocus
              data-testid="quick-task-title-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Что нужно сделать"
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Краткое описание
            <textarea
              data-testid="quick-task-description-input"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Добавьте детали, если они уже известны"
              rows={3}
              className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Срок
            <SystemDateInput
              type="datetime-local"
              data-testid="quick-task-due-at-input"
              value={dueAt}
              onChange={(event) => setDueAt(event.target.value)}
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
            />
          </label>
          <div className="rounded-xl border border-sky-100 bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-800">
            После сохранения задачу можно открыть, дополнить и привязать к клиенту или делу.
          </div>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 disabled:opacity-50">
            Отмена
          </button>
          <button type="submit" disabled={!canSubmit} className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:bg-slate-300">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Сохранить
          </button>
        </div>
      </form>
    </div>
  );
}

function TaskBillingCreateWizard({
  counterpartyOptions,
  checkContract = false,
  initialDefaults,
  mode = 'create',
  autoLoadBilling = false,
  canViewCases,
  referenceScope,
  canContinue,
  onCancel,
  onContinue,
}: {
  counterpartyOptions: LookupSelectOption[];
  initialDefaults: Partial<TaskJournalUpsertPayload>;
  mode?: 'create' | 'edit';
  checkContract?: boolean;
  autoLoadBilling?: boolean;
  canViewCases: boolean;
  referenceScope: string;
  canContinue: boolean;
  onCancel: () => void;
  onContinue: (defaults: Partial<TaskJournalUpsertPayload>) => void;
}) {
  const initialCounterparty = initialDefaults.clientId
    ? `client:${initialDefaults.clientId}`
    : initialDefaults.legalEntityId
      ? `legal:${initialDefaults.legalEntityId}`
      : '';
  const [counterparty, setCounterparty] = useState(initialCounterparty);
  const [counterpartySearchPending, setCounterpartySearchPending] = useState(false);
  const [clientCaseId, setClientCaseId] = useState(initialDefaults.clientCaseId ? String(initialDefaults.clientCaseId) : '');
  const [step, setStep] = useState<'binding' | 'billing'>('binding');
  const [billingState, setBillingState] = useState<{ scope: string; owner: DocumentDeliveryRead; context: TaskBillingContext } | null>(null);
  const [selectedContractId, setSelectedContractId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const autoLoadAttemptedRef = useRef<DocumentDeliveryRead | null>(null);
  const [kind, rawId] = counterparty.split(':');
  const ownerId = Number(rawId) || null;
  const clientId = kind === 'client' ? ownerId : null;
  const legalEntityId = kind === 'legal' ? ownerId : null;
  const wizardOwner = useDocumentDeliveryOwner(JSON.stringify([referenceScope, canContinue, mode, initialDefaults.clientId, initialDefaults.legalEntityId, initialDefaults.clientCaseId]));
  const caseReadOwner = useDocumentDeliveryOwner(JSON.stringify([wizardOwner.scope, counterparty, canViewCases]));
  const { cases, loading: casesLoading, error: casesError, refresh: refreshCases } = useClientCases(clientId ?? undefined, {
    enabled: canContinue && canViewCases && Boolean(ownerId),
    legalEntityId: legalEntityId ?? undefined,
  }, caseReadOwner);
  const availableCases = casesError ? [] : cases.filter((item) => !isClosedClientCase(item) || (item.id === initialDefaults.clientCaseId && String(item.id) === clientCaseId));
  const selectedCase = availableCases.find((item) => String(item.id) === clientCaseId) ?? null;
  const selectedCounterparty = counterpartyOptions.find((item) => item.value === counterparty) ?? null;
  const { scope: billingScope, capture: captureBilling, begin: beginBilling, busy: loading } = useDocumentDeliveryOwner(JSON.stringify([caseReadOwner.scope, clientCaseId, counterpartySearchPending]));
  const billingRequest = useRef<AbortController | null>(null);
  const billingContext = billingState?.scope === billingScope && billingState.owner.isCurrent() ? billingState.context : null;
  const visibleStep = step === 'billing' && billingContext ? 'billing' : 'binding';
  const canReadBilling = canContinue && canViewCases && Boolean(ownerId && selectedCase) && !casesLoading && !casesError && !counterpartySearchPending;
  const canCompleteBinding = canContinue && Boolean(ownerId) && !counterpartySearchPending && (!clientCaseId || Boolean(canViewCases && selectedCase && !casesLoading && !casesError));
  useLayoutEffect(() => {
    setBillingState(null); setSelectedContractId(''); setStep('binding'); setError(null);
    return () => { billingRequest.current?.abort(); billingRequest.current = null; };
  }, [billingScope]);
  const requireContract = mode === 'create' && billingContext?.requireContractOnTaskCreation === true;
  const selectedContract = billingContext?.contracts.find((item) => String(item.id) === selectedContractId) ?? null;
  const needsContractChoice = mode === 'create' && !selectedContract && (requireContract || (billingContext?.contracts.length ?? 0) > 1);

  const loadBilling = useCallback(async () => {
    if (!canReadBilling) return;
    const operation = beginBilling('billing');
    const owner = captureBilling();
    if (!operation || !owner) return;
    const controller = new AbortController();
    billingRequest.current?.abort(); billingRequest.current = controller;
    setError(null);
    try {
      const context = await apiService.getTaskBillingContext({
        clientId: clientId ?? undefined,
        legalEntityId: legalEntityId ?? undefined,
        clientCaseId: Number(clientCaseId),
      }, { signal: controller.signal });
      if (!operation.isCurrent() || controller.signal.aborted) return;
      const strict = mode === 'create' && context.requireContractOnTaskCreation;
      const contracts = strict ? context.contracts.filter(item => item.status === 'Concluded') : context.contracts;
      setBillingState({ scope: billingScope, owner, context: { ...context, contracts } });
      setSelectedContractId(contracts[0] && (mode !== 'create' || contracts.length === 1) ? String(contracts[0].id) : '');
      setStep('billing');
    } catch (loadError) {
      if (operation.isCurrent() && !controller.signal.aborted) setError(extractDisplayErrorMessage(loadError, 'Не удалось проверить договор по делу.'));
    } finally {
      if (billingRequest.current === controller) billingRequest.current = null;
      operation.finish();
    }
  }, [beginBilling, captureBilling, billingScope, canReadBilling, clientCaseId, clientId, legalEntityId, mode]);

  useEffect(() => {
    if (!autoLoadBilling || autoLoadAttemptedRef.current?.isCurrent() || !canReadBilling) return;
    const owner = captureBilling();
    if (!owner) return;
    autoLoadAttemptedRef.current = owner;
    void loadBilling();
  }, [autoLoadBilling, canReadBilling, captureBilling, loadBilling]);

  const complete = (classification: 'billable' | 'internal') => {
    if (!canCompleteBinding || !wizardOwner.capture() || !captureBilling()) return;
    if (classification === 'billable' && (!canReadBilling || !billingContext || needsContractChoice)) return;
    if (requireContract && (!selectedContract || classification !== 'billable')) return;
    const contract = classification === 'billable' ? selectedContract : null;
    const selectedCaseId = selectedCase?.id ?? null;
    const objectName = [selectedCounterparty?.label, selectedCase?.title].filter(Boolean).join(' - ')
      || initialDefaults.objectName
      || '';
    onContinue({
      ...initialDefaults,
      isInternal: false,
      clientId,
      legalEntityId,
      clientCaseId: selectedCaseId,
      objectName,
      clientBillingClassification: classification,
      billingContractId: contract?.id ?? null,
      billingMode: contract?.billingMode ?? '',
    });
  };

  const contractMode = selectedContract?.billingMode;
  const fromCaseControl = mode === 'create' && autoLoadBilling && initialDefaults.type === 'control';
  const warningTitle = contractMode === 'Actual'
    ? 'Договор с оплатой по факту'
    : contractMode === 'Fixed'
      ? 'Договор с фиксированной оплатой'
      : fromCaseControl ? 'По делу нет договора' : 'По делу нет договора — задача платная';
  const warningText = contractMode === 'Actual'
    ? 'Клиент оплачивает фактически выполненные задачи. Клиентская задача получит яркую метку и будет ожидать включения в счёт.'
    : contractMode === 'Fixed'
      ? 'Работа выполняется в рамках фиксированной суммы. Внимание: следите за объёмом услуг по этому делу.'
      : 'Новая клиентская задача без договора учитывается как платная и попадёт в контроль выставления счёта. Если работа не должна оплачиваться клиентом, выберите внутреннюю задачу.';
  const isAutoLoadingBilling = visibleStep === 'binding' && autoLoadBilling && loading;
  const billingContextLabel = [selectedCounterparty?.label, selectedCase?.title].filter(Boolean).join(' · ')
    || initialDefaults.objectName
    || 'Клиентская задача';
  const billingNoticeTone = contractMode === 'Actual'
    ? 'danger'
    : contractMode === 'Fixed'
      ? 'special'
      : 'warning';

  return (
    <div className="pp-task-billing-overlay fixed inset-0 z-[2400] flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="task-create-wizard-title">
      <div data-testid="task-billing-create-wizard" className="pp-task-billing-wizard w-full max-w-2xl rounded-2xl border p-4 shadow-2xl sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="pp-task-billing-kicker text-xs font-bold uppercase tracking-[0.16em]">
              {isAutoLoadingBilling ? 'Проверка привязки' : `${mode === 'edit' ? 'Привязка задачи' : 'Новая задача'} · шаг ${visibleStep === 'binding' ? '1 из 2' : '2 из 2'}`}
            </div>
            <h2 id="task-create-wizard-title" className="pp-task-billing-heading mt-1 text-xl font-bold">
              {isAutoLoadingBilling
                ? 'Проверяем договор по делу'
                : visibleStep === 'binding'
                  ? 'Выберите клиента и дело'
                  : 'Определите учёт задачи'}
            </h2>
          </div>
          <button type="button" onClick={onCancel} className="pp-task-billing-quiet-action rounded-xl p-2" aria-label="Закрыть"><X className="h-5 w-5" /></button>
        </div>

        {visibleStep === 'binding' ? (
          isAutoLoadingBilling ? (
            <div role="status" className="pp-task-billing-loading mt-4 rounded-xl border px-4 py-4">
              <div className="flex items-center gap-3 text-sm font-semibold">
                <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                Клиент и дело уже выбраны. Загружаем договор и правила оплаты…
              </div>
              <div className="pp-task-billing-context mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
                <ClipboardList className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="break-words">{billingContextLabel}</span>
              </div>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
            <LookupSelect
              label="Клиент"
              value={counterparty}
              options={counterpartyOptions}
              onChange={(value) => {
                if (!canContinue || !wizardOwner.capture()) return;
                if (value !== counterparty) setClientCaseId('');
                setCounterparty(value);
                setError(null);
              }}
              onSearchPendingChange={setCounterpartySearchPending}
              placeholder="Выберите клиента или юридическое лицо"
              searchPlaceholder="Поиск по ФИО, названию, ИНН, телефону или email"
              helperText={canCompleteBinding && !clientCaseId && availableCases.length > 0
                ? 'Чтобы оставить только клиента, нажмите «Неоплачиваемая задача». Для платной задачи выберите дело.'
                : 'Начните вводить ФИО, название, ИНН, телефон или email.'}
              presentation="inline-search"
              required
            />
            {counterpartySearchPending ? <p role="status" className="text-xs text-slate-600">Выберите клиента из списка или нажмите Esc, чтобы оставить прежний выбор.</p> : null}
            <label className="block text-sm font-semibold text-slate-700">
              Дело
              <SystemSelect
                value={clientCaseId}
                onChange={(event) => { if (!canContinue || !canViewCases || casesLoading || casesError || !caseReadOwner.capture()) return; const value = event.target.value; if (value && !availableCases.some(item => String(item.id) === value)) return; setClientCaseId(value); setError(null); }}
                disabled={!canContinue || !canViewCases || !ownerId || casesLoading || Boolean(casesError)}
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-400 disabled:bg-slate-50"
                data-testid="task-billing-wizard-case"
              >
                <option value="">{casesLoading ? 'Загрузка дел…' : ownerId ? 'Только клиент, без дела' : 'Выберите дело'}</option>
                {clientCaseId && !availableCases.some(item => String(item.id) === clientCaseId) ? <option value={clientCaseId}>Выбранное дело</option> : null}
                {availableCases.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
              </SystemSelect>
            </label>
            {canContinue && canViewCases && casesError ? <div role="alert" className="text-sm text-rose-700">{extractDisplayErrorMessage(casesError, 'Не удалось загрузить дела.')} <button type="button" onClick={() => void refreshCases()} className="underline">Повторить загрузку дел мастера</button></div> : null}
            {canContinue && !canViewCases && ownerId ? <p role="status" className="text-sm text-slate-600">Нет доступа к списку дел.</p> : null}
            {!canContinue ? <div role="alert" className="text-sm text-rose-700">Недостаточно прав для продолжения.</div> : null}
            {!casesLoading && !casesError && canViewCases && ownerId && availableCases.length === 0 ? <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">У контрагента нет активных дел. Платную задачу можно создать после добавления дела, а неоплачиваемую — прямо сейчас с привязкой к контрагенту.</div> : null}
            {error ? <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</div> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                disabled={!canContinue}
                onClick={() => { if (!canContinue || !wizardOwner.capture()) return; onContinue({
                  ...initialDefaults,
                  isInternal: true,
                  clientId: null,
                  legalEntityId: null,
                  clientCaseId: null,
                  objectName: 'Внутренняя задача',
                  clientBillingClassification: 'internal',
                  billingContractId: null,
                  billingMode: '',
                }); }}
                className="rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                {mode === 'edit' ? 'Оставить задачу внутренней без клиента' : 'Создать общую внутреннюю задачу без клиента'}
              </button>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={onCancel} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Отмена</button>
                {(!checkContract || !selectedCase) && <button
                  type="button"
                  onClick={() => complete('internal')}
                  disabled={!canCompleteBinding || loading}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
                >
                  <ShieldAlert className="h-4 w-4" /> Неоплачиваемая задача
                </button>}
                <button type="button" onClick={() => void loadBilling()} disabled={loading || !canReadBilling} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Проверить договор
                </button>
              </div>
            </div>
            </div>
          )
        ) : (
          <div className="mt-4">
            <div data-testid="task-billing-context" className="pp-task-billing-context mb-3 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold">
              <ClipboardList className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="break-words">{billingContextLabel}</span>
            </div>
            {billingContext && billingContext.contracts.length > 1 ? (
              <label className="mb-3 block text-sm font-semibold text-slate-700">
                Договор
                <SystemSelect value={selectedContractId} onChange={(event) => { if (captureBilling() && billingContext?.contracts.some(item => String(item.id) === event.target.value)) setSelectedContractId(event.target.value); }} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm">
                  {mode === 'create' && <option value="" disabled>Выберите договор</option>}
                  {billingContext.contracts.map((contract) => <option key={contract.id} value={contract.id}>№{contract.number} · {contract.billingMode === 'Actual' ? 'по факту' : 'фиксированная сумма'}</option>)}
                </SystemSelect>
              </label>
            ) : null}
            {needsContractChoice ? <p role="status">Укажите, по какому договору выполняется работа.</p> : (
            <div data-testid="task-billing-notice" className={`pp-task-billing-notice pp-task-billing-notice-${billingNoticeTone} rounded-xl border p-4`}>
              <div className="font-bold">{warningTitle}</div>
              {selectedContract ? <div className="mt-1 text-sm font-semibold">Договор №{selectedContract.number}{selectedContract.title ? ` · ${selectedContract.title}` : ''}</div> : null}
              {fromCaseControl && !requireContract ? <p className="mt-2 text-sm leading-6">
                Для проверки движения по делу выберите «Внутренняя задача». Клиент и дело сохранятся, задача не попадёт в список для выставления счёта.
              </p> : null}
              {contractMode || !fromCaseControl ? <p className="mt-2 text-sm leading-6">{warningText}</p> : null}
            </div>
            )}
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {!needsContractChoice && <button type="button" onClick={() => complete('billable')} disabled={!canCompleteBinding || !canReadBilling} className={`pp-task-billing-choice pp-task-billing-choice-${billingNoticeTone} min-h-32 rounded-2xl border-2 p-4 text-left transition`}>
                <WalletCards className="h-7 w-7" />
                <span className="mt-3 block text-base font-bold">{contractMode === 'Fixed' ? 'Клиентская задача' : contractMode === 'Actual' ? 'Платная задача' : 'Платная задача без договора'}</span>
                <span className="mt-1 block text-sm">{contractMode === 'Fixed' ? 'Учесть объём в рамках фиксированного договора' : 'Добавить в контроль будущего счёта'}</span>
              </button>}
              {!requireContract && <button type="button" onClick={() => complete('internal')} disabled={!canCompleteBinding} className="pp-task-billing-choice pp-task-billing-choice-neutral min-h-32 rounded-2xl border-2 p-4 text-left transition">
                <ShieldAlert className="h-7 w-7" />
                <span className="mt-3 block text-base font-bold">Внутренняя задача</span>
                <span className="mt-1 block text-sm">Не учитывать в системе оплаты с клиентом</span>
              </button>}
            </div>
            <button type="button" onClick={() => setStep('binding')} className="pp-task-billing-quiet-action mt-3 inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-semibold"><ArrowLeft className="h-4 w-4" /> Назад</button>
          </div>
        )}
      </div>
    </div>
  );
}

type TaskModalProps = {
  presentation?: 'modal' | 'page';
  openChatInitially?: boolean;
  initialChatMessageId?: number;
  chrome?: TaskCardChrome;
  calendarView?: boolean;
  calendarConflictPolicy: TaskCalendarConflictPolicy;
  externalUploadStatusRevision?: number;
  state: ModalState;
  assignees: TaskJournalAssignee[];
  assigneesAllowed: boolean;
  assigneesLoading: boolean;
  assigneesError: string | null;
  onRetryAssignees: () => Promise<void>;
  captureAssignees: DocumentReadOwner['capture'];
  caseReferenceScope: string;
  wizardReferenceScope: string;
  clients: Client[];
  legalEntities: LegalEntitySummary[];
  counterpartyOptions: LookupSelectOption[];
  canViewCases: boolean;
  currentUserId: number | null;
  currentUserName: string;
  userTimeZoneId: string;
  isAdminUser: boolean;
  taskSettings: TaskJournalSettingsDto;
  notificationDefaults: TaskNotificationDefaults;
  canSwitchToEdit: boolean;
  canCompleteTask: boolean;
  canDeleteTask: boolean;
  canDuplicateTask: boolean;
  canSendFilesToYandexDisk: boolean;
  onClose: () => void;
  onEnableEdit: () => void;
  onSave: (form: TaskForm, taskId?: number, creationMaterials?: TaskCreationMaterials, original?: TaskJournalItem) => Promise<boolean | null>;
  onTaskUpdated: (task: TaskJournalItem, recoveredApproval?: boolean) => void | Promise<void>;
  onOpenClient?: (clientId: number, caseId?: number | null) => void | Promise<void>;
  onOpenCase?: (caseId: number, clientId?: number | null) => void | Promise<void>;
  onOpenLegalEntity?: (legalEntityId: number) => void | Promise<void>;
  onResultSave: (task: TaskJournalItem, status: TaskJournalStatus, result: string) => Promise<boolean>;
  onCompleteWithoutApproval: (task: TaskJournalItem, reason: string, result: string) => Promise<void>;
  onApprovalDecision: (
    task: TaskJournalItem,
    decision: 'approved' | 'revisionRequested',
    resolution?: string,
    participantId?: number,
    finalAction?: TaskApprovalFinalAction,
    revisionDueAt?: string | null,
  ) => Promise<ApprovalDecisionOutcome>;
  onReviewDeadlineChange: (task: TaskJournalItem, request: TaskJournalDeadlineChangeRequest) => void;
  onDeadlineRequestsLoaded?: (id: number, items: TaskJournalDeadlineChangeRequest[]) => void;
  onReviewApproval: (task: TaskJournalItem, participant: TaskJournalParticipant) => void;
  onDelete: (task: TaskJournalItem) => boolean | Promise<boolean>;
  onDuplicate: (task: TaskJournalItem) => boolean | Promise<boolean>;
};

function TaskCardSettingsGate({ presentation, failed, onRetry, onClose }: {
  presentation: 'page' | 'modal';
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const isModal = presentation === 'modal';
  const handleKeyDown = useModalFocusTrap(dialogRef, isModal, onClose, closeButtonRef);
  const content = (
    <div ref={dialogRef} data-testid="task-card-settings-gate" tabIndex={-1}
      role={isModal ? 'dialog' : undefined} aria-modal={isModal || undefined}
      aria-label={isModal ? 'Открытие карточки задачи' : undefined}
      onKeyDown={isModal ? handleKeyDown : undefined}
      className="mx-auto w-full max-w-md rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-center gap-2">
        {failed ? <ShieldAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />
          : <Loader2 className="h-4 w-4 animate-spin text-slate-500" aria-hidden="true" />}
        <p role={failed ? 'alert' : 'status'} className="text-sm text-slate-700">
          {failed ? 'Не удалось загрузить настройки карточки задачи.' : 'Загружаем настройки карточки задачи...'}
        </p>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        {failed ? <button type="button" onClick={() => { closeButtonRef.current?.focus(); onRetry(); }}
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm text-white">Повторить загрузку</button> : null}
        <button ref={closeButtonRef} type="button" onClick={onClose}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700">
          {isModal ? 'Закрыть' : 'К журналу'}
        </button>
      </div>
    </div>
  );
  return isModal ? (
    <div className="fixed inset-0 z-[2400] flex items-center justify-center bg-slate-950/45 p-3">{content}</div>
  ) : content;
}

function ModernTaskModal(props: TaskModalProps) {
  return <TaskModal {...props} chrome="modern" />;
}

type TaskHistoryRow = TaskJournalComment & { confirmedAtRevision?: number };

// GetComments returns the newest 200 rows, including system events. A POST
// receipt and a parallel GET may refer to the same row.
function mergeTaskHistory(confirmed: TaskHistoryRow[], snapshot: TaskHistoryRow[]) {
  if (!confirmed.length) return snapshot;
  const ids = new Set(confirmed.map(item => item.id));
  return [...confirmed, ...snapshot.filter(item => !ids.has(item.id))]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id)
    .slice(0, 200);
}

function useTaskCardComments(context: string) {
  const { capture, scope, begin, busy } = useDocumentDeliveryOwner(context);
  const revision = useRef(0);
  const [history, setHistory] = useState({ scope, read: 0, rows: [] as TaskHistoryRow[] });
  const startHistoryRead = useCallback(() => {
    const owner = capture();
    const read = ++revision.current;
    return (items: TaskJournalComment[]) => {
      if (!owner?.isCurrent()) return;
      setHistory(previous => {
        if (previous.scope === scope && previous.read > read) return previous;
        // Retain only rows confirmed after this read began. The next fresh
        // snapshot replaces them normally, including changes on the server.
        const confirmed = previous.scope === scope
          ? previous.rows.filter(item => (item.confirmedAtRevision ?? 0) > read) : [];
        return { scope, read, rows: mergeTaskHistory(confirmed, items) };
      });
    };
  }, [capture, scope]);
  const confirmComment = (item: TaskJournalComment) => {
    if (!capture()) return;
    const confirmed = { ...item, confirmedAtRevision: ++revision.current };
    setHistory(previous => previous.scope === scope
      ? { ...previous, rows: mergeTaskHistory([confirmed], previous.rows) }
      : { scope, read: 0, rows: [confirmed] });
  };
  return { comments: history.scope === scope ? history.rows : [], startHistoryRead, confirmComment,
    beginComment: begin, commentSaving: busy, captureCommentOwner: capture };
}

function useTaskDeadlineRequests(taskId: number | null, context: string,
  onLoaded?: (id: number, items: TaskJournalDeadlineChangeRequest[]) => void) {
  const notify = useRef(onLoaded);
  useLayoutEffect(() => { notify.current = onLoaded; }, [onLoaded]);
  const { capture, scope } = useDocumentDeliveryOwner(JSON.stringify([taskId, context]));
  const revision = useRef(0);
  const [list, setList] = useState<{
    scope: string;
    rows: TaskJournalDeadlineChangeRequest[];
    loading: boolean;
    error: string | null;
    receipt: number | null;
  }>({ scope, rows: [], loading: false, error: null, receipt: null });

  const load = useCallback(async (receipt: number | null = null) => {
    const owner = capture();
    if (!taskId || !owner) return;
    const read = ++revision.current;
    const isCurrent = () => read === revision.current && owner.isCurrent();
    setList(previous => ({
      scope, rows: previous.scope === scope ? previous.rows : [], loading: true, error: null, receipt,
    }));
    try {
      const rows = await apiService.getTaskJournalDeadlineChangeRequests(taskId);
      if (!isCurrent()) return;
      notify.current?.(taskId, rows);
      // POST returns the system comment. Only the list supplies the request ID and reviewer.
      const missing = receipt !== null && !rows.some(row =>
        row.taskJournalItemId === taskId && row.createdCommentId === receipt);
      setList({
        scope, rows, loading: false, receipt: missing ? receipt : null,
        error: missing ? 'Отправленный запрос ещё не появился в списке.' : null,
      });
    } catch (error) {
      if (!isCurrent()) return;
      const message = extractDisplayErrorMessage(error, 'Не удалось загрузить запросы переноса срока.');
      setList(previous => ({ ...previous, loading: false, error: message }));
    }
  }, [capture, scope, taskId]);

  useEffect(() => { void load(); }, [load]);
  const current = list.scope === scope ? list : null;
  const receipt = current?.receipt;
  useEffect(() => {
    if (!taskId) return;
    let timer: number | undefined;
    const refresh = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.settingsChanged !== true) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void load(receipt); }, REALTIME_TASK_REFRESH_DEBOUNCE_MS);
    };
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, refresh);
    return () => {
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, refresh);
      window.clearTimeout(timer);
    };
  }, [taskId, load, receipt]);
  return {
    rows: current?.rows ?? [],
    loading: current?.loading ?? false,
    error: current?.error,
    awaitingConfirmation: current?.receipt != null,
    confirm: (comment: TaskJournalComment) => load(comment.id),
    replace: (item: TaskJournalDeadlineChangeRequest) => setList(previous =>
      previous.scope !== scope ? previous : { ...previous, rows: previous.rows.map(row => row.id === item.id ? item : row) }),
    retry: () => void load(current?.receipt),
  };
}

function TaskModal({
  presentation = 'modal',
  openChatInitially = false,
  initialChatMessageId,
  chrome = 'legacy',
  calendarView = false,
  calendarConflictPolicy,
  externalUploadStatusRevision = 0,
  state,
  assignees,
  assigneesAllowed,
  assigneesLoading,
  assigneesError,
  onRetryAssignees,
  captureAssignees,
  caseReferenceScope,
  wizardReferenceScope,
  clients,
  legalEntities,
  counterpartyOptions,
  canViewCases,
  currentUserId,
  currentUserName,
  userTimeZoneId,
  isAdminUser,
  taskSettings,
  notificationDefaults,
  canSwitchToEdit,
  canCompleteTask,
  canDeleteTask,
  canDuplicateTask,
  canSendFilesToYandexDisk,
  onClose,
  onEnableEdit,
  onSave,
  onTaskUpdated,
  onOpenClient,
  onOpenCase,
  onOpenLegalEntity,
  onResultSave,
  onCompleteWithoutApproval,
  onApprovalDecision,
  onDeadlineRequestsLoaded,
  onReviewDeadlineChange,
  onReviewApproval,
  onDelete,
  onDuplicate,
}: TaskModalProps) {
  const toast = useToast();
  const { confirm } = useDialog();
  const isPage = presentation === 'page';
  const isModernChrome = chrome === 'modern';
  const taskId = state?.task?.id ?? null;
  // A billing refresh may advance task.updatedAt without replacing the result displayed in this editor.
  const [shownApprovalTask] = useState(() => state?.approvalSource ?? state?.task);
  const [originalScheduleTask] = useState(() => state?.task);
  const [approvalConflict, setApprovalConflict] = useState(false);
  const lastViewedAssignment = useRef<string | null>(null);
  useEffect(() => {
    const assignment = taskId && currentUserId ? `${currentUserId}:${taskId}` : null;
    if (!taskId || !assignment || lastViewedAssignment.current === assignment) {
      if (!assignment) lastViewedAssignment.current = null;
      return;
    }
    lastViewedAssignment.current = assignment;
    const markViewed = async () => {
      try {
        const result = await apiService.markTaskAssignmentRead(taskId);
        if (result.updatedCount > 0) {
          emitUserNotificationsChanged({ source: 'inbox', reason: 'task-assignment-viewed', taskJournalItemId: taskId });
        }
      } catch {
        // Optional read acknowledgement should never interfere with opening the task.
      }
    };
    void markViewed();
  }, [currentUserId, taskId]);
  const requireCompletionResult = taskSettings.requireCompletionResult !== false;
  const titleInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [form, setForm] = useState<TaskForm>(() => {
    if (state?.task) {
      const rest = {
        isInternal: state.task.isInternal ?? (!state.task.clientId && !state.task.legalEntityId),
        clientId: state.task.clientId ?? null,
        legalEntityId: state.task.legalEntityId ?? null,
        clientCaseId: state.task.clientCaseId ?? null,
        objectName: state.task.objectName,
        title: state.task.title,
        description: state.task.description,
        assigneeUserId: state.task.assigneeUserId,
        assigneeName: state.task.assigneeName,
        authorUserId: state.task.authorUserId ?? null,
        dueAt: state.task.dueAt,
        approvalDueAt: state.task.approvalDueAt ?? null,
        contractorPaymentEnabled: Boolean(state.task.contractorPaymentEnabled),
        contractorPaymentAmount: state.task.contractorPaymentAmount ?? null,
        contractorPaymentDueDate: state.task.contractorPaymentDueDate ?? null,
        contractorPaymentOnResult: Boolean(state.task.contractorPaymentOnResult),
        contractorPaymentResultDelayDays: state.task.contractorPaymentResultDelayDays ?? null,
        contractorPaymentId: state.task.contractorPaymentId ?? null,
        contractorPaymentStatus: state.task.contractorPaymentStatus ?? null,
        type: state.task.type,
        priority: state.task.priority,
        status: state.task.status,
        isUnderControl: Boolean(state.task.isUnderControl),
        result: state.task.result,
        plannedDurationMinutes: storedTaskDuration(state.task.plannedDurationMinutes),
        reminders: state.task.reminders,
        channels: state.task.channels,
        tags: state.task.tags,
        recurrenceEnabled: Boolean(state.task.recurrenceEnabled),
        recurrenceFrequency: state.task.recurrenceFrequency ?? 'monthly',
        recurrenceInterval: state.task.recurrenceInterval ?? 1,
        recurrenceDayOfWeek: state.task.recurrenceDayOfWeek ?? null,
        recurrenceDayOfMonth: state.task.recurrenceDayOfMonth ?? null,
        recurrenceMonth: state.task.recurrenceMonth ?? null,
        recurrenceTimeMinutes: state.task.recurrenceTimeMinutes ?? null,
        recurrenceSkipWeekends: Boolean(state.task.recurrenceSkipWeekends),
        recurrenceTimeZoneId: state.task.recurrenceTimeZoneId ?? activeTaskJournalTimeZoneId,
        participants: state.task.participants ?? [],
      };
      return {
        ...rest,
        dueAt: toLocalInputValue(rest.dueAt),
        ...originalSchedule(state.task),
        approvalDueAt: rest.approvalDueAt ? toLocalInputValue(rest.approvalDueAt) : null,
        contractorPaymentDueDate: rest.contractorPaymentDueDate ? rest.contractorPaymentDueDate.split('T')[0] : null,
      };
    }
    const next = emptyForm(currentUserName, currentUserId, notificationDefaults);
    const protectedFields: TaskTemplateField[] = state?.dueAt ? ['dueAt'] : [];
    const withDefaults = applyTaskTemplateDefaults(next, state?.defaults, {
      protectedFields,
      replaceFields: [
        'isInternal',
        'clientId',
        'legalEntityId',
        'clientCaseId',
        'clientBillingClassification',
        'billingContractId',
        'billingMode',
        'objectName',
        'assigneeUserId',
        'assigneeName',
        'type',
        'priority',
        'status',
        'dueAt',
        'approvalDueAt',
        'plannedDurationMinutes',
        'isUnderControl',
      ],
    });
    return {
      ...withDefaults,
      dueAt: state?.dueAt
        ? toLocalInputValue(state.dueAt)
        : state?.defaults?.dueAt
          ? toLocalInputValue(withDefaults.dueAt)
          : withDefaults.dueAt,
      approvalDueAt: withDefaults.approvalDueAt && state?.defaults?.approvalDueAt
        ? toLocalInputValue(withDefaults.approvalDueAt)
        : withDefaults.approvalDueAt,
      contractorPaymentDueDate: withDefaults.contractorPaymentDueDate && state?.defaults?.contractorPaymentDueDate
        ? withDefaults.contractorPaymentDueDate.split('T')[0]
        : withDefaults.contractorPaymentDueDate,
    };
  });
  const [resultError, setResultError] = useState<string | null>(null);
  const [billingWizardForm, setBillingWizardForm] = useState<TaskForm | null>(null);
  const [billingEditOpen, setBillingEditOpen] = useState(false);
  const [approvalResultPrompt, setApprovalResultPrompt] = useState<{ form: TaskForm; taskId?: number; withoutApproval?: boolean } | null>(null);
  const [approvalResultPromptResult, setApprovalResultPromptResult] = useState('');
  const [approvalResultPromptError, setApprovalResultPromptError] = useState<string | null>(null);
  const [approvalResultPromptSaving, setApprovalResultPromptSaving] = useState(false);
  const [tagText, setTagText] = useState(() => form.tags.join(', '));
  const canPostComment = Boolean(taskId && canPostTaskCommentForCurrentUser(state?.task, currentUserId, canSwitchToEdit));
  const { comments, startHistoryRead, confirmComment, beginComment, commentSaving, captureCommentOwner } = useTaskCardComments(
    JSON.stringify([wizardReferenceScope, currentUserId, taskId, canPostComment]),
  );
  const calendarCommentHelpId = useId();
  const calendarComments = useTaskCalendarComments({
    taskId, currentUserId, formatDateTime, onRevoked: confirmComment,
    context: JSON.stringify([wizardReferenceScope, state?.task?.updatedAt, canPostComment, chrome]),
  });
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentDraft, setCommentDraft] = useState<TaskCommentDraft>(() => {
    const failed = state?.failedComment;
    return canPostComment && failed && failed.userId === currentUserId && failed.taskId === taskId
      ? failed.draft : { text: '', external: false };
  });
  const { text: commentText, external: commentExternalCalendarVisible } = commentDraft;
  // Any edit starts a new attempt, even if the user then restores the original value.
  const setCommentText = (text: string) => setCommentDraft(previous => ({ text, external: previous.external }));
  const setCommentExternalCalendarVisible = (external: boolean) => setCommentDraft(previous => ({ text: previous.text, external }));
  const [executorWorkflowGuideOpen, setExecutorWorkflowGuideOpen] = useState(true);
  const commentInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [taskSaving, setTaskSaving] = useState(false);
  const firstCommentLocked = !taskId && (taskSaving || approvalResultPromptSaving);
  const taskSavingRef = useRef(false);
  const deadlineList = useTaskDeadlineRequests(taskId, JSON.stringify([wizardReferenceScope, currentUserId]), onDeadlineRequestsLoaded);
  const { rows: deadlineChangeRequests, loading: deadlineChangeRequestsLoading } = deadlineList;
  const [changeComment, setChangeComment] = useState('');
  const [deadlineRequestDueAt, setDeadlineRequestDueAt] = useState('');
  const [deadlineRequestDialogScope, setDeadlineRequestDialogScope] = useState<string | null>(null);
  const [deadlineRequestReasonDraft, setDeadlineRequestReasonDraft] = useState('');
  const [deadlineRequestReasonError, setDeadlineRequestReasonError] = useState<string | null>(null);
  const [files, setFiles] = useState<TaskJournalFile[]>([]);
  const [filesReload, setFilesReload] = useState(0);
  const fileListAuthority = useRef({ taskId, currentUserId, revision: 0 });
  if (fileListAuthority.current.taskId !== taskId || fileListAuthority.current.currentUserId !== currentUserId) {
    fileListAuthority.current = { taskId, currentUserId, revision: 0 };
  }
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [uploadingDocumentKey, setUploadingDocumentKey] = useState<string | null>(null);
  const [uploadStatusRevision, setUploadStatusRevision] = useState(0);
  const [sendingYandexFileId, setSendingYandexFileId] = useState<number | null>(null);
  const [activeDetailsTab, setActiveDetailsTab] = useState<'comments' | 'chat' | 'files' | 'timer' | 'activity'>(openChatInitially ? 'chat' : 'comments');
  const [legacyChatOpen, setLegacyChatOpen] = useState(openChatInitially);
  const initialChatPanel = useRef<HTMLDivElement>(null);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const [cardLayoutMode, setCardLayoutMode] = useState<TaskCardLayoutMode>(() => readTaskCardLayoutMode(currentUserId));
  const [quickPanel, setQuickPanel] = useState<'assignee' | 'observer' | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [recurrencePanelOpen, setRecurrencePanelOpen] = useState(false);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const reminderPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!remindersOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !reminderPanelRef.current?.contains(event.target)) setRemindersOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [remindersOpen]);
  const [approvalChoice, setApprovalChoice] = useState<{
    task: TaskJournalItem;
    participantId?: number;
    resolution?: string;
  } | null>(null);
  const [revisionReview, setRevisionReview] = useState<{
    task: TaskJournalItem;
    participantId?: number;
    approverName: string;
  } | null>(null);
  const [revisionReviewText, setRevisionReviewText] = useState('');
  const [revisionReviewDueAt, setRevisionReviewDueAt] = useState('');
  const [revisionReviewError, setRevisionReviewError] = useState<string | null>(null);
  const [revisionReviewSaving, setRevisionReviewSaving] = useState(false);
  const selectCardLayoutMode = (mode: TaskCardLayoutMode) => {
    setCardLayoutMode(mode);
    writeTaskCardLayoutMode(currentUserId, mode);
    setActionMenuOpen(false);
  };
  const selectedClient = useMemo(
    () => clients.find((client) => client.id === form.clientId) ?? null,
    [clients, form.clientId],
  );
  const selectedLegalEntity = useMemo(
    () => legalEntities.find((entity) => entity.id === form.legalEntityId) ?? null,
    [legalEntities, form.legalEntityId],
  );
  const selectedOwnerName = selectedClient?.name || getLegalEntityDisplayName(selectedLegalEntity);
  const selectedAssignee = useMemo(
    () => assignees.find((assignee) => assignee.id === form.assigneeUserId) ?? null,
    [assignees, form.assigneeUserId],
  );
  const canUseContractorPayment = Boolean(selectedAssignee?.isExternalContractor);
  const approverParticipants = useMemo(
    () => (form.participants ?? []).filter((participant) => participant.role === 'approver'),
    [form.participants],
  );
  const orderedApproverParticipants = useMemo(
    () => approverParticipants.slice().sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
    [approverParticipants],
  );
  const currentApprovalParticipant = useMemo(
    () => shownApprovalTask && isTaskAwaitingApproval(shownApprovalTask) ? getCurrentPendingApprover(shownApprovalTask) : null,
    [shownApprovalTask],
  );
  const isCurrentApprovalFinal = useMemo(
    () => Boolean(shownApprovalTask && currentApprovalParticipant
      && getTaskParticipants(shownApprovalTask, 'approver').every((participant) =>
        participant === currentApprovalParticipant || participant.approvalStatus === 'approved')),
    [currentApprovalParticipant, shownApprovalTask],
  );
  const isImplicitPrimaryAssigneeParticipant = useCallback((participant: TaskJournalParticipant) => {
    if (participant.role !== 'assignee') return false;
    if (form.assigneeUserId) {
      return participant.userId === form.assigneeUserId;
    }

    const primaryName = form.assigneeName.trim().toLowerCase();
    return Boolean(primaryName) && getParticipantDisplayName(participant).trim().toLowerCase() === primaryName;
  }, [form.assigneeName, form.assigneeUserId]);
  const additionalParticipantsCount = useMemo(
    () => (form.participants ?? []).filter((participant) => participant.role !== 'assignee').length,
    [form.participants],
  );
  const fileGroups = useMemo(() => {
    const grouped = new Map<string, TaskJournalFile[]>();
    files.forEach((file) => {
      const current = grouped.get(file.documentKey) ?? [];
      current.push(file);
      grouped.set(file.documentKey, current);
    });

    return Array.from(grouped.entries())
      .map(([documentKeyValue, items]) => {
        const versions = items
          .slice()
          .sort((a, b) => b.version - a.version || new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
        return {
          documentKey: documentKeyValue,
          latest: versions[0],
          versions,
        };
      })
      .sort((a, b) => new Date(b.latest.uploadedAt).getTime() - new Date(a.latest.uploadedAt).getTime());
  }, [files]);
  const userComments = useMemo(
    () => comments.filter((comment) => comment.kind !== 'system'),
    [comments],
  );
  const activityComments = useMemo(
    () => comments.filter((comment) => comment.kind === 'system'),
    [comments],
  );

  useEffect(() => {
    setActiveDetailsTab(openChatInitially ? 'chat' : 'comments');
    setLegacyChatOpen(openChatInitially);
    setExecutorWorkflowGuideOpen(true);
    if (taskId && openChatInitially) initialChatPanel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [openChatInitially, taskId]);
  const caseReadOwner = useDocumentDeliveryOwner(JSON.stringify([caseReferenceScope, currentUserId, taskId,
    form.isInternal, form.clientId, form.legalEntityId, canViewCases]));
  const { cases: clientCases, loading: casesLoading, error: casesError, refresh: refreshCases } = useClientCases(form.clientId ?? undefined, {
    enabled: canViewCases && !form.isInternal && Boolean(form.clientId || form.legalEntityId),
    legalEntityId: form.legalEntityId ?? undefined,
  }, caseReadOwner);
  const selectableClientCases = useMemo(
    () => clientCases.filter((clientCase) => !isClosedClientCase(clientCase) || clientCase.id === form.clientCaseId),
    [clientCases, form.clientCaseId],
  );
  const isReadOnly = state?.mode === 'view' || Boolean(taskId && !canSwitchToEdit);
  const requestCardCancellationReason = useTaskCancellationPrompt(JSON.stringify([
    currentUserId, taskId, state?.mode, state?.task?.status, canSwitchToEdit,
  ]));
  const confirmTaskCancellation = (title: string) =>
    requestCardCancellationReason(`Задача «${title}» останется в журнале. Причина сохранится в истории задачи.`);
  const isLockedViewWithEditAccess = Boolean(isReadOnly && canSwitchToEdit);
  const isPersistedDeadlineExecutor = Boolean(state?.task && currentUserId && isTaskExecutorForUser(state.task, currentUserId));
  const deadlineBlockedFor = (draft: TaskForm) => Boolean(state?.task && currentUserId && isDirectDeadlineMoveBlocked(
    state.task, currentUserId, isAdminUser, taskSettings, draft.authorUserId,
    draft.assigneeUserId === currentUserId || draft.participants?.some((participant) =>
      participant.role === 'assignee' && participant.userId === currentUserId) === true,
    draft.status,
  ));
  const directDeadlineBlocked = deadlineBlockedFor(form);
  const baselineDueAt = state?.task ? toLocalInputValue(state.task.dueAt) : '';
  const hasBlockedDraftDeadline = (draft: TaskForm) =>
    !isReadOnly && draft.dueAt !== baselineDueAt && deadlineBlockedFor(draft);
  const deadlineResetMessage = 'Срок больше нельзя изменить напрямую. Верните исходный срок, чтобы сохранить остальные правки.';
  const otherAuthorDeadline = Boolean(state?.task && isAdminUser && isPersistedDeadlineExecutor
    && state.task.authorUserId && state.task.authorUserId > 0 && currentUserId !== state.task.authorUserId
    && executorDeadlineRestricted(taskSettings) && taskSettings.canDirectlyMoveOtherAuthorDeadline);
  const deadlineTaskIsActive = Boolean(state?.task && isTaskJournalActive(state.task.status)
    && (!otherAuthorDeadline || isTaskJournalActive(form.status)));
  const blocksClosingWithMovedDeadline = (next: TaskForm) => {
    if (hasBlockedDraftDeadline(next) && (!otherAuthorDeadline || isTaskJournalActive(next.status))) {
      toast.error(deadlineResetMessage, 'Журнал задач');
      return true;
    }
    if (!otherAuthorDeadline || isTaskJournalActive(next.status) || !state?.task
      || (next.dueAt === toLocalInputValue(state.task.dueAt)
        && editorDuration(next.plannedDurationMinutes, state.task) === storedTaskDuration(state.task.plannedDurationMinutes))) return false;
    toast.error('Сначала сохраните новый срок активной задачи, затем измените статус.', 'Журнал задач');
    return true;
  };
  const canRequestDeadlineChange = Boolean(deadlineTaskIsActive && state?.task
    && !deadlineList.awaitingConfirmation
    && !deadlineList.error
    && !deadlineChangeRequests.some((request) => request.status === 'pending')
    && isPersistedDeadlineExecutor && taskSettings.allowExecutorDeadlineChangeRequests
    && (executorDeadlineRestricted(taskSettings) || (isReadOnly && state.task.authorUserId !== currentUserId)));
  const deadlineRequestOwner = useDocumentDeliveryOwner(JSON.stringify([
    wizardReferenceScope, currentUserId, taskId, state?.task?.status, state?.task?.dueAt, isAdminUser, canSwitchToEdit, canRequestDeadlineChange,
  ]));
  const deadlineRequestSaving = deadlineRequestOwner.busy;
  useEffect(() => setDeadlineRequestDialogScope(null), [deadlineRequestOwner.scope]);
  const deadlineRestrictionHint = hasBlockedDraftDeadline(form) ? (
    <div role="alert" className="mt-1 text-xs text-amber-800">
      {deadlineResetMessage}{' '}
      <button type="button" className="font-semibold underline" onClick={() => update('dueAt', baselineDueAt)}>
        Вернуть исходный срок
      </button>
    </div>
  ) : otherAuthorDeadline && !deadlineTaskIsActive ? (
    <p className="mt-1 text-xs text-slate-600">Срок можно изменить только у активной задачи, отдельно от её завершения или отмены.</p>
  ) : directDeadlineBlocked && deadlineTaskIsActive ? (
    <p className="mt-1 text-xs text-slate-600">
      {taskSettings.allowExecutorDeadlineChangeRequests
        ? 'Исполнитель меняет срок через запрос переноса.'
        : 'Прямой перенос исполнителем запрещён. Запросы переноса отключены в настройках.'}
    </p>
  ) : null;
  const canPrepareCreationMaterials = Boolean(!taskId && !isReadOnly);
  const hasPendingApprover = approverParticipants.some(
    (participant) => participant.approvalStatus !== 'approved',
  );
  const draftExecutorIds = [form.assigneeUserId, ...(form.participants ?? [])
    .filter((participant) => participant.role === 'assignee').map((participant) => participant.userId)];
  const draftRequiresApproval = requiresTaskCompletionApproval(state?.task, taskSettings, currentUserId)
    || (taskSettings.completionApprovalMode === 'selected' && draftExecutorIds.some((userId) => userId != null
      && (taskSettings.completionApprovalRequiredUserIds?.includes(userId)
        || (userId === currentUserId && taskSettings.completionApprovalRequiredForCurrentUser))));
  const requiresCompletionApproval = draftRequiresApproval && state?.task?.status !== 'done' && state?.task?.status !== 'approved';
  const canSubmitForApproval = Boolean(state?.task && canSubmitResultForReview(state.task, currentUserId, requiresCompletionApproval));
  const shouldSubmitForApproval = hasPendingApprover || requiresCompletionApproval
    || (!canCompleteTask && canSubmitForApproval);
  const canUseWorkflowAction = Boolean(
    taskId
      && state?.task
      && (canCompleteTask || canSubmitForApproval),
  );
  const isAwaitingApproval = Boolean(state?.task && isTaskAwaitingApproval(state.task));
  const previewTask = state?.task && isTaskJournalActive(state.task.status)
    && (isAwaitingApproval || ((canUseWorkflowAction || !isReadOnly) && requiresCompletionApproval))
    ? state.task : null;
  const participantsChanged = Boolean(!isAwaitingApproval && previewTask && completionParticipantsChanged(previewTask, form));
  const cardPreview = useCompletionPreview(previewTask, currentUserId, taskSettings, participantsChanged);
  const submissionPreview = isAwaitingApproval ? null : cardPreview;
  const activeRoute = isAwaitingApproval && cardPreview?.state === 'active' ? cardPreview.route : null;
  const routeBlocked = Boolean(activeRoute?.message);
  const canUseException = Boolean(isAdminUser && state?.task && mayCompleteWithoutApproval(state.task, currentUserId, taskSettings, cardPreview));
  const canUploadFiles = Boolean(canPrepareCreationMaterials || (taskId && canPostComment));
  const canDeleteFiles = Boolean(taskId && !isReadOnly);
  const isCreationBillingBindingLocked = !taskId
    && (form.clientBillingClassification === 'billable' || form.clientBillingClassification === 'internal');
  const selectedTaskAuthor = assignees.find((assignee) => assignee.id === form.authorUserId);
  const taskAuthorLabel = selectedTaskAuthor?.name
    || (state?.task ? getTaskAuthorName(state.task) : currentUserName)
    || 'Текущий пользователь';

  const returnedForReview = Boolean(state?.task && isReturnedForResultReview(state.task));
  const canEditCompletedResult = form.status === 'done' && (!isReadOnly || canSwitchToEdit);
  const canDraftReturnedResult = Boolean(returnedForReview && canUseWorkflowAction && state?.task && form.status === state.task.status
    && currentUserId && isTaskExecutorForUser(state.task, currentUserId));
  const canEditResult = canEditCompletedResult || canDraftReturnedResult;
  const update = <K extends keyof TaskForm>(key: K, value: TaskForm[K]) => {
    if (key === 'result' ? !canEditResult : isReadOnly) return;
    if (key === 'result' && resultError) {
      setResultError(null);
    }
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const selectedCounterpartyValue = form.isInternal
    ? ''
    : form.clientId
    ? `client:${form.clientId}`
    : form.legalEntityId
      ? `legal:${form.legalEntityId}`
      : '';

  const handleInternalChange = (checked: boolean) => {
    if (isReadOnly) return;
    setForm((prev) => ({
      ...prev,
      isInternal: checked,
      clientId: checked ? null : prev.clientId,
      legalEntityId: checked ? null : prev.legalEntityId,
      clientCaseId: checked ? null : prev.clientCaseId,
      objectName: checked ? INTERNAL_TASK_OBJECT_NAME : '',
    }));
  };

  const handleCounterpartyChange = (value: string) => {
    if (isReadOnly || form.isInternal) return;
    const [kind, rawId] = value.split(':');
    const id = Number(rawId) || null;
    if (kind === 'legal' && id) {
      const entity = legalEntities.find((item) => item.id === id);
      setForm((prev) => ({
        ...prev,
        clientId: null,
        legalEntityId: id,
        clientCaseId: null,
        objectName: getLegalEntityDisplayName(entity),
      }));
      return;
    }

    const clientId = kind === 'client' ? id : null;
    const client = clients.find((item) => item.id === clientId);
    setForm((prev) => ({
      ...prev,
      clientId,
      legalEntityId: null,
      clientCaseId: null,
      objectName: client?.name ?? '',
    }));
  };

  const handleCaseChange = (value: string) => {
    if (isReadOnly || form.isInternal || !canViewCases || casesLoading || casesError || !caseReadOwner.capture()) return;
    const clientCaseId = Number(value) || null;
    const clientCase = selectableClientCases.find((item) => item.id === clientCaseId);
    if (clientCaseId && !clientCase) return;
    setForm((prev) => ({
      ...prev,
      clientCaseId,
      objectName: clientCase
        ? `${selectedOwnerName || prev.objectName} - ${clientCase.title}`
        : selectedOwnerName || prev.objectName,
    }));
  };

  const toggleArray = <T extends string>(key: 'reminders' | 'channels', value: T) => {
    if (isReadOnly) return;
    setForm((prev) => {
      const current = (prev[key] ?? []) as T[];
      return {
        ...prev,
        [key]: current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
      };
    });
  };

  const isParticipantSelected = (role: TaskJournalParticipantRole, userId: number) =>
    (form.participants ?? []).some((participant) => participant.role === role && participant.userId === userId);

  const addParticipant = (role: TaskJournalParticipantRole, assignee: TaskJournalAssignee) => {
    if (isReadOnly || !assigneesAllowed || assigneesLoading || assigneesError || !captureAssignees()) return;

    setForm((prev) => {
      const participants = prev.participants ?? [];
      if (prev.assigneeUserId === assignee.id || participants.some((participant) => participant.role === role && participant.userId === assignee.id)) {
        return prev;
      }

      return {
        ...prev,
        participants: [
          ...participants,
          {
            userId: assignee.id,
            role,
            displayName: assignee.name,
            name: assignee.name,
            email: assignee.email,
            sortOrder: participants.filter((participant) => participant.role === role).length,
            approvalStatus: 'pending',
            resolution: '',
          },
        ],
      };
    });
  };

  const removeParticipant = (role: TaskJournalParticipantRole, participant: TaskJournalParticipant) => {
    if (isReadOnly || isImplicitPrimaryAssigneeParticipant(participant)) return;

    setForm((prev) => {
      const participants = prev.participants ?? [];
      const target = participants.findIndex((item) => item.role === role && (
        item === participant || (participant.id
          ? item.id === participant.id
          : Boolean(participant.userId && item.userId === participant.userId))
      ));
      if (target < 0) return prev;
      const nextParticipants = participants.filter((_, index) => index !== target);
      const approvalEnded = role === 'approver'
        && (prev.status === 'onApproval' || prev.status === 'overdueApproval')
        && !nextParticipants.some((item) => item.role === 'approver');

      return {
        ...prev,
        participants: nextParticipants,
        status: approvalEnded ? 'inProgress' : prev.status,
        approvalDueAt: approvalEnded ? null : prev.approvalDueAt,
      };
    });
  };

  const getVisibleParticipantsByRole = (role: TaskJournalParticipantRole) =>
    (form.participants ?? [])
      .filter((participant) => participant.role === role && !isImplicitPrimaryAssigneeParticipant(participant))
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const getAvailableAssigneesForRole = (role: TaskJournalParticipantRole) =>
    assignees.filter((assignee) => assignee.id !== form.assigneeUserId && !isParticipantSelected(role, assignee.id));

  const setPrimaryAssignee = (assigneeId: number | null) => {
    if (isReadOnly || !assigneesAllowed || assigneesLoading || assigneesError || !captureAssignees()) return;
    const selected = assignees.find((assignee) => assignee.id === assigneeId);
    if (assigneeId && !selected) return;
    const paymentAllowed = Boolean(selected?.isExternalContractor);
    setForm((prev) => {
      const previousAssigneeUserId = prev.assigneeUserId;
      const previousAssigneeName = prev.assigneeName.trim().toLowerCase();
      return {
        ...prev,
        assigneeUserId: assigneeId,
        assigneeName: selected?.name ?? (assigneeId ? prev.assigneeName : ''),
        contractorPaymentEnabled: paymentAllowed ? prev.contractorPaymentEnabled : false,
        participants: (prev.participants ?? []).filter((participant) => {
          if (participant.role !== 'assignee') return true;
          if (assigneeId && participant.userId === assigneeId) return false;
          if (previousAssigneeUserId) return participant.userId !== previousAssigneeUserId;
          return !previousAssigneeName || getParticipantDisplayName(participant).trim().toLowerCase() !== previousAssigneeName;
        }),
      };
    });
  };

  const setTaskAuthor = (value: string) => {
    if (isReadOnly || !isAdminUser || !assigneesAllowed || assigneesLoading || assigneesError || !captureAssignees()) return;
    const authorUserId = Number(value) || null;
    if (authorUserId && !assignees.some(item => item.id === authorUserId)) return;
    update('authorUserId', authorUserId);
  };

  const durationMinutes = editorDuration(form.plannedDurationMinutes, originalScheduleTask);
  const scheduleAssignees = getTaskAssigneeConflictKeys(form);
  const schedule = useNewTaskScheduleCheck(form, scheduleAssignees,
    Boolean(state && !taskId && !isReadOnly && !directDeadlineBlocked && !scheduleOpen), calendarView, calendarConflictPolicy);

  // Текст, комментарий и файлы могут измениться без смены проверяемого интервала.
  const latestDraft = useRef({ form, changeComment, commentText, commentExternalCalendarVisible, pendingFiles, approvalResultPromptResult, wizardReferenceScope });
  useLayoutEffect(() => {
    latestDraft.current = { form, changeComment, commentText, commentExternalCalendarVisible, pendingFiles, approvalResultPromptResult, wizardReferenceScope };
  }, [form, changeComment, commentText, commentExternalCalendarVisible, pendingFiles, approvalResultPromptResult, wizardReferenceScope]);
  const confirmCreationSchedule = (submitted: TaskForm) => schedule.confirmSchedule(() => {
    const latest = latestDraft.current;
    // saveWithStatus сам устанавливает отправляемую форму перед проверкой.
    return (latest.form === form || latest.form === submitted)
      && latest.wizardReferenceScope === wizardReferenceScope
      && latest.changeComment === changeComment && latest.commentText === commentText
      && latest.commentExternalCalendarVisible === commentExternalCalendarVisible
      && latest.pendingFiles === pendingFiles && latest.approvalResultPromptResult === approvalResultPromptResult;
  });

  const prepareCreation = async (submitted: TaskForm): Promise<TaskCreationMaterials | null> => {
    const owner = captureCommentOwner();
    if (!owner) return null;
    const checked = isTaskJournalActive(submitted.status) ? await confirmCreationSchedule(submitted) : undefined;
    if (checked === null || !owner.isCurrent()) return null;
    return { commentDraft, owner, files: pendingFiles, schedule: checked };
  };

  const saveTask = async (nextForm: TaskForm, existingTaskId?: number) => {
    if (taskSavingRef.current || isReadOnly || blocksClosingWithMovedDeadline(nextForm)) return;
    taskSavingRef.current = true;
    setTaskSaving(true);
    try {
      if (nextForm.status === 'cancelled' && state?.task?.status !== 'cancelled') {
        const reason = await confirmTaskCancellation(nextForm.title);
        if (!reason) return;
        nextForm = { ...nextForm, cancellationReason: reason };
      }
      const materials = existingTaskId ? undefined : await prepareCreation(nextForm);
      if (materials === null) return;
      const saved = await onSave(nextForm, existingTaskId, materials, originalScheduleTask);
      if (saved === false && isTaskAwaitingApproval(nextForm)) cardPreview?.retry?.();
    } finally {
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };

  const saveWithStatus = async (status: TaskJournalStatus) => {
    if (taskSavingRef.current || approvalResultPrompt) return;
    const task = state?.task;
    let nextForm = withChangeComment({ ...form, status });
    if (blocksClosingWithMovedDeadline(nextForm)) return;
    if (status === 'cancelled') {
      await saveTask(nextForm, task?.id);
      return;
    }
    if ((status === 'onApproval' || status === 'overdueApproval') && !nextForm.approvalDueAt) {
      nextForm = { ...nextForm, approvalDueAt: getDefaultApprovalDueAtInput(taskSettings) };
    }

    if (status === 'done' && requireCompletionResult && !nextForm.result.trim()) {
      if (isReadOnly && task) {
        openApprovalResultPrompt(nextForm, task.id);
        return;
      }
      setForm(nextForm);
      setResultError(TASK_COMPLETION_RESULT_REQUIRED_MESSAGE);
      return;
    }

    if (isApprovalResultPromptRequired(nextForm)) {
      openApprovalResultPrompt(nextForm, task?.id);
      return;
    }

    setResultError(null);
    if (isReadOnly && task) {
      taskSavingRef.current = true;
      setTaskSaving(true);
      try {
        const saved = await onResultSave(task, status, nextForm.result);
        if (!saved && isTaskAwaitingApproval(nextForm)) cardPreview?.retry?.();
      } finally {
        taskSavingRef.current = false;
        setTaskSaving(false);
      }
      return;
    }

    setForm(nextForm);
    await saveTask(nextForm, task?.id);
  };

  const saveResultCorrection = async () => {
    const task = state?.task;
    if (!task || task.status !== 'done' || !canSwitchToEdit || taskSavingRef.current) return;
    if (requireCompletionResult && !form.result.trim()) {
      setResultError(TASK_COMPLETION_RESULT_REQUIRED_MESSAGE);
      return;
    }
    taskSavingRef.current = true;
    setTaskSaving(true);
    setResultError(null);
    try {
      await onResultSave(task, 'done', form.result);
    } finally {
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };

  const withChangeComment = (nextForm: TaskForm = form): TaskForm => ({
    ...nextForm,
    changeComment: changeComment.trim() || null,
  });

  const isApprovalResultPromptRequired = (nextForm: TaskForm) =>
    isTaskAwaitingApproval(nextForm)
    && (returnedForReview || (requireCompletionResult && !nextForm.result.trim()) || shouldWaitForReviewer(submissionPreview));

  const openApprovalResultPrompt = (nextForm: TaskForm, taskId?: number, withoutApproval = false) => {
    if (taskSavingRef.current || approvalResultPrompt) return;
    setResultError(null);
    setApprovalResultPrompt({ form: nextForm, taskId, withoutApproval });
    setApprovalResultPromptResult(nextForm.result.trim());
    setApprovalResultPromptError(null);
  };

  const closeApprovalResultPrompt = () => {
    if (approvalResultPromptSaving) return;
    setApprovalResultPrompt(null);
    setApprovalResultPromptResult('');
    setApprovalResultPromptError(null);
  };

  const submitApprovalResultPrompt = async (files: File[], reason?: string) => {
    if (!approvalResultPrompt || approvalResultPromptSaving || taskSavingRef.current) return;
    if (reason && (!canUseException || !state?.task)) return;
    if (!reason && isTaskAwaitingApproval(approvalResultPrompt.form) && shouldWaitForReviewer(submissionPreview)) return;

    const nextForm = {
      ...approvalResultPrompt.form,
      result: approvalResultPromptResult.trim(),
    };

    if (!reason && hasBlockedDraftDeadline(nextForm)) {
      setApprovalResultPromptError(deadlineResetMessage);
      return;
    }
    taskSavingRef.current = true;
    setApprovalResultPromptSaving(true);
    setApprovalResultPromptError(null);
    setResultError(null);
    let published = false;
    try {
      const existingTaskId = approvalResultPrompt.taskId ?? state?.task?.id;
      const materials = existingTaskId ? undefined : await prepareCreation(nextForm);
      if (materials === null) return;
      if (files.length > 0) {
        if (!existingTaskId) {
          setApprovalResultPromptError('Сначала сохраните задачу, затем прикрепите файл к результату.');
          return;
        }
        if (!reason && isTaskAwaitingApproval(nextForm) && submissionPreview?.verifyBeforeUpload
          && !await submissionPreview.verifyBeforeUpload()) return;
        await uploadTaskCompletionFiles(existingTaskId, files, () => { published = true; });
      }
      if (reason && state?.task) {
        await onCompleteWithoutApproval(state.task, reason, nextForm.result);
        return;
      }
      const saved = isReadOnly && state?.task
        ? await onResultSave(state.task, nextForm.status, nextForm.result)
        : await onSave(nextForm, existingTaskId, materials, originalScheduleTask);
      if (saved === null) return;
      if (!saved) {
        if (isTaskAwaitingApproval(nextForm)) cardPreview?.retry?.();
        setApprovalResultPromptError(completionErrorWithFiles(
          'Не удалось подтвердить сохранение результата задачи. Введённый текст и выбранные файлы остаются в окне.', published));
        return;
      }
      setApprovalResultPrompt(null);
      setApprovalResultPromptResult('');
      setApprovalResultPromptError(null);
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось прикрепить файл или сохранить результат задачи.');
      setApprovalResultPromptError(completionErrorWithFiles(message, published));
      if (error instanceof TaskFileUploadWaitingError) setUploadStatusRevision((value) => value + 1);
    } finally {
      taskSavingRef.current = false;
      setApprovalResultPromptSaving(false);
    }
  };

  const handleSaveForm = async () => {
    if (taskSavingRef.current || approvalResultPrompt) return;
    let nextForm = withChangeComment();
    if (blocksClosingWithMovedDeadline(nextForm)) return;
    const removedAllApproversFromActiveApproval = Boolean(
      state?.task
      && isTaskAwaitingApproval(state.task)
      && state.task.participants?.some((participant) => participant.role === 'approver')
      && (nextForm.status === 'onApproval' || nextForm.status === 'overdueApproval')
      && !(nextForm.participants ?? []).some((participant) => participant.role === 'approver'),
    );
    if (removedAllApproversFromActiveApproval) {
      nextForm = {
        ...nextForm,
        status: 'inProgress',
        approvalDueAt: null,
      };
    }
    if ((nextForm.status === 'onApproval' || nextForm.status === 'overdueApproval') && !nextForm.approvalDueAt) {
      nextForm = { ...nextForm, approvalDueAt: getDefaultApprovalDueAtInput(taskSettings) };
    }

    if (nextForm.status === 'done' && requireCompletionResult && !nextForm.result.trim()) {
      setForm(nextForm);
      setResultError(TASK_COMPLETION_RESULT_REQUIRED_MESSAGE);
      return;
    }

    if (isApprovalResultPromptRequired(nextForm)) {
      openApprovalResultPrompt(nextForm, state?.task?.id);
      return;
    }

    if (state?.task && !state.task.clientId && !state.task.legalEntityId
        && !nextForm.isInternal && (nextForm.clientId || nextForm.legalEntityId)) {
      setBillingWizardForm(nextForm);
      return;
    }

    setResultError(null);
    await saveTask(nextForm, state?.task?.id);
  };

  const billingWizardDialog = billingWizardForm && state?.task ? (
    <TaskBillingCreateWizard
      mode="edit"
      referenceScope={JSON.stringify([wizardReferenceScope, currentUserId, taskId])}
      canContinue={!isReadOnly && canSwitchToEdit}
      counterpartyOptions={counterpartyOptions}
      initialDefaults={billingWizardForm}
      autoLoadBilling={Boolean(billingWizardForm.clientCaseId)}
      canViewCases={canViewCases}
      onCancel={() => setBillingWizardForm(null)}
      onContinue={(defaults) => {
        const nextForm: TaskForm = { ...billingWizardForm, ...defaults };
        setBillingWizardForm(null);
        void saveTask(nextForm, state.task!.id);
      }}
    />
  ) : null;

  const billingEditDialog = billingEditOpen && state?.task ? (
    <TaskBillingEditDialog
      isAdmin={isAdminUser}
      key={`${currentUserId}:${state.task.id}:${chrome}:${isAdminUser}`}
      task={state.task}
      taskSettings={taskSettings}
      canEdit={canSwitchToEdit}
      scopeKey={`${currentUserId}:${state.task.id}:${chrome}`}
      onClose={() => setBillingEditOpen(false)}
      onUpdated={onTaskUpdated}
    />
  ) : null;

  const approveShownResult = async (task: TaskJournalItem, resolution?: string, participantId?: number, finalAction?: TaskApprovalFinalAction) => {
    if (approvalConflict || taskSavingRef.current) return;
    taskSavingRef.current = true;
    setTaskSaving(true);
    try {
      const outcome = await onApprovalDecision(task, 'approved', resolution, participantId, finalAction);
      if (outcome === 'conflict') setApprovalConflict(true);
      if (outcome === 'saved') setApprovalChoice(null);
    } finally {
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };

  const handleApproveParticipant = (participant: TaskJournalParticipant) => {
    const task = shownApprovalTask;
    if (!task || !canShowApprovalActions || participant !== currentApprovalParticipant || taskSavingRef.current) return;

    const resolution = form.result.trim();
    if (isCurrentApprovalFinal) {
      setApprovalChoice({
        task,
        participantId: participant.id,
        resolution,
      });
      return;
    }

    void approveShownResult(task, resolution, participant.id);
  };

  const handleCompletionAction = async () => {
    if (routeBlocked || taskSavingRef.current) return;
    const task = state?.task;
    if (task && isTaskAwaitingApproval(task)) {
      if (!approvalCompletionDisabled && taskSettings.approvalQuickActionMode === 'completionButton' && currentApprovalParticipant) {
        handleApproveParticipant(currentApprovalParticipant);
      }
      return;
    }
    if (!canUseWorkflowAction) return;

    const nextStatus: TaskJournalStatus = shouldSubmitForApproval
      ? 'onApproval'
      : 'done';
    await saveWithStatus(nextStatus);
  };

  const confirmApprovalChoice = async (finalAction: TaskApprovalFinalAction) => {
    const choice = approvalChoice;
    if (!choice) return;

    await approveShownResult(choice.task, choice.resolution, choice.participantId, finalAction);
  };

  const openRevisionReviewDialog = (participant?: TaskJournalParticipant | null) => {
    const task = shownApprovalTask;
    if (!task || !canShowApprovalActions || taskSavingRef.current) return;

    setRevisionReview({
      task,
      participantId: participant?.id,
      approverName: participant ? getParticipantDisplayName(participant) : currentUserName,
    });
    setRevisionReviewText('');
    setRevisionReviewDueAt('');
    setRevisionReviewError(null);
  };

  const submitRevisionReview = async () => {
    const review = revisionReview;
    if (!review || approvalConflict || revisionReviewSaving) return;

    const text = revisionReviewText.trim();
    if (!text) {
      setRevisionReviewError('Напишите рецензию: что именно нужно исправить перед повторным согласованием.');
      return;
    }

    const nextDueAt = revisionReviewDueAt ? fromLocalInputValue(revisionReviewDueAt) : null;

    setRevisionReviewSaving(true);
    setRevisionReviewError(null);
    try {
      const outcome = await onApprovalDecision(review.task, 'revisionRequested', text, review.participantId, undefined, nextDueAt);
      if (outcome === 'conflict') setApprovalConflict(true);
      if (outcome !== 'saved') return;
      setRevisionReview(null);
      setRevisionReviewText('');
      setRevisionReviewDueAt('');
    } finally {
      setRevisionReviewSaving(false);
    }
  };

  const handleDeleteTask = async () => {
    const task = state?.task;
    if (!task || !canDeleteTask) return;
    const deleted = await onDelete(task);
    if (deleted) {
      onClose();
    }
  };

  const handleDuplicateTask = async () => {
    const task = state?.task;
    if (!task || isReadOnly || !canDuplicateTask) return;
    await onDuplicate(task);
  };

  const canCancelTask = Boolean(state?.task && canSwitchToEdit && isTaskJournalActive(state.task.status));

  const handleCancelTask = async () => {
    const task = state?.task;
    if (!task || !canCancelTask || taskSavingRef.current) return;

    setActionMenuOpen(false);
    if (!isReadOnly) {
      await saveWithStatus('cancelled');
      return;
    }

    taskSavingRef.current = true;
    setTaskSaving(true);
    try {
      const reason = await confirmTaskCancellation(task.title);
      if (!reason) return;
      const updated = await apiService.updateTaskJournalStatus(task.id, 'cancelled', undefined, undefined, undefined, reason);
      await onTaskUpdated(updated);
      toast.success('Задача отменена.', 'Журнал задач');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось отменить задачу.'), 'Журнал задач');
    } finally {
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };

  const openQuickPanel = (panel: 'assignee' | 'observer') => {
    if (isReadOnly) return;
    setQuickPanel((current) => (current === panel ? null : panel));
    setActionMenuOpen(false);
  };

  const observerDraft = useMemo(() => ({
    isInternal: form.isInternal,
    isUntriaged: form.isUntriaged,
    clientId: form.clientId,
    legalEntityId: form.legalEntityId,
    clientCaseId: form.clientCaseId,
    billingContractId: form.billingContractId,
    assigneeUserId: form.assigneeUserId,
    assigneeName: form.assigneeName,
    authorUserId: form.authorUserId,
    participants: form.participants,
  }), [form.isInternal, form.isUntriaged, form.clientId, form.legalEntityId, form.clientCaseId,
    form.billingContractId, form.assigneeUserId, form.assigneeName, form.authorUserId, form.participants]);

  const addObservers = (selected: TaskObserverCandidate[], departmentId?: number) => {
    if (isReadOnly || !captureAssignees()) return;
    setForm((current) => {
      const participants = current.participants ?? [];
      const observerIds = new Set(participants.filter((item) => item.role === 'observer').map((item) => item.userId));
      const additions: TaskJournalParticipant[] = [];
      for (const observer of selected) {
        if (observerIds.has(observer.id)) continue;
        observerIds.add(observer.id);
        additions.push({
          role: 'observer',
          userId: observer.id,
          displayName: observer.name,
          name: observer.name,
          email: assignees.find((assignee) => assignee.id === observer.id)?.email,
          observerDepartmentId: departmentId,
          sortOrder: participants.length + additions.length,
        });
      }
      return additions.length ? { ...current, participants: [...participants, ...additions] } : current;
    });
  };

  const renderObserverPicker = (initiallyOpen = false) => (
    <TaskObserverPicker draft={observerDraft} taskId={state?.task?.id}
      initiallyOpen={initiallyOpen} onAdd={addObservers} />
  );
  const approvalStatusChanged = isAwaitingApproval && !isTaskAwaitingApproval(form);
  const selfApprovalBlocked = Boolean(state?.task && isTaskExecutorForUser(state.task, currentUserId));
  const approvalCompletionDisabled = approvalConflict || routeBlocked || approvalStatusChanged || (isAwaitingApproval
    && (taskSettings.approvalQuickActionMode === 'separateButton' || !currentApprovalParticipant
      || currentApprovalParticipant.userId !== currentUserId || selfApprovalBlocked));
  const completionButtonLabel = approvalStatusChanged ? 'Сохраните изменение статуса'
    : routeBlocked ? 'Требуется исправление маршрута' : isAwaitingApproval
    ? approvalCompletionDisabled
      ? 'Задача находится на согласовании'
      : 'Открыть окно согласования'
    : shouldSubmitForApproval
      ? 'Отправить на согласование'
      : 'Завершить';
  const compactCompletionButtonLabel = isAwaitingApproval ? 'Согласование' : completionButtonLabel;
  const canChooseApprovalSubmission = canSubmitForApproval && !shouldSubmitForApproval;
  const exceptionTask = state?.task;
  const completionExceptionAction = exceptionTask && canUseException ? (
      <button type="button" disabled={taskSaving} onClick={() => openApprovalResultPrompt(form, exceptionTask.id, true)}
        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700">
        Завершить без согласования
      </button>
    ) : null;
  const canReturnForCorrection = Boolean(isAdminUser && routeBlocked && activeRoute?.canReturnForCorrection);
  const correctionOwner = useDocumentDeliveryOwner(JSON.stringify([
    currentUserId, taskId, state?.task?.status, state?.task?.updatedAt, activeRoute?.blockedParticipantId, canReturnForCorrection,
  ]));
  const [correction, setCorrection] = useState<{ scope: string; reason: string; error?: string } | null>(null);
  const submitRouteCorrection = async () => {
    const task = state?.task;
    if (!canReturnForCorrection || !task || !activeRoute || correction?.scope !== correctionOwner.scope
      || taskSavingRef.current || approvalResultPrompt) return;
    const reason = correction.reason.trim();
    if (!reason || reason.length > 1000) {
      setCorrection({ ...correction, error: 'Укажите причину возврата от 1 до 1000 символов.' });
      return;
    }
    const operation = correctionOwner.begin('return');
    if (!operation) return;
    taskSavingRef.current = true;
    setTaskSaving(true);
    try {
      const updated = await apiService.returnTaskForApprovalCorrection(
        task.id, reason, task.updatedAt ?? null, activeRoute.blockedParticipantId ?? null,
      );
      if (!operation.isCurrent() || updated.id !== task.id) return;
      await onTaskUpdated(updated, true);
    } catch (error) {
      if (!operation.isCurrent()) return;
      setCorrection({ ...correction, error: extractDisplayErrorMessage(error, 'Не удалось вернуть задачу. Проверьте текущий этап согласования.') });
    } finally {
      operation.finish();
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };
  const replaceOwner = useDocumentDeliveryOwner(JSON.stringify([
    currentUserId, isAdminUser, taskId, shownApprovalTask?.updatedAt, currentApprovalParticipant?.id,
    currentApprovalParticipant?.userId, activeRoute?.reviewerUserId, activeRoute?.blockedParticipantId,
  ]));
  const [replacement, setReplacement] = useState<{
    scope: string; reason: string; reviewer: string; error?: string;
  } | null>(null);
  const canReplace = Boolean(isAdminUser && isAwaitingApproval && !approvalConflict && !approvalStatusChanged
    && activeRoute && currentApprovalParticipant?.id && currentApprovalParticipant.approvalStatus === 'pending'
    && (routeBlocked ? activeRoute.blockedParticipantId === currentApprovalParticipant.id
      : activeRoute.reviewerUserId === currentApprovalParticipant.userId));
  const replacing = canReplace && replacement?.scope === replaceOwner.scope ? replacement : null;
  const eligibleReviewers = replacing && shownApprovalTask ? assignees.filter(person =>
    !isTaskExecutorForUser(shownApprovalTask, person.id)
    && !getTaskParticipants(shownApprovalTask, 'approver').some(step => step.userId === person.id)) : [];
  const initialReviewerForm = useRef(form);
  const pendingReviewerDraft = Boolean(replacing && (commentSaving || commentText.trim() || changeComment.trim() || pendingFiles.length
    || (!isReadOnly && form !== initialReviewerForm.current && JSON.stringify(form) !== JSON.stringify(initialReviewerForm.current))));
  const assignReviewer = async () => {
    const step = currentApprovalParticipant;
    if (!replacing || pendingReviewerDraft || !shownApprovalTask || !step?.id || taskSavingRef.current || !assigneesAllowed
      || assigneesLoading || assigneesError || !captureAssignees()) return;
    const reason = replacing.reason.trim();
    const newReviewerId = Number(replacing.reviewer);
    if (!eligibleReviewers.some(person => person.id === newReviewerId) || !reason || reason.length > 1000) {
      setReplacement({ ...replacing, error: 'Выберите другого согласующего и укажите причину от 1 до 1000 символов.' });
      return;
    }
    const op = replaceOwner.begin('replace');
    if (!op) return;
    taskSavingRef.current = true;
    setTaskSaving(true);
    try {
      const updated = await apiService.reassignTaskApproval(shownApprovalTask.id, {
        expectedParticipantId: step.id, expectedReviewerId: step.userId ?? null,
        expectedUpdatedAt: shownApprovalTask.updatedAt ?? null, newReviewerId, reason,
      });
      if (!op.isCurrent()) return;
      const actual = updated.id === shownApprovalTask.id && isTaskAwaitingApproval(updated)
        ? getCurrentPendingApprover(updated) : null;
      if (actual?.id !== step.id || actual?.userId !== newReviewerId) {
        setReplacement({ ...replacing, error: 'Не удалось подтвердить замену. Откройте задачу заново для проверки.' });
        return;
      }
      await onTaskUpdated(updated, true);
    } catch (error) {
      if (op.isCurrent()) setReplacement({ ...replacing,
        error: extractDisplayErrorMessage(error, 'Не удалось сменить согласующего. Проверьте текущий этап.') });
    } finally {
      op.finish();
      taskSavingRef.current = false;
      setTaskSaving(false);
    }
  };
  const reviewerName = activeRoute?.reviewerName || (currentApprovalParticipant && getParticipantDisplayName(currentApprovalParticipant));
  const routeNotice = isAwaitingApproval ? (
    <section data-testid="task-current-approval-step" className={`space-y-2 rounded-xl border p-3 text-sm break-words ${
      routeBlocked ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-violet-200 bg-violet-50 text-violet-950'
    }`}>
      <div className="flex items-center justify-between gap-2">
        <div className="font-semibold">Текущий этап согласования</div>
        {cardPreview?.retry ? (
          <button type="button" onClick={cardPreview.retry} disabled={taskSaving} aria-label="Проверить этап согласования ещё раз"
            title="Проверить этап согласования ещё раз" className="shrink-0 rounded-lg p-1 hover:bg-white disabled:opacity-50">
            <RefreshCw className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {approvalConflict && !approvalChoice && !revisionReview ? <p role="alert">{APPROVAL_VERSION_CONFLICT}</p> : null}
      {routeBlocked ? <p role="status">{activeRoute?.message}</p> : reviewerName ? (
        <p>Сейчас согласует <strong>{reviewerName}</strong></p>
      ) : (
        <p>В очереди нет согласующего. Обратитесь к администратору журнала задач.</p>
      )}
      {cardPreview?.state === 'failed' || cardPreview?.state === 'denied' ? (
        <p className="text-xs">Не удалось проверить доступ согласующего. Показаны данные карточки.</p>
      ) : null}
      {canReplace && correction?.scope !== correctionOwner.scope ? replacing ? (
        <div className="space-y-2">
          <p className="text-xs">Изменится только текущий этап. Результат, срок и предыдущие решения сохранятся.</p>
          {pendingReviewerDraft ? (
            <p role="status" className="text-xs font-semibold">Перед заменой сохраните изменения в карточке или отправьте комментарий. После замены карточка откроется заново.</p>
          ) : null}
          <label className="block font-medium">
            Новый согласующий
            <SystemSelect aria-label="Новый согласующий" value={replacing.reviewer}
              disabled={taskSaving || !assigneesAllowed || assigneesLoading || Boolean(assigneesError)}
              onChange={event => setReplacement({ ...replacing, reviewer: event.target.value, error: undefined })}
              className="mt-1 w-full rounded-lg border border-violet-200 bg-white p-2 text-slate-800">
              <option value="">Выберите сотрудника</option>
              {eligibleReviewers.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </SystemSelect>
          </label>
          {assigneesError ? <button type="button" onClick={() => void onRetryAssignees()} className="underline">Повторить загрузку сотрудников</button>
            : !assigneesLoading && eligibleReviewers.length === 0 ? <p role="status">Нет доступных сотрудников вне очереди и исполнителей.</p> : null}
          <label className="block font-medium">Причина смены согласующего
            <textarea required maxLength={1000} rows={2} disabled={taskSaving} value={replacing.reason}
              onChange={event => setReplacement({ ...replacing, reason: event.target.value, error: undefined })}
              className="form-textarea mt-1 w-full text-sm" />
          </label>
          {replacing.error ? <p role="alert" className="text-rose-700">{replacing.error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={taskSaving || pendingReviewerDraft || !assigneesAllowed || assigneesLoading || Boolean(assigneesError)
              || !eligibleReviewers.some(person => person.id === Number(replacing.reviewer))
              || !replacing.reason.trim() || replacing.reason.trim().length > 1000}
              onClick={() => void assignReviewer()} className="rounded-lg bg-violet-700 px-3 py-2 font-semibold text-white disabled:opacity-50">Подтвердить замену</button>
            <button type="button" disabled={taskSaving} onClick={() => setReplacement(null)}
              className="rounded-lg border border-violet-300 bg-white px-3 py-2 text-violet-900">Отменить замену</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={taskSaving}
          onClick={() => setReplacement({ scope: replaceOwner.scope, reviewer: '', reason: '' })}
          className="rounded-lg border border-violet-300 bg-white px-3 py-2 text-sm font-semibold text-violet-900">
          Сменить согласующего
        </button>
      ) : null}
      {canReturnForCorrection && !replacing ? correction?.scope === correctionOwner.scope ? (
        <div className="space-y-2">
          <p className="text-xs">Задача вернётся в работу. Результат, история и файлы сохранятся. После исправления маршрута отправьте результат повторно.</p>
          {!isReadOnly || commentText.trim() ? (
            <p className="text-xs font-semibold">Карточка откроется заново. Несохранённые правки и черновик комментария будут сброшены.</p>
          ) : null}
          <label className="block font-medium">
            Причина возврата на исправление
            <textarea value={correction.reason} onChange={(event) => setCorrection({ scope: correction.scope, reason: event.target.value })}
              disabled={taskSaving} rows={3} maxLength={1000} required className="form-textarea mt-1 w-full text-sm" />
          </label>
          {correction.error ? <p role="alert" className="text-rose-700">{correction.error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void submitRouteCorrection()} disabled={taskSaving}
              className="rounded-lg bg-amber-700 px-3 py-2 font-semibold text-white disabled:opacity-50">Подтвердить возврат</button>
            <button type="button" onClick={() => setCorrection(null)} disabled={taskSaving}
              className="rounded-lg border border-amber-300 bg-white px-3 py-2">Отменить возврат</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={taskSaving} onClick={() => setCorrection({ scope: correctionOwner.scope, reason: '' })}
          className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900">
          Вернуть для исправления маршрута
        </button>
      ) : null}
    </section>
  ) : state?.recoveredApproval || cardPreview ? (
    <>
      {state?.recoveredApproval ? (
        <p role="status" className="mb-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
          Задача возвращена в работу. Замените недоступного согласующего или добавьте нового и отправьте результат повторно.
        </p>
      ) : null}
      <CompletionRouteNotice preview={cardPreview} exceptionAction={completionExceptionAction} saving={taskSaving || approvalResultPromptSaving}
        hasManualSteps={approverParticipants.some((entry) => entry.userId != null)} />
    </>
  ) : null;
  const executorTaskInProgress = state?.task?.status === 'inProgress';
  const focusExecutorComment = () => {
    setActiveDetailsTab('comments');
    window.setTimeout(() => {
      const input = commentInputRef.current;
      if (!input) return;
      if (typeof input.scrollIntoView === 'function') {
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      input.focus();
    }, 0);
  };
  const executorWorkflowHint = canSubmitForApproval && shouldSubmitForApproval ? (
    <section className="rounded-xl border border-violet-200 bg-violet-50 p-3 text-sm text-violet-950 shadow-sm" data-testid="task-executor-workflow-hint">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-semibold">Что делать с задачей</div>
          <div className="mt-1 text-xs leading-5 text-violet-800">
            Редактирование карточки не требуется: рабочие материалы и сдача результата доступны прямо здесь.
          </div>
        </div>
        <button
          type="button"
          onClick={() => setExecutorWorkflowGuideOpen((open) => !open)}
          className="shrink-0 rounded-lg border border-violet-200 bg-white px-2.5 py-1 text-xs font-semibold text-violet-700 transition hover:bg-violet-100"
          aria-expanded={executorWorkflowGuideOpen}
        >
          {executorWorkflowGuideOpen ? 'Скрыть подсказку' : 'Как работать?'}
        </button>
      </div>
      {executorWorkflowGuideOpen ? (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2 rounded-lg bg-white/80 p-2 ring-1 ring-violet-100">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-bold text-violet-700">1</span>
            <span className="min-w-0 flex-1 text-xs font-medium text-violet-900">Покажите, что приступили к задаче</span>
            {executorTaskInProgress ? (
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">В работе</span>
            ) : (
              <button
                type="button"
                onClick={() => void saveWithStatus('inProgress')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700"
              >
                <Play className="h-3.5 w-3.5" />
                {state?.task?.status === 'revision' ? 'Продолжить работу' : 'В работу'}
              </button>
            )}
          </div>
          <div className="rounded-lg bg-white/80 p-2 ring-1 ring-violet-100">
            <div className="mb-2 flex items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-bold text-violet-700">2</span>
              <span className="text-xs font-medium text-violet-900">Ведите работу: задавайте вопросы и прикладывайте документы</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              <button
                type="button"
                onClick={focusExecutorComment}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 font-semibold text-blue-700 transition hover:bg-blue-50"
                title="Открыть поле комментария, чтобы задать вопрос или сообщить о ходе работы"
              >
                <MessageSquare className="h-4 w-4" />
                Написать комментарий
              </button>
              <button
                type="button"
                onClick={() => newFileInputRef.current?.click()}
                disabled={!canUploadFiles || uploadingDocumentKey !== null}
                data-testid="task-executor-attach-file"
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-white px-3 py-2 font-semibold text-indigo-700 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
                title="Добавить рабочий документ без перехода в режим редактирования"
              >
                <Paperclip className="h-4 w-4" />
                {uploadingDocumentKey === '__new' ? 'Загружаем файл...' : 'Прикрепить файл'}
              </button>
            </div>
          </div>
          <div className="rounded-lg bg-white/80 p-2 ring-1 ring-violet-100">
            <div className="mb-2 flex items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-violet-100 text-xs font-bold text-violet-700">3</span>
              <span className="text-xs font-medium text-violet-900">Сдайте готовый результат на проверку</span>
            </div>
            <button
              type="button"
              onClick={() => void saveWithStatus('onApproval')}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-violet-600 px-3 py-2.5 font-semibold text-white transition hover:bg-violet-700"
              title="Описать выполненный результат и отправить на согласование"
            >
              <Send className="h-4 w-4" />
              Работа выполнена — отправить на согласование
            </button>
          </div>
          {!requiresCompletionApproval ? <p className="text-xs leading-5 text-violet-800">
            Если отдельный согласующий не выбран, результат автоматически получит постановщик задачи. Он завершит задачу или вернёт её с замечанием.
          </p> : null}
        </div>
      ) : null}
    </section>
  ) : null;

  useEffect(() => {
    if (!taskId) {
      setCommentsLoading(false);
      return;
    }

    let active = true;
    const applyHistory = startHistoryRead();
    setCommentsLoading(true);
    apiService.getTaskJournalComments(taskId)
      .then((items) => {
        if (active) {
          applyHistory(items);
        }
      })
      .catch((error) => {
        if (active) {
          toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить историю задачи.'), 'Журнал задач');
        }
      })
      .finally(() => {
        if (active) {
          setCommentsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [taskId, state?.task?.result, toast, startHistoryRead]);

  useEffect(() => {
    if (!taskId) {
      setFiles([]);
      setFilesLoading(false);
      return;
    }

    let active = true;
    const authority = fileListAuthority.current;
    const revision = authority.revision;
    setFilesLoading(true);
    apiService.getTaskJournalFiles(taskId)
      .then((items) => {
        if (active && fileListAuthority.current === authority) {
          if (revision !== authority.revision) {
            // A confirmed mutation overtook this snapshot. Read the complete
            // current list instead of losing earlier files or reviving deletions.
            setFilesReload((value) => value + 1);
            return;
          }
          setFiles(items);
        }
      })
      .catch((error) => {
        if (active && fileListAuthority.current === authority) {
          if (revision !== authority.revision) {
            setFilesReload((value) => value + 1);
            return;
          }
          toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить файлы задачи.'), 'Журнал задач');
        }
      })
      .finally(() => {
        if (active && fileListAuthority.current === authority) {
          setFilesLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [taskId, currentUserId, toast, filesReload]);

  const handleAddComment = async () => {
    const text = commentText.trim();
    if (!text) return;
    if (!taskId) {
      toast.info('Комментарий будет добавлен вместе с задачей.', 'Журнал задач');
      return;
    }
    if (!canPostComment) {
      toast.error('У вас нет права добавить комментарий к этой задаче.', 'Журнал задач');
      return;
    }

    const operation = beginComment('comment');
    if (!operation) return;
    try {
      const attempt = { ...commentDraft, clientRequestId: commentDraft.clientRequestId ?? createClientRequestId() };
      setCommentDraft(current => current === commentDraft ? attempt : current);
      const created = await apiService.createTaskJournalComment(taskId, text, attempt.external, attempt.clientRequestId);
      if (!operation.isCurrent()) return;
      calendarComments.clearPreview();
      confirmComment(created);
      // An edit, including toggling calendar visibility, starts a new draft
      // even if its final text matches the one just sent.
      setCommentDraft(current => current === attempt ? { text: '', external: false } : current);
      toast.success(
        commentExternalCalendarVisible
          ? 'Комментарий добавлен. Показ во внешнем календаре разрешён.'
          : 'Комментарий добавлен.',
        'Журнал задач',
      );
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось добавить комментарий.'), 'Журнал задач');
    } finally {
      operation.finish();
    }
  };

  const openDeadlineRequestReasonDialog = () => {
    if (!canRequestDeadlineChange || deadlineRequestSaving || deadlineChangeRequestsLoading) return;
    setDeadlineRequestDueAt('');
    setDeadlineRequestReasonDraft('');
    setDeadlineRequestReasonError(null);
    setDeadlineRequestDialogScope(deadlineRequestOwner.scope);
  };

  const closeDeadlineRequestReasonDialog = () => {
    if (deadlineRequestSaving) return;
    setDeadlineRequestDialogScope(null);
  };

  const retireAppliedDeadline = async (request: TaskJournalDeadlineChangeRequest) => {
    if (!taskId || !isAdminUser || request.taskJournalItemId !== taskId || !request.canSupersedeAppliedRequest) return;
    const operation = deadlineRequestOwner.begin('deadlineChangeRequest');
    if (!operation) return;
    try {
      const retired = await apiService.supersedeAppliedDeadlineRequest(taskId, request.id);
      if (!operation.isCurrent()) return;
      if (retired.taskJournalItemId !== taskId || retired.id !== request.id || retired.status !== 'superseded') {
        toast.error('Сервер не подтвердил снятие запроса. Обновите задачу.', 'Журнал задач');
        return;
      }
      deadlineList.replace(retired);
      toast.success('Запрос снят. Срок задачи не изменился.', 'Журнал задач');
    } catch (error) {
      if (operation.isCurrent()) toast.error(extractDisplayErrorMessage(error, 'Не удалось снять запрос.'), 'Журнал задач');
    } finally {
      operation.finish();
    }
  };

  const handleDeadlineRequest = async () => {
    if (!taskId || !canRequestDeadlineChange || deadlineRequestDialogScope !== deadlineRequestOwner.scope || !deadlineRequestDueAt) return;
    const requestedDueAt = fromLocalInputValue(deadlineRequestDueAt);
    const reason = deadlineRequestReasonDraft.trim();
    if (!reason) {
      setDeadlineRequestReasonError('Укажите причину переноса срока.');
      return;
    }

    const operation = deadlineRequestOwner.begin('deadlineChangeRequest');
    if (!operation) return;
    try {
      const created = await apiService.createTaskJournalDeadlineChangeRequest(taskId, {
        requestedDueAt,
        reason,
      });
      if (!operation.isCurrent()) return;
      confirmComment(created);
      setDeadlineRequestDialogScope(null);
      toast.success('Запрос переноса срока добавлен в историю задачи.', 'Журнал задач');
      await deadlineList.confirm(created);
    } catch (error) {
      if (operation.isCurrent()) setDeadlineRequestReasonError(extractDisplayErrorMessage(error, 'Не удалось отправить запрос переноса срока.'));
    } finally {
      operation.finish();
    }
  };

  const handleUploadFile = async (fileList: FileList | null | undefined, documentKey?: string) => {
    const selectedFiles = Array.from(fileList ?? []);
    if (selectedFiles.length === 0 || !canUploadFiles) return;
    if (!taskId) {
      setPendingFiles((previous) => [...previous, ...selectedFiles]);
      toast.info(
        selectedFiles.length === 1
          ? 'Файл будет загружен вместе с задачей.'
          : `Файлы будут загружены вместе с задачей: ${selectedFiles.length}.`,
        'Журнал задач',
      );
      return;
    }

    const file = selectedFiles[0];

    const uploadKey = documentKey ?? '__new';
    const authority = fileListAuthority.current;
    setUploadingDocumentKey(uploadKey);
    try {
      const attempt = await submitTaskFileUpload(taskId, file, documentKey);
      if (fileListAuthority.current !== authority) return;
      if (attempt.status === 'waiting') {
        setUploadStatusRevision((value) => value + 1);
        toast.info(attempt.state.message, 'Журнал задач');
        return;
      }
      const uploaded = attempt.file;
      authority.revision += 1;
      setFiles((previous) => [uploaded, ...previous]);
      toast.success(documentKey ? 'Новая версия файла загружена.' : 'Файл добавлен к задаче.', 'Журнал задач');
      const applyHistory = startHistoryRead();
      const historyItems = await apiService.getTaskJournalComments(taskId);
      if (fileListAuthority.current === authority) applyHistory(historyItems);
    } catch (error) {
      if (fileListAuthority.current !== authority) return;
      setUploadStatusRevision((value) => value + 1);
      toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить файл.'), 'Журнал задач');
    } finally {
      if (fileListAuthority.current === authority) setUploadingDocumentKey(null);
    }
  };

  const handleDownloadFile = async (file: TaskJournalFile) => {
    if (!taskId) return;

    try {
      const response = await apiService.downloadTaskJournalFile(taskId, file.id);
      downloadBlob(response.fileName || file.originalFileName, response.blob);
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось скачать файл.'), 'Журнал задач');
    }
  };

  const handleSendFileToYandexDisk = async (file: TaskJournalFile) => {
    if (!taskId) return;
    if (!canSendFilesToYandexDisk) {
      toast.error('У роли нет права отправлять файлы задач на Я.Диск.', 'Я.Диск');
      return;
    }

    setSendingYandexFileId(file.id);
    try {
      const result = await apiService.uploadTaskJournalFileToYandexDisk(taskId, file.id);
      toast.success(`Файл отправлен на Яндекс.Диск: ${result.path}.`, 'Я.Диск');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось отправить файл задачи на Яндекс.Диск.'), 'Я.Диск');
    } finally {
      setSendingYandexFileId(null);
    }
  };

  const handleDeleteFile = async (file: TaskJournalFile) => {
    if (!taskId || isReadOnly) return;
    const authority = fileListAuthority.current;

    const accepted = await confirm({
      title: 'Удалить файл?',
      description: `Версия v${file.version} файла "${file.originalFileName}" будет удалена из задачи.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      variant: 'danger',
    });
    if (!accepted || fileListAuthority.current !== authority) return;

    try {
      await apiService.deleteTaskJournalFile(taskId, file.id);
      if (fileListAuthority.current !== authority) return;
      authority.revision += 1;
      setFiles((previous) => previous.filter((item) => item.id !== file.id));
      toast.success('Файл удален из задачи.', 'Журнал задач');
      const applyHistory = startHistoryRead();
      const historyItems = await apiService.getTaskJournalComments(taskId);
      if (fileListAuthority.current === authority) applyHistory(historyItems);
    } catch (error) {
      if (fileListAuthority.current !== authority) return;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось удалить файл.'), 'Журнал задач');
    }
  };

  const shellClassName = isPage
    ? isModernChrome
      ? 'w-full max-w-none p-3 sm:p-4 lg:p-5'
      : 'w-full max-w-none p-4 sm:p-6 lg:p-8'
    : isModernChrome
      ? 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-sm sm:p-4'
      : 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm';
  const panelClassName = isPage
    ? isModernChrome
      ? 'flex w-full flex-col overflow-visible rounded-xl border border-slate-200 bg-white shadow-sm'
      : 'flex w-full flex-col overflow-visible rounded-2xl border border-slate-200 bg-white shadow-sm'
    : isModernChrome
      ? 'flex max-h-[94vh] w-full max-w-7xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl'
      : 'flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl';
  const headerClassName = isModernChrome
    ? 'flex flex-col gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4 lg:flex-row lg:items-start lg:justify-between'
    : 'flex flex-col gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-start lg:justify-between';
  const bodyClassName = isPage
    ? isModernChrome ? 'px-5 py-4' : 'px-6 py-5'
    : isModernChrome ? 'min-h-0 overflow-y-auto px-5 py-4' : 'min-h-0 overflow-y-auto px-6 py-5';
  const revisionResultHint = canDraftReturnedResult && shouldSubmitForApproval ? (
    <p className="mt-1 text-xs text-slate-600">Проверьте результат после доработки. Перед отправкой на согласование вы сможете ещё раз изменить текст.</p>
  ) : null;
  const resultCorrectionButton = isReadOnly && canEditCompletedResult ? (
    <button type="button" onClick={() => void saveResultCorrection()}
      disabled={taskSaving || form.result.trim() === state?.task?.result.trim()}
      className="mt-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
      {taskSaving ? 'Сохраняем...' : 'Сохранить результат'}
    </button>
  ) : null;
  const statusOption = STATUS_OPTIONS.find((option) => option.value === form.status) ?? STATUS_OPTIONS[0];
  const typeOption = TYPE_OPTIONS.find((option) => option.value === form.type) ?? TYPE_OPTIONS[0];
  const assigneesById = useMemo(
    () => new Map(assignees.map((assignee) => [assignee.id, assignee])),
    [assignees],
  );
  const selectedCaseTitle = selectableClientCases.find((item) => item.id === form.clientCaseId)?.title ?? state?.task?.clientCaseTitle ?? '';
  const visibleAdditionalAssignees = getVisibleParticipantsByRole('assignee');
  const availableAdditionalAssignees = getAvailableAssigneesForRole('assignee');
  const visibleObservers = getVisibleParticipantsByRole('observer');
  const visibleApprovers = getVisibleParticipantsByRole('approver');
  const participantNameKey = (participant: TaskJournalParticipant) =>
    `${participant.role}:${getParticipantDisplayName(participant).trim().toLowerCase()}`;
  const participantNameCounts = new Map<string, number>();
  for (const participant of [...visibleAdditionalAssignees, ...visibleObservers, ...visibleApprovers]) {
    const key = participantNameKey(participant);
    participantNameCounts.set(key, (participantNameCounts.get(key) ?? 0) + 1);
  }
  const participantActionName = (participant: TaskJournalParticipant, index: number, email = participant.email) => {
    const name = getParticipantDisplayName(participant);
    if ((participantNameCounts.get(participantNameKey(participant)) ?? 0) < 2) return name;
    return `${name} (${email?.trim() || `строка ${index + 1}`})`;
  };
  const renderAssigneeIdentity = (option: { value: string; label: ReactNode }) => {
    const assignee = assigneesById.get(Number(option.value));
    if (!assignee) {
      return option.label;
    }

    return (
      <span className="flex min-w-0 flex-col gap-0.5 leading-tight">
        <span className="whitespace-normal break-words font-semibold text-slate-800">{assignee.name}</span>
        {assignee.email ? <span className="break-all text-xs font-normal text-slate-500">{assignee.email}</span> : null}
      </span>
    );
  };
  const caseReferenceError = canViewCases && casesError ? (
    <div role="alert" className="mt-1 text-xs text-rose-700">
      Не удалось загрузить дела. {extractDisplayErrorMessage(casesError, 'Не удалось загрузить дела.')}
      <button type="button" onClick={() => void refreshCases()} className="ml-2 underline">Повторить загрузку дел</button>
    </div>
  ) : null;
  const renderAssigneeControl = (compact = false) => (
    <div className="space-y-2" data-testid="task-assignees-control">
      <SystemSelect
        value={form.assigneeUserId ?? ''}
        onChange={(event) => setPrimaryAssignee(Number(event.target.value) || null)}
        disabled={isReadOnly || !assigneesAllowed || assigneesLoading || Boolean(assigneesError)}
        data-testid="task-assignee-select"
        aria-label="Основной исполнитель"
        renderOption={renderAssigneeIdentity}
        renderValue={renderAssigneeIdentity}
        className={compact
          ? 'w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white'
          : 'form-input'}
      >
        <option value="">Без привязки к пользователю</option>
        {form.assigneeUserId && !assignees.some(item => item.id === form.assigneeUserId) ? <option value={form.assigneeUserId}>{form.assigneeName || 'Назначенный исполнитель'}</option> : null}
        {assignees.map((assignee) => (
          <option key={assignee.id} value={assignee.id}>
            {assignee.email ? `${assignee.name} — ${assignee.email}` : assignee.name}
          </option>
        ))}
      </SystemSelect>

      {assigneesError ? <div role="alert" className="text-xs text-rose-700">Не удалось загрузить исполнителей. {extractDisplayErrorMessage(new Error(assigneesError), 'Не удалось загрузить исполнителей.')} <button type="button" onClick={() => void onRetryAssignees()} className="underline">Повторить загрузку исполнителей</button></div> : assigneesLoading ? <div className="text-xs text-slate-500">Загрузка исполнителей…</div> : !assigneesAllowed ? <div className="text-xs text-slate-500">Нет доступа к списку исполнителей.</div> : null}
      {visibleAdditionalAssignees.length > 0 ? (
        <div className="space-y-1.5" data-testid="task-additional-assignees-list">
          {visibleAdditionalAssignees.map((participant, index) => {
            const participantName = getParticipantDisplayName(participant);
            const participantEmail = participant.email
              || (participant.userId ? assigneesById.get(participant.userId)?.email : '')
              || '';
            return (
              <div
                key={`assignee-direct-${participant.id ?? participant.userId ?? participantName}-${index}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/70 px-2.5 py-2 text-sm"
                data-testid="task-additional-assignee"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
                  <span className="whitespace-normal break-words font-semibold text-slate-800">{participantName}</span>
                  {participantEmail ? <span className="break-all text-xs font-normal text-slate-500">{participantEmail}</span> : null}
                </span>
                {!isReadOnly ? (
                  <button
                    type="button"
                    onClick={() => removeParticipant('assignee', participant)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white hover:text-rose-600"
                    aria-label={`Удалить участника ${participantActionName(participant, index, participantEmail)}`}
                    title="Удалить исполнителя"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {!isReadOnly ? (
        <SystemSelect
          aria-label="Добавить исполнителя"
          data-testid="task-assignee-add-select"
          renderOption={renderAssigneeIdentity}
          value=""
          onChange={(event) => {
            const selected = assignees.find((assignee) => assignee.id === Number(event.target.value));
            if (selected) addParticipant('assignee', selected);
          }}
          className={compact
            ? 'w-full rounded-lg border border-dashed border-blue-200 bg-white px-2 py-2 text-sm font-medium text-blue-700 outline-none focus:border-blue-400'
            : 'form-input border-dashed border-blue-200 bg-white text-blue-700'}
          disabled={!assigneesAllowed || assigneesLoading || Boolean(assigneesError) || !form.assigneeUserId || availableAdditionalAssignees.length === 0}
        >
          <option value="">
            {!form.assigneeUserId
              ? 'Сначала выберите основного исполнителя'
              : availableAdditionalAssignees.length === 0
                ? 'Все исполнители уже выбраны'
                : '+ Добавить ещё исполнителя'}
          </option>
          {availableAdditionalAssignees.map((assignee) => (
            <option key={assignee.id} value={assignee.id}>
              {assignee.email ? `${assignee.name} — ${assignee.email}` : assignee.name}
            </option>
          ))}
        </SystemSelect>
      ) : null}

      <div className="text-[11px] leading-4 text-slate-400">
        Основной и дополнительные исполнители видят задачу и могут работать с ней.
      </div>
    </div>
  );
  const renderModernSelectedParticipantList = (
    role: TaskJournalParticipantRole,
    participants: TaskJournalParticipant[],
    testId: string,
  ) => {
    if (participants.length === 0) {
      return (
        <div
          className="rounded-lg border border-dashed border-slate-200 bg-white/70 px-2.5 py-3 text-center text-xs text-slate-400"
          data-testid={testId}
        >
          Пока никто не добавлен
        </div>
      );
    }

    return (
      <div className="space-y-1.5" data-testid={testId}>
        {participants.map((participant, index) => {
          const participantName = getParticipantDisplayName(participant);
          const approvalStatus = role === 'approver'
            ? participant.approvalStatus === 'approved'
              ? { label: 'Согласовано', className: 'bg-emerald-50 text-emerald-700 ring-emerald-100' }
              : participant.approvalStatus === 'revisionRequested'
                ? { label: 'На доработку', className: 'bg-orange-50 text-orange-700 ring-orange-100' }
                : { label: 'Ожидает решения', className: 'bg-amber-50 text-amber-700 ring-amber-100' }
            : null;

          return (
            <div
              key={`${role}-modern-${participant.id ?? participant.userId ?? participantName}-${index}`}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-2 text-sm"
            >
              <span className="min-w-0">
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="min-w-0 break-words font-semibold text-slate-700">{participantName}</span>
                  {approvalStatus ? (
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${approvalStatus.className}`}>
                      {approvalStatus.label}
                    </span>
                  ) : null}
                </span>
                {participant.email ? <span className="block truncate text-xs text-slate-400">{participant.email}</span> : null}
              </span>
              {!isReadOnly ? (
                <button
                  type="button"
                  onClick={() => removeParticipant(role, participant)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white hover:text-rose-600"
                  aria-label={`${role === 'approver' ? 'Удалить согласующего' : 'Удалить наблюдателя'} ${participantActionName(participant, index)}`}
                  title={role === 'approver' ? 'Удалить согласующего' : 'Удалить наблюдателя'}
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  };
  const canShowApprovalActions = Boolean(
    state?.task
    && !routeBlocked && !approvalConflict
    && isTaskAwaitingApproval(state.task)
    && (form.status === 'onApproval' || form.status === 'overdueApproval')
    && currentApprovalParticipant
    && currentApprovalParticipant.userId === currentUserId
    && !selfApprovalBlocked && currentApprovalParticipant.approvalStatus !== 'approved',
  );
  const approvalChoiceDialog = approvalChoice ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 px-4 py-6">
      <div className="w-full max-w-xl rounded-2xl bg-white p-4 shadow-2xl">
        <div className="text-base font-semibold text-slate-900">Завершить согласование</div>
        {approvalConflict ? <p role="alert" className="mt-2 text-sm text-rose-700">{APPROVAL_VERSION_CONFLICT}</p> : null}
        <p className="mt-1 text-sm text-slate-500">
          Вы последний согласующий по задаче. Выберите, что сделать после согласования.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void confirmApprovalChoice('complete')}
            disabled={taskSaving || approvalConflict}
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-left text-sm font-semibold text-emerald-800 transition hover:bg-emerald-100"
          >
            Согласовать и завершить задачу
            <span className="mt-1 block text-xs font-normal text-emerald-700">
              Исполнитель получит уведомление о согласовании, а задача будет закрыта и перейдет в статус «Готово».
            </span>
          </button>
          <button
            type="button"
            onClick={() => void confirmApprovalChoice('returnToAssignee')}
            disabled={taskSaving || approvalConflict}
            className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-left text-sm font-semibold text-blue-800 transition hover:bg-blue-100"
          >
            Согласовать и отправить исполнителю
            <span className="mt-1 block text-xs font-normal text-blue-700">Исполнитель получит уведомление, задача останется согласованной.</span>
          </button>
        </div>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={() => setApprovalChoice(null)}
            disabled={taskSaving}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-50"
          >
            Отмена
          </button>
        </div>
      </div>
    </div>
  ) : null;
  const revisionReviewDialog = revisionReview ? (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/45 px-4 py-6 backdrop-blur-sm">
      <div className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-lg font-semibold text-slate-950">Рецензия на доработку</div>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              Укажите, почему задача возвращается исполнителю и какие поправки нужно внести перед повторным согласованием.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (revisionReviewSaving) return;
              setRevisionReview(null);
              setRevisionReviewError(null);
              setRevisionReviewDueAt('');
            }}
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            aria-label="Закрыть рецензию"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="mt-4 rounded-xl border border-orange-100 bg-orange-50 px-3 py-2 text-sm text-orange-800">
          Согласующий: {revisionReview.approverName}. После отправки задача перейдет в статус «На доработке», а исполнитель увидит обязательное сообщение с этой рецензией.
        </div>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          Срок доработки
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 focus-within:border-orange-400 focus-within:ring-2 focus-within:ring-orange-100">
            <CalendarClock className="h-4 w-4 text-slate-400" />
            <SystemDateInput
              type="datetime-local"
              value={revisionReviewDueAt}
              onChange={(event) => {
                setRevisionReviewDueAt(event.target.value);
                if (revisionReviewError) setRevisionReviewError(null);
              }}
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none"
              data-testid="task-revision-due-at-input"
            />
          </div>
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Если указать дату, она станет новым сроком задачи в журнале, календаре и напоминаниях. Если оставить поле пустым, срок задачи не изменится.
          </span>
        </label>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          Комментарий для исполнителя
          <textarea
            value={revisionReviewText}
            onChange={(event) => {
              setRevisionReviewText(event.target.value);
              if (revisionReviewError) setRevisionReviewError(null);
            }}
            className="mt-2 min-h-[160px] w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm leading-6 outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
            maxLength={4000}
            autoFocus
            placeholder="Например: исправить дату, приложить документ, уточнить формулировку..."
          />
        </label>
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <span className={revisionReviewError ? 'font-semibold text-rose-600' : 'text-slate-400'}>
            {approvalConflict ? <span role="alert" className="text-rose-700">{APPROVAL_VERSION_CONFLICT}</span>
              : revisionReviewError ?? 'Рецензия сохранится в истории задачи и будет показана исполнителю.'}
          </span>
          <span className="shrink-0 text-slate-400">{revisionReviewText.trim().length}/4000</span>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={() => {
              if (revisionReviewSaving) return;
              setRevisionReview(null);
              setRevisionReviewError(null);
              setRevisionReviewDueAt('');
            }}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
            disabled={revisionReviewSaving}
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => void submitRevisionReview()}
            className="rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={revisionReviewSaving || approvalConflict}
          >
            {revisionReviewSaving ? 'Отправляем...' : 'Отправить на доработку с поправками'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const deadlineRequestAction = canRequestDeadlineChange ? (
    <button
      type="button"
      onClick={openDeadlineRequestReasonDialog}
      disabled={deadlineRequestSaving || deadlineChangeRequestsLoading}
      className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-orange-300 bg-orange-100 px-3 py-2 text-sm font-semibold text-orange-900 transition hover:bg-orange-200 disabled:opacity-60"
    >
      <CalendarClock className="h-4 w-4 shrink-0" />
      Запросить перенос срока
    </button>
  ) : null;

  const deadlineRequestReasonDialog = canRequestDeadlineChange && deadlineRequestDialogScope === deadlineRequestOwner.scope ? (
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-slate-950/45 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6">
      <div
        className="max-h-[calc(100vh-2rem)] w-full max-w-[min(40rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl sm:p-5"
        role="dialog"
        aria-modal="true"
        aria-labelledby="deadline-request-reason-title"
        data-testid="deadline-request-reason-dialog"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="deadline-request-reason-title" className="text-lg font-semibold text-slate-950">
              Запрос переноса срока
            </h2>
            <p className="mt-2 line-clamp-2 text-sm text-slate-600">{state?.task?.title}</p>
          </div>
          <button
            type="button"
            onClick={closeDeadlineRequestReasonDialog}
            disabled={deadlineRequestSaving}
            className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-wait disabled:opacity-60"
            aria-label="Закрыть запрос переноса срока"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mt-3 text-sm text-slate-600">Текущий срок: {state?.task && formatDateTime(state.task.dueAt)}</p>
        <Field label="Новый срок" className="mt-3">
          <SystemDateInput
            type="datetime-local"
            aria-label="Новый срок для запроса переноса"
            value={deadlineRequestDueAt}
            onChange={(event) => {
              setDeadlineRequestDueAt(event.target.value);
              setDeadlineRequestReasonError(null);
            }}
            disabled={deadlineRequestSaving}
            className="form-input"
          />
        </Field>
        <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="deadline-request-reason">
          Причина запроса
        </label>
        <textarea
          id="deadline-request-reason"
          value={deadlineRequestReasonDraft}
          onChange={(event) => {
            setDeadlineRequestReasonDraft(event.target.value);
            if (deadlineRequestReasonError) {
              setDeadlineRequestReasonError(null);
            }
          }}
          className="mt-2 min-h-[140px] w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100 disabled:cursor-wait disabled:bg-slate-50"
          maxLength={1000}
          disabled={deadlineRequestSaving}
          placeholder="Например: жду документы от клиента, нужно дополнительное время на проверку."
        />
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <span className={deadlineRequestReasonError ? 'font-semibold text-rose-600' : 'text-slate-500'}>
            {deadlineRequestReasonError ?? 'Срок изменится после согласования запроса.'}
          </span>
          <span className="shrink-0 text-slate-400">{deadlineRequestReasonDraft.trim().length}/1000</span>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={closeDeadlineRequestReasonDialog}
            disabled={deadlineRequestSaving}
            className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => void handleDeadlineRequest()}
            disabled={deadlineRequestSaving || !deadlineRequestDueAt || !deadlineRequestReasonDraft.trim()}
            className="rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {deadlineRequestSaving ? 'Отправляем...' : 'Отправить запрос'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const approvalResultPromptDialog = approvalResultPrompt ? (
    <TaskCompletionResultPrompt
      task={state?.task}
      taskTitle={approvalResultPrompt.form.title}
      statusOnly={isReadOnly}
      forApproval={isTaskAwaitingApproval(approvalResultPrompt.form)}
      preview={submissionPreview}
      canUseException={canUseException}
      withoutApproval={approvalResultPrompt.withoutApproval}
      result={approvalResultPromptResult}
      error={approvalResultPromptError}
      saving={approvalResultPromptSaving}
      requireCompletionResult={requireCompletionResult}
      onResultChange={(value) => {
        setApprovalResultPromptResult(value);
        if (approvalResultPromptError) {
          setApprovalResultPromptError(null);
        }
      }}
      onSubmit={submitApprovalResultPrompt}
      onClose={closeApprovalResultPrompt}
    />
  ) : null;

  const deadlineChangeRequestsSection = taskId && (deadlineChangeRequestsLoading || deadlineList.error || deadlineChangeRequests.length > 0) ? (
    <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-3" data-testid="task-deadline-change-requests">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-950">
            <TimerReset className="h-4 w-4 text-amber-700" />
            Запросы переноса срока
          </h3>
          <p className="mt-1 text-xs leading-5 text-amber-800">
            Здесь видно, кто запросил перенос, какой срок предложен и кто должен принять решение.
          </p>
        </div>
        <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
          {deadlineChangeRequestsLoading ? 'Загрузка' : deadlineList.awaitingConfirmation ? 'Ожидает решения'
            : deadlineList.error ? 'Нет данных' : `${deadlineChangeRequests.length} шт.`}
        </span>
      </div>

      {deadlineList.error ? (
        <div role="alert" className="mt-3 rounded-lg border border-amber-100 bg-white px-3 py-2 text-sm text-amber-900">
          {deadlineList.awaitingConfirmation
            ? <p>Запрос отправлен. Повторно отправлять его не нужно.</p>
            : <p>Не удалось проверить, есть ли запрос на перенос срока. Обновите список перед отправкой.</p>}
          <p>{deadlineList.error}</p>
          <button type="button" className="mt-2 font-semibold underline" onClick={deadlineList.retry}>Обновить запросы переноса</button>
        </div>
      ) : null}
      {deadlineChangeRequestsLoading ? (
        <div className="mt-3 rounded-lg border border-amber-100 bg-white px-3 py-2 text-sm text-amber-700">Загружаем запросы...</div>
      ) : (
        <div className="mt-3 space-y-2">
          {deadlineChangeRequests.map((request) => (
            <article key={request.id} className="rounded-lg border border-amber-100 bg-white px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${getDeadlineChangeRequestStatusClass(request.status)}`}>
                  {getDeadlineChangeRequestStatusLabel(request.status)}
                </span>
                <span className="text-xs text-slate-500">{formatDateTime(request.createdAt)}</span>
              </div>
              <div className="mt-2 grid gap-2 text-slate-700 sm:grid-cols-2">
                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">Запросил</div>
                  <div className="font-medium">{request.requestedByName || 'Не указано'}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">Действие</div>
                  <div className="font-medium">{getDeadlineChangeRequestActionLabel(request)}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">Срок на момент запроса</div>
                  <div>{formatDateTime(request.currentDueAt)}</div>
                </div>
                <div>
                  <div className="text-xs font-semibold uppercase text-slate-400">Запрошенный срок</div>
                  <div>{formatDateTime(request.requestedDueAt)}</div>
                </div>
                {request.status === 'approved' && request.decisionDueAt ? (
                  <div>
                    <div className="text-xs font-semibold uppercase text-slate-400">Согласованный срок</div>
                    <div>{formatDateTime(request.decisionDueAt)}</div>
                  </div>
                ) : null}
                {(request.status === 'approved' || request.status === 'rejected') && request.decidedAt ? (
                  <div>
                    <div className="text-xs font-semibold uppercase text-slate-400">Решение принято</div>
                    <div>{formatDateTime(request.decidedAt)}</div>
                  </div>
                ) : null}
              </div>
              <div className="mt-2 rounded-md bg-amber-50 px-2 py-2 text-sm leading-5 text-amber-900">
                <span className="font-semibold">Причина:</span> {request.reason || 'Не указана'}
              </div>
              {request.status === 'pending' && request.canSupersedeAppliedRequest && isAdminUser ? (
                <div className="mt-2 text-sm text-amber-900">
                  <p>Запрошенный срок уже установлен. Запрос можно снять без согласования. Для другой даты нужен новый запрос.</p>
                  <button
                    type="button"
                    disabled={deadlineRequestSaving}
                    onClick={() => void retireAppliedDeadline(request)}
                    className="mt-2 rounded-lg bg-slate-800 px-3 py-2 font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
                  >
                    Снять запрос без изменения срока
                  </button>
                </div>
              ) : request.status === 'pending' && request.requiresIndependentReviewer && !request.reviewerUserId ? (
                <p className="mt-2 text-sm text-amber-900">{DEADLINE_REVIEWER_UNAVAILABLE_HINT}</p>
              ) : state?.task && isStaleDeadlineRequest(state.task, request, taskSettings.restrictExecutorDeadlineChanges) ? (
                <p className="mt-2 text-sm text-amber-900">Срок уже изменился. Согласующий должен отклонить прежний запрос, прежде чем можно будет отправить новый.</p>
              ) : null}
              {state?.task && canReviewDeadlineRequest(state.task, request, currentUserId, isAdminUser, taskSettings.restrictExecutorDeadlineChanges) ? (
                  <button
                    type="button"
                    onClick={() => onReviewDeadlineChange(state.task!, request)}
                    className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-amber-700"
                  >
                    <TimerReset className="h-4 w-4" />
                    Рассмотреть запрос: согласовать или отказать
                  </button>
                ) : null}
              {request.decisionComment ? (
                <div className="mt-2 rounded-md bg-slate-50 px-2 py-2 text-sm leading-5 text-slate-700">
                  <span className="font-semibold">Решение:</span> {request.decisionComment}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  ) : null;

  const pendingFilesPanel = pendingFiles.length > 0 ? (
    <div className="space-y-2" data-testid="task-pending-files">
      {pendingFiles.map((file, index) => (
        <div key={`${file.name}-${file.size}-${file.lastModified}-${index}`} className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm">
          <FileText className="h-4 w-4 shrink-0 text-indigo-600" />
          <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{file.name}</span>
          <span className="shrink-0 text-xs text-slate-500">{formatFileSize(file.size)}</span>
          <button
            type="button"
            onClick={() => setPendingFiles((previous) => previous.filter((_, fileIndex) => fileIndex !== index))}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-white hover:text-rose-600"
            aria-label={`Убрать файл ${file.name}`}
            title="Убрать файл"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <p className="text-xs leading-5 text-indigo-700">Файлы загрузятся автоматически после создания задачи.</p>
    </div>
  ) : null;

  const scheduleHint = schedule.message && !scheduleOpen ? (
    <div role="status" className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900">
      {schedule.message}{' '}
      <button type="button" className="font-semibold underline" onClick={() => setScheduleOpen(true)}>Посмотреть неделю</button>
    </div>
  ) : null;
  const weekScheduleDialog = (
    <TaskWeekScheduleDialog
      open={scheduleOpen}
      calendarView={calendarView}
      selectedDueAt={form.dueAt}
      plannedDurationMinutes={durationMinutes}
      assigneeUserId={form.assigneeUserId}
      assigneeName={selectedAssignee?.name || form.assigneeName}
      assigneeConflictKeys={scheduleAssignees}
      currentTaskId={taskId}
      taskTitle={form.title}
      readOnly={isReadOnly || directDeadlineBlocked}
      onClose={() => setScheduleOpen(false)}
      onApply={(dueAt, durationMinutes) => {
        if (isReadOnly || directDeadlineBlocked) return;
        setForm((previous) => ({ ...previous, dueAt, plannedDurationMinutes: durationMinutes }));
        setScheduleOpen(false);
      }}
    />
  );

  const courtTaskHint = state?.task?.type === 'courtHearing' && state.task.tags.includes('case-deadline') ? (
    state.task.tags.some(tag => tag.startsWith('case-deadline:attendance-')) ? (
      <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900" data-testid="court-attendance-hint">
        Это задача на само заседание. Готовность документов отмечается в отдельной задаче подготовки.
      </div>
    ) : (
      <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900" data-testid="court-preparation-hint">
        {state.task.status === 'done'
          ? 'Подготовка по этой задаче завершена. Если заседание перенесли, проверьте новую задачу подготовки.'
          : 'Проверьте документы к заседанию и завершите эту задачу: тогда в напоминании появится отметка «Документы подготовлены».'}
      </div>
    )
  ) : null;

  const refreshPublishedUploads = async (signal: AbortSignal) => {
    if (!taskId) return;
    const authority = fileListAuthority.current;
    const revision = authority.revision;
    const applyHistory = startHistoryRead();
    const [nextFiles, nextComments] = await Promise.all([apiService.getTaskJournalFiles(taskId), apiService.getTaskJournalComments(taskId)]);
    if (!signal.aborted && fileListAuthority.current === authority) {
      if (revision !== authority.revision) {
        setFilesReload((value) => value + 1);
        return;
      }
      authority.revision += 1;
      setFiles(nextFiles);
      applyHistory(nextComments);
      // The durable result notification owns the toast; this refresh must not duplicate it.
    }
  };

  const quickTaskActions = state?.task ? (
    <>
      {!isReadOnly && canDuplicateTask ? (
        <button type="button" onClick={() => void handleDuplicateTask()}
          className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
          title="Создать отдельную копию задачи" aria-label="Быстро дублировать задачу">
          <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Копия</span>
        </button>
      ) : null}
      {canCancelTask ? (
        <button type="button" onClick={() => void handleCancelTask()} disabled={taskSaving}
          className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-60"
          title="Оставить задачу в журнале со статусом «Отменена»" aria-label="Быстро отменить задачу">
          <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Отменить</span>
        </button>
      ) : null}
    </>
  ) : null;

  const reminderFields = (
    <div role="group" aria-label="Напоминания" className="grid gap-2 sm:grid-cols-2">
      {REMINDER_OPTIONS.map(option => (
        <label key={option.value} className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1.5 text-sm text-slate-700">
          <SystemCheckbox type="checkbox" checked={form.reminders?.includes(option.value) ?? false} disabled={isReadOnly}
            onChange={() => toggleArray('reminders', option.value)} />
          {option.label}
        </label>
      ))}
    </div>
  );

  if (isModernChrome) {
    const TypeIcon = typeOption.icon;
    const titleText = isReadOnly
      ? 'Просмотр задачи'
      : state?.mode === 'edit'
        ? 'Редактировать задачу'
        : 'Новая задача';

    return (
      <div className={shellClassName} data-testid="task-modern-card-window"
        data-unsaved={Boolean(commentText.trim() || commentSaving)}>
        {weekScheduleDialog}
        <div className={panelClassName}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-500">
              <span className="truncate font-semibold text-slate-700">{form.objectName || 'Выберите проект'}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
              <span className="truncate">{selectedCaseTitle || 'Без дела'}</span>
              {state?.task ? (
                <>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
                  <span className="shrink-0">#{state.task.id}</span>
                </>
              ) : null}
            </div>
            <div className="relative flex min-w-0 flex-wrap items-center justify-end gap-1">
              {state?.task
                && (state.task.status === 'new' || state.task.status === 'waiting' || state.task.status === 'revision') ? (
                <button
                  type="button"
                  onClick={() => void saveWithStatus('inProgress')}
                  disabled={isReadOnly && !canPostComment}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-50 px-3 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Play className="h-4 w-4" />
                  {state.task.status === 'revision' ? 'Продолжить работу' : 'Принять в работу'}
                </button>
              ) : null}
              {deadlineRequestAction}
              {quickTaskActions}
              {isLockedViewWithEditAccess ? (
                <button
                  type="button"
                  onClick={onEnableEdit}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                  title="Редактировать задачу"
                  aria-label="Редактировать задачу"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              ) : (
                <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100" title="Просмотр" aria-label="Просмотр">
                  <Eye className="h-4 w-4" />
                </button>
              )}
              <div ref={reminderPanelRef} onKeyDown={event => {
                if (event.key !== 'Escape' || !remindersOpen) return;
                event.stopPropagation();
                setRemindersOpen(false);
                event.currentTarget.querySelector('button')?.focus();
              }}>
                <button type="button" title="Напоминание" aria-label="Напоминание" aria-expanded={remindersOpen}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-amber-600 transition hover:bg-amber-50 aria-expanded:bg-amber-50"
                  onClick={() => {
                    setActionMenuOpen(false);
                    setRecurrencePanelOpen(false);
                    setRemindersOpen(open => !open);
                  }}>
                  <Bell className="h-4 w-4" />
                </button>
                {remindersOpen && (
                  <div className="absolute right-0 top-full z-40 mt-1 max-h-[65dvh] w-[min(400px,calc(100vw-48px))] overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 text-left shadow-xl">
                    <div className="mb-2 text-sm font-semibold text-slate-700">Напоминания</div>
                    {reminderFields}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setActionMenuOpen(false);
                  setRemindersOpen(false);
                  setRecurrencePanelOpen((open) => !open);
                }}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition ${form.recurrenceEnabled ? 'bg-amber-50 text-amber-700' : 'text-slate-500 hover:bg-amber-50 hover:text-amber-700'}`}
                title="Повторение задачи"
                aria-label="Повторение задачи"
                aria-expanded={recurrencePanelOpen}
              >
                <Repeat2 className="h-4 w-4" />
              </button>
              {recurrencePanelOpen ? (
                <div className="absolute right-0 top-11 z-40 w-[min(360px,calc(100vw-24px))] rounded-xl border border-amber-200 bg-white p-4 text-left shadow-2xl">
                  <TaskRecurrenceEditor
                    form={form}
                    disabled={isReadOnly}
                    onChange={(patch) => setForm((previous) => ({ ...previous, ...patch }))}
                  />
                </div>
              ) : null}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setRecurrencePanelOpen(false);
                    setRemindersOpen(false);
                    setActionMenuOpen((open) => !open);
                  }}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100"
                  title="Еще"
                  aria-label="Еще"
                  aria-expanded={actionMenuOpen}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
                {actionMenuOpen ? (
                  <div className="absolute right-0 z-30 mt-2 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-sm shadow-xl" data-testid="task-modern-actions-menu">
                    <div className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Представление карточки</div>
                    <button
                      type="button"
                      onClick={() => selectCardLayoutMode('expanded')}
                      aria-pressed={cardLayoutMode === 'expanded'}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-slate-700 transition hover:bg-slate-50"
                    >
                      <LayoutGrid className="h-4 w-4 shrink-0 text-slate-500" />
                      <span className="flex-1 font-medium">Расширенный вид</span>
                      {cardLayoutMode === 'expanded' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => selectCardLayoutMode('compact')}
                      aria-pressed={cardLayoutMode === 'compact'}
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-slate-700 transition hover:bg-slate-50"
                    >
                      <ListFilter className="h-4 w-4 shrink-0 text-slate-500" />
                      <span className="flex-1 font-medium">Компактный вид</span>
                      {cardLayoutMode === 'compact' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : null}
                    </button>
                    {state?.task && ((!isReadOnly && canDuplicateTask) || canCancelTask || canDeleteTask) ? <div className="my-1 border-t border-slate-100" /> : null}
                    {state?.task && !isReadOnly && canDuplicateTask ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActionMenuOpen(false);
                          void handleDuplicateTask();
                        }}
                        className="flex w-full items-start gap-3 px-3 py-2 text-left text-slate-700 transition hover:bg-blue-50 hover:text-blue-700"
                        title="Создать отдельную копию задачи"
                        aria-label="Дублировать задачу"
                      >
                        <Copy className="mt-0.5 h-4 w-4 shrink-0" data-testid="task-duplicate-icon" />
                        <span>
                          <span className="block font-medium">Дублировать задачу</span>
                          <span className="block text-xs text-slate-500">Создать новую задачу с основными данными</span>
                        </span>
                      </button>
                    ) : null}
                    {canCancelTask ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActionMenuOpen(false);
                          void handleCancelTask();
                        }}
                        className="flex w-full items-start gap-3 px-3 py-2 text-left text-slate-700 transition hover:bg-rose-50 hover:text-rose-700"
                        title="Оставить в журнале со статусом «Отменена»"
                        aria-label="Отменить задачу"
                      >
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0" data-testid="task-cancel-icon" />
                        <span>
                          <span className="block font-medium">Отменить задачу</span>
                          <span className="block text-xs text-slate-500">Оставить в журнале со статусом «Отменена»</span>
                        </span>
                      </button>
                    ) : null}
                    {state?.task && canDeleteTask ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActionMenuOpen(false);
                          void handleDeleteTask();
                        }}
                        className="flex w-full items-start gap-3 px-3 py-2.5 text-left text-rose-600 transition hover:bg-rose-50"
                        title="Удалить задачу безвозвратно"
                      >
                        <Trash2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          <span className="block font-semibold">Удалить задачу</span>
                          <span className="mt-0.5 block text-xs font-normal text-rose-400">Безвозвратно удалить запись из журнала</span>
                        </span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {!isPage ? (
                <button type="button" onClick={onClose} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" aria-label="Закрыть">
                  <X className="h-5 w-5" />
                </button>
              ) : (
                <button type="button" onClick={onClose} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                  <ArrowLeft className="h-4 w-4" />
                  К журналу
                </button>
              )}
            </div>
          </div>

          <div
            className={`${isPage ? 'grid' : 'grid min-h-0 overflow-y-auto'} ${cardLayoutMode === 'compact'
              ? 'gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_320px]'
              : 'gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_minmax(420px,1fr)]'}`}
            data-testid="task-modern-layout"
            data-layout-mode={cardLayoutMode}
          >
            <main className="min-w-0 space-y-4">
              <section className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                    <ClipboardList className="h-3.5 w-3.5" />
                    {titleText}
                  </span>
                  <span className="inline-flex items-center gap-2 rounded-full bg-orange-50 px-3 py-1 text-xs font-semibold text-orange-700">
                    <span className="h-2 w-2 rounded-full bg-orange-500" />
                    {statusOption.label}
                  </span>
                  {form.recurrenceEnabled && <TaskRecurrenceBadge />}
                  {state?.task ? <TaskBillingBadge task={state.task} /> : form.clientBillingClassification ? (
                    <TaskStickerBadge
                      stickerKey={form.clientBillingClassification === 'billable'
                        ? form.billingMode === 'Fixed' ? 'billing.fixed' : 'billing.unbilled'
                        : form.clientId || form.legalEntityId
                          ? 'billing.unpaid'
                          : 'billing.internal'}
                      icon={<WalletCards className="h-3.5 w-3.5 shrink-0" />}
                    />
                  ) : null}
                  {state?.task && canSwitchToEdit ? (
                    <button type="button" onClick={() => setBillingEditOpen(true)} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50">Учёт и счёт</button>
                  ) : null}
                </div>
                <h2 className="sr-only">{titleText}</h2>
                <div className="grid min-w-0">
                  <span aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] border-b border-transparent py-2 text-2xl font-semibold">{form.title || 'Введите название задачи'} </span>
                  <textarea
                    ref={(node) => { titleInputRef.current = node; }}
                    value={form.title}
                    onChange={(event) => update('title', event.target.value.replace(/[\r\n]/g, ''))}
                    onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }}
                    disabled={isReadOnly}
                    rows={1}
                    data-testid="task-title-input"
                    data-task-editor="true"
                    className="col-start-1 row-start-1 h-full w-full min-w-0 resize-none overflow-hidden border-0 border-b border-slate-200 bg-transparent px-0 py-2 text-2xl font-semibold text-slate-950 outline-none transition placeholder:text-slate-300 focus:border-blue-400 focus:ring-0"
                    placeholder="Введите название задачи"
                  />
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <ListFilter className="h-4 w-4" />
                  Описание задачи
                </div>
                <textarea
                  value={form.description}
                  onChange={(event) => update('description', event.target.value)}
                  disabled={isReadOnly}
                  data-testid="task-description-field"
                  className="min-h-[126px] w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-500"
                  rows={5}
                  placeholder="Добавить описание"
                />
              </section>

              {courtTaskHint}

              <section className={`rounded-xl border p-3 ${canEditResult ? 'border-emerald-200 bg-emerald-50/50' : 'border-dashed border-slate-200 bg-slate-50'}`}>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                    <CheckCircle2 className={`h-4 w-4 ${canEditResult ? 'text-emerald-600' : 'text-slate-400'}`} />
                    Результат
                  </div>
                  {!canEditResult ? (
                    <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-500 ring-1 ring-slate-200">
                      {form.status === 'done' ? 'Нет прав на изменение' : 'Доступен при завершении'}
                    </span>
                  ) : null}
                </div>
                <textarea
                  value={form.result}
                  onChange={(event) => update('result', event.target.value)}
                  disabled={!canEditResult || taskSaving}
                  data-testid="task-result-field"
                  className="min-h-[92px] w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                  rows={4}
                  placeholder={canEditResult ? TASK_COMPLETION_RESULT_HINT : 'Результат появится при завершении задачи'}
                />
                {revisionResultHint}
                {resultCorrectionButton}
                {resultError ? <p className="mt-2 text-xs font-semibold text-rose-600">{resultError}</p> : null}
              </section>

              {deadlineChangeRequestsSection}

              {taskId && canUploadFiles ? <TaskUploadStatusPanel key={taskId} taskId={taskId} revision={uploadStatusRevision + externalUploadStatusRevision} onPublished={refreshPublishedUploads} /> : null}

              <section className="rounded-xl border border-blue-200 bg-white shadow-sm">
                <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-3 py-2 text-sm" role="tablist" aria-label="Материалы задачи">
                  <button type="button" role="tab" aria-selected={activeDetailsTab === 'comments'} onClick={() => setActiveDetailsTab('comments')} className={`rounded-lg px-3 py-1.5 font-semibold transition ${activeDetailsTab === 'comments' ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>
                    Комментарии {userComments.length}
                  </button>
                  {taskId ? (
                    <button type="button" role="tab" aria-selected={activeDetailsTab === 'chat'} onClick={() => setActiveDetailsTab('chat')} className={`rounded-lg px-3 py-1.5 font-semibold transition ${activeDetailsTab === 'chat' ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>
                      Чат
                    </button>
                  ) : null}
                  <button type="button" role="tab" aria-selected={activeDetailsTab === 'files'} onClick={() => setActiveDetailsTab('files')} className={`rounded-lg px-3 py-1.5 font-semibold transition ${activeDetailsTab === 'files' ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>
                    Файлы {fileGroups.length}
                  </button>
                  <button type="button" role="tab" aria-selected={activeDetailsTab === 'timer'} onClick={() => setActiveDetailsTab('timer')} className={`rounded-lg px-3 py-1.5 font-semibold transition ${activeDetailsTab === 'timer' ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>
                    Таймер
                  </button>
                  <button type="button" role="tab" aria-selected={activeDetailsTab === 'activity'} onClick={() => setActiveDetailsTab('activity')} className={`rounded-lg px-3 py-1.5 font-semibold transition ${activeDetailsTab === 'activity' ? 'bg-blue-50 text-blue-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>
                    Активность {activityComments.length}
                  </button>
                </div>
                <div className="min-h-[220px] space-y-3 p-3" role="tabpanel">
                  {activeDetailsTab === 'chat' && taskId ? (
                    <div ref={initialChatPanel}><TaskChatPanel taskId={taskId} initialMessageId={initialChatMessageId}
                      onOpenTask={(linkedTaskId) => window.location.assign(`/tasks/${linkedTaskId}`)} /></div>
                  ) : null}
                  {activeDetailsTab === 'comments' && calendarComments.panel}
                  {activeDetailsTab === 'comments' && (taskId && commentsLoading && !userComments.length ? (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Загружаем комментарии...</div>
                  ) : userComments.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-blue-200 bg-blue-50/50 px-4 py-5 text-sm text-slate-500">
                      {taskId
                        ? 'Комментариев пока нет. Системные изменения находятся во вкладке «Активность».'
                        : 'Напишите первый комментарий — он сохранится вместе с новой задачей.'}
                    </div>
                  ) : (
                    <div className="max-h-[260px] space-y-2 overflow-y-auto pr-1">
                      {userComments.map((comment) => (
                        <article key={comment.id} className="ml-auto max-w-[82%] rounded-2xl bg-blue-500 px-3 py-2 text-sm text-white shadow-sm">
                          <div className="font-semibold">{comment.authorName}</div>
                          <div className="mt-1 whitespace-pre-wrap">{comment.text}</div>
                          <div className="mt-1 text-[11px] text-blue-100">{formatDateTime(comment.createdAt)}</div>
                          {comment.isExternalCalendarVisible && <div className="mt-1 text-xs">Разрешён показ в календаре</div>}
                          {calendarComments.revokeButton(comment)}
                        </article>
                      ))}
                    </div>
                  ))}
                  {activeDetailsTab === 'comments' && (canPostComment || canPrepareCreationMaterials) ? (
                    <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-2">
                      <div className="flex items-end gap-2">
                        <button type="button" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white" title="Упомянуть" aria-label="Упомянуть">
                          @
                        </button>
                        <textarea
                          ref={commentInputRef}
                          value={commentText}
                          disabled={firstCommentLocked}
                          onChange={(event) => setCommentText(event.target.value)}
                          className="min-h-[40px] flex-1 resize-none border-0 bg-transparent px-2 py-2 text-sm outline-none placeholder:text-slate-400 focus:ring-0"
                          rows={1}
                          maxLength={4000}
                          placeholder="Напишите комментарий..."
                        />
                        {canUploadFiles ? (
                          <button type="button" onClick={() => newFileInputRef.current?.click()} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white" title="Прикрепить файл" aria-label="Прикрепить файл">
                            <UploadCloud className="h-4 w-4" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={handleAddComment}
                          disabled={commentSaving || !commentText.trim()}
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-500 text-white transition hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-60"
                          aria-label="Отправить комментарий"
                        >
                          {commentSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        </button>
                      </div>
                      <div className="mt-2 px-2">
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                          <input
                            type="checkbox"
                            checked={commentExternalCalendarVisible}
                            aria-describedby={calendarCommentHelpId}
                            disabled={firstCommentLocked}
                            onChange={(event) => setCommentExternalCalendarVisible(event.target.checked)}
                            className="form-checkbox"
                          />
                          Показать комментарий во внешнем календаре
                        </label>
                        <p id={calendarCommentHelpId} className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">{EXTERNAL_CALENDAR_COMMENT_HELP}</p>
                      </div>
                    </div>
                  ) : null}
                  {activeDetailsTab === 'files' ? (
                    !taskId ? (
                      <div className="space-y-3">
                        <div className="flex justify-end">
                          <button type="button" onClick={() => newFileInputRef.current?.click()} className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100">
                            <Plus className="h-4 w-4" />Добавить файл
                          </button>
                        </div>
                        {pendingFilesPanel ?? (
                          <div className="rounded-lg border border-dashed border-indigo-200 bg-indigo-50/40 px-4 py-6 text-sm text-slate-500">Выберите файлы — они загрузятся после создания задачи.</div>
                        )}
                      </div>
                    ) : filesLoading ? (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Загружаем файлы...</div>
                    ) : (
                      <>
                        <div className="flex justify-end">
                          {canUploadFiles ? (
                            <button type="button" onClick={() => newFileInputRef.current?.click()} disabled={uploadingDocumentKey !== null} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50">
                              <Plus className="h-4 w-4" />{uploadingDocumentKey === '__new' ? 'Загружаем...' : 'Добавить файл'}
                            </button>
                          ) : null}
                        </div>
                        {fileGroups.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Файлов пока нет.</div>
                        ) : (
                          <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                            {fileGroups.map((group) => (
                              <article key={group.documentKey} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                                <div className="flex items-center gap-3">
                                  <FileText className="h-5 w-5 shrink-0 text-indigo-600" />
                                  <div className="min-w-0 flex-1">
                                    <div className="truncate text-sm font-semibold text-slate-800">{group.latest.originalFileName}</div>
                                    <div className="text-xs text-slate-500">
                                      {group.versions.length} {group.versions.length === 1 ? 'версия' : 'версии'} · {formatFileSize(group.latest.sizeBytes)}
                                      {group.latest.clientCaseDocumentId ? ` · Документ дела #${group.latest.clientCaseDocumentId}` : ''}
                                    </div>
                                  </div>
                                  <input
                                    ref={(node) => {
                                      versionInputRefs.current[group.documentKey] = node;
                                    }}
                                    type="file"
                                    className="hidden"
                                    onChange={(event) => {
                                      void handleUploadFile(event.currentTarget.files, group.documentKey);
                                      event.currentTarget.value = '';
                                    }}
                                  />
                                  {canUploadFiles ? (
                                    <button
                                      type="button"
                                      onClick={() => versionInputRefs.current[group.documentKey]?.click()}
                                      disabled={uploadingDocumentKey !== null}
                                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200 transition hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                                      title="Загрузить новую версию"
                                      aria-label={`Загрузить новую версию ${group.latest.originalFileName}`}
                                    >
                                      <Plus className="h-4 w-4" />
                                    </button>
                                  ) : null}
                                  <button type="button" onClick={() => void handleDownloadFile(group.latest)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white text-blue-600 ring-1 ring-slate-200" title="Скачать" aria-label="Скачать файл"><Download className="h-4 w-4" /></button>
                                </div>
                              </article>
                            ))}
                          </div>
                        )}
                      </>
                    )
                  ) : null}
                  {activeDetailsTab === 'timer' ? (
                    <div className="space-y-3">
                    {taskId && currentUserId ? <TaskTimerPanel key={`${currentUserId}:${taskId}:${canPostComment}`} taskId={taskId} userId={currentUserId} canStart={canPostComment} timeZoneId={userTimeZoneId} /> : <p className="text-sm text-slate-500">Учёт фактического времени доступен после сохранения задачи.</p>}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                        <div className="flex items-center gap-2 text-sm font-semibold text-amber-900"><TimerReset className="h-4 w-4" />Плановая длительность</div>
                        <div className="mt-2 text-2xl font-bold text-amber-950">{formatDuration(durationMinutes)}</div>
                        <p className="mt-1 text-xs leading-5 text-amber-800">Используется календарём и расчётом нагрузки исполнителя.</p>
                      </div>
                      <label className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-700">
                        Длительность, минут
                        <input type="number" min={15} max={Math.max(MAX_TASK_DURATION_MINUTES, durationMinutes)} step={durationMinutes % 15 ? 1 : 15} value={durationMinutes} onChange={(event) => update('plannedDurationMinutes', Number(event.target.value))} disabled={isReadOnly || directDeadlineBlocked} className="mt-2 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 outline-none focus:border-blue-400 disabled:bg-slate-100" />
                      </label>
                    </div>
                    </div>
                  ) : null}
                  {activeDetailsTab === 'activity' ? (
                    !taskId ? (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-sm text-slate-500">История изменений появится после сохранения задачи.</div>
                    ) : commentsLoading ? (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Загружаем активность...</div>
                    ) : activityComments.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Изменений пока нет.</div>
                    ) : (
                      <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1">
                        {activityComments.map((comment) => (
                          <article key={comment.id} className="rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-600">
                            <div className="font-semibold">{comment.authorName}</div>
                            <div className="mt-1 whitespace-pre-wrap">{comment.text}</div>
                            <div className="mt-1 text-[11px] text-slate-400">{formatDateTime(comment.createdAt)}</div>
                          </article>
                        ))}
                      </div>
                    )
                  ) : null}
                </div>
              </section>

              <input
                ref={newFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  void handleUploadFile(event.currentTarget.files);
                  event.currentTarget.value = '';
                }}
              />
            </main>

            <aside className={`${cardLayoutMode === 'compact' ? 'space-y-2' : 'space-y-3'} xl:sticky xl:top-0 xl:self-start`}>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <SystemSelect
                  value={form.status}
                  onChange={(event) => update('status', event.target.value as TaskJournalStatus)}
                  disabled={isReadOnly}
                  data-testid="task-editor-status-select"
                  className="h-11 rounded-xl border border-orange-300 bg-white px-3 text-sm font-semibold text-slate-700 outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100 disabled:bg-slate-50"
                >
                  {taskWorkflowStatusOptions(state?.task?.status, draftRequiresApproval, false, canUseWorkflowAction).map((option) =>
                    <option key={option.value} value={option.value}>{option.label}</option>)}
                </SystemSelect>
                {canUseWorkflowAction || isAwaitingApproval ? (
                  <button
                    type="button"
                    onClick={() => void handleCompletionAction()}
                    disabled={approvalCompletionDisabled}
                    className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-emerald-50 px-3 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                    title={completionButtonLabel}
                    aria-label={completionButtonLabel}
                  >
                    <CheckCircle2 className="h-5 w-5" />
                    <span>{compactCompletionButtonLabel}</span>
                  </button>
                ) : <span aria-hidden="true" />}
              </div>
              {canChooseApprovalSubmission ? (
                <button
                  type="button"
                  onClick={() => void saveWithStatus('onApproval')}
                  className="inline-flex w-full items-center justify-center rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-sm font-semibold text-violet-700 transition hover:border-violet-300 hover:bg-violet-100"
                >
                  Отправить на согласование
                </button>
              ) : null}
              {routeNotice}
              {executorWorkflowHint}
              <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-2">
                <ModernTaskQuickField icon={<UsersRound className="h-4 w-4" />} label="Исполнители">
                  {renderAssigneeControl(true)}
                </ModernTaskQuickField>
                {state?.task ? (
                  <ModernTaskQuickField icon={<Pencil className="h-4 w-4" />} label="Постановщик">
                    <SystemSelect
                      value={form.authorUserId ?? ''}
                      onChange={(event) => setTaskAuthor(event.target.value)}
                      disabled={isReadOnly || !isAdminUser || !assigneesAllowed || assigneesLoading || Boolean(assigneesError)}
                      data-testid="task-author-select"
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white disabled:text-slate-500"
                    >
                      {form.authorUserId && !selectedTaskAuthor ? (
                        <option value={form.authorUserId}>{taskAuthorLabel}</option>
                      ) : null}
                      {assignees.map((assignee) => (
                        <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
                      ))}
                    </SystemSelect>
                  </ModernTaskQuickField>
                ) : null}
                <div className="grid grid-cols-2 items-start gap-3 rounded-xl bg-slate-50 p-2.5" data-testid="task-schedule-fields-row">
                  <ModernTaskQuickField icon={<CalendarClock className="h-4 w-4" />} label="Дата" embedded>
                    <SystemDateInput
                      type="datetime-local"
                      value={form.dueAt}
                      onChange={(event) => update('dueAt', event.target.value)}
                      disabled={isReadOnly || directDeadlineBlocked}
                      data-testid="task-due-at-input"
                      displayClassName="text-center"
                      showInlineClear={false}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white"
                    />
                    {deadlineRestrictionHint}
                  </ModernTaskQuickField>
                  <ModernTaskQuickField icon={<Clock3 className="h-4 w-4" />} label="Длительность" embedded>
                    <SystemSelect
                      data-testid="task-duration-input"
                      value={durationMinutes}
                      onChange={(event) => update('plannedDurationMinutes', Number(event.target.value))}
                      disabled={isReadOnly || directDeadlineBlocked}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-center text-sm outline-none focus:border-blue-400 focus:bg-white"
                    >
                      {taskDurationOptions(durationMinutes, originalScheduleTask).map((minutes) => (
                        <option key={minutes} value={minutes}>{formatDuration(minutes)}</option>
                      ))}
                    </SystemSelect>
                  </ModernTaskQuickField>
                </div>
                <button
                  type="button"
                  onClick={() => setScheduleOpen(true)}
                  disabled={isReadOnly || directDeadlineBlocked}
                  data-testid="task-week-schedule-toggle"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:border-blue-300 hover:bg-blue-100"
                  title="Открыть недельное расписание и выбрать свободное время"
                >
                  <CalendarClock className="h-4 w-4" />
                  Расписание на неделю
                </button>
                {scheduleHint}
                <div className="grid grid-cols-2 items-start gap-3 rounded-xl bg-slate-50 p-2.5" data-testid="task-classification-fields-row">
                  <ModernTaskQuickField icon={<TypeIcon className="h-4 w-4" />} label="Тип задачи" embedded>
                    <SystemSelect value={form.type} onChange={(event) => update('type', event.target.value as TaskJournalType)} disabled={isReadOnly} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white">
                      {TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </SystemSelect>
                  </ModernTaskQuickField>
                  <ModernTaskQuickField icon={<Scale className="h-4 w-4" />} label="Приоритет" embedded>
                    <SystemSelect value={form.priority} onChange={(event) => update('priority', event.target.value as TaskJournalPriority)} disabled={isReadOnly} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white">
                      {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </SystemSelect>
                  </ModernTaskQuickField>
                </div>
                <ModernTaskQuickField icon={<WalletCards className="h-4 w-4" />} label="Оплата исполнителю">
                  <label className="flex items-start gap-2 rounded-lg border border-emerald-100 bg-emerald-50/70 px-2 py-2 text-sm text-slate-700">
                    <SystemCheckbox
                      type="checkbox"
                      checked={Boolean(form.contractorPaymentEnabled)}
                      disabled={isReadOnly || !canUseContractorPayment}
                      onChange={(event) => update('contractorPaymentEnabled', event.target.checked)}
                      data-testid="task-contractor-payment-checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-50"
                    />
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-800">
                        {form.contractorPaymentEnabled ? 'Оплата включена' : 'Указать оплату'}
                      </span>
                      <span className="mt-1 block text-xs leading-5 text-slate-500">
                        {canUseContractorPayment
                          ? 'После сохранения будет подготовлен расходный платеж.'
                          : 'Доступно для исполнителя с признаком привлеченного.'}
                      </span>
                    </span>
                  </label>
                  {form.contractorPaymentEnabled ? (
                    <div className="mt-2 space-y-2">
                      <label className="block text-xs font-medium text-slate-600">
                        Сумма
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={form.contractorPaymentAmount ?? ''}
                          onChange={(event) => update('contractorPaymentAmount', event.target.value ? Number(event.target.value) : null)}
                          disabled={isReadOnly}
                          data-testid="task-contractor-payment-amount"
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 disabled:bg-slate-50"
                        />
                      </label>
                      <label className="block text-xs font-medium text-slate-600">
                        Точная дата оплаты
                        <SystemDateInput
                          type="date"
                          value={form.contractorPaymentDueDate ? String(form.contractorPaymentDueDate).split('T')[0] : ''}
                          onChange={(event) => update('contractorPaymentDueDate', event.target.value || null)}
                          disabled={isReadOnly}
                          data-testid="task-contractor-payment-date"
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 disabled:bg-slate-50"
                        />
                      </label>
                      <label className="flex items-center gap-2 rounded-lg border border-emerald-100 bg-white px-2 py-2 text-xs font-medium text-slate-700">
                        <SystemCheckbox
                          type="checkbox"
                          checked={Boolean(form.contractorPaymentOnResult)}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setForm((prev) => ({
                              ...prev,
                              contractorPaymentOnResult: checked,
                              contractorPaymentResultDelayDays: checked
                                ? prev.contractorPaymentResultDelayDays ?? 5
                                : null,
                            }));
                          }}
                          disabled={isReadOnly}
                          data-testid="task-contractor-payment-on-result"
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                        />
                        Оплата по результату
                      </label>
                      {form.contractorPaymentOnResult ? (
                        <label className="block text-xs font-medium text-slate-600">
                          Через дней после результата
                          <input
                            type="number"
                            min="0"
                            max="365"
                            step="1"
                            value={form.contractorPaymentResultDelayDays ?? ''}
                            onChange={(event) => update('contractorPaymentResultDelayDays', event.target.value === '' ? null : Number(event.target.value))}
                            disabled={isReadOnly}
                            data-testid="task-contractor-payment-result-delay-days"
                            className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 disabled:bg-slate-50"
                          />
                        </label>
                      ) : null}
                      {form.contractorPaymentOnResult && form.contractorPaymentDueDate ? (
                        <div className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-2 text-xs leading-5 text-rose-700">
                          Заполните только один вариант: точную дату оплаты или оплату по результату.
                        </div>
                      ) : form.contractorPaymentOnResult ? (
                        <div className="rounded-lg border border-emerald-100 bg-white px-2 py-2 text-xs leading-5 text-slate-600">
                          Платеж появится после принятия работы и завершения задачи.
                        </div>
                      ) : null}
                      {form.contractorPaymentId ? (
                        <div className="rounded-lg border border-emerald-100 bg-white px-2 py-2 text-xs leading-5 text-slate-600">
                          Платеж #{form.contractorPaymentId}
                          {form.contractorPaymentStatus ? ` · ${form.contractorPaymentStatus}` : ''}
                          {form.contractorPaymentAmount ? ` · ${formatCurrencySmart(Number(form.contractorPaymentAmount)).full}` : ''}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </ModernTaskQuickField>
                <ModernTaskQuickField icon={<FileText className="h-4 w-4" />} label="Файлы">
                  <button
                    type="button"
                    onClick={() => newFileInputRef.current?.click()}
                    disabled={!canUploadFiles || uploadingDocumentKey !== null}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-indigo-300 bg-indigo-50 px-2 py-2 text-sm font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <UploadCloud className="h-4 w-4" />
                    {files.length + pendingFiles.length ? `${files.length + pendingFiles.length} файлов` : 'Добавить файл'}
                  </button>
                  {!taskId && pendingFiles.length > 0 ? <div className="mt-2">{pendingFilesPanel}</div> : null}
                </ModernTaskQuickField>
                <ModernTaskQuickField icon={<ClipboardList className="h-4 w-4" />} label="Подзадачи">
                  <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-2 py-2 text-sm text-slate-500">0/0</div>
                </ModernTaskQuickField>
              </section>

              <section className="rounded-xl border border-amber-200 bg-amber-50/30 p-3 shadow-sm">
                <div className="mb-2 text-sm font-semibold text-slate-700">Связи</div>
                <label className="mb-2 flex items-center gap-2 text-sm text-slate-600">
                  <SystemCheckbox
                    type="checkbox"
                    checked={Boolean(form.isInternal)}
                    disabled={isReadOnly}
                    onChange={(event) => handleInternalChange(event.target.checked)}
                    data-testid="task-internal-checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  Общая задача без контрагента
                </label>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <LookupSelect
                      value={selectedCounterpartyValue}
                      options={counterpartyOptions}
                      onChange={handleCounterpartyChange}
                      placeholder="Контрагент"
                      title="Выбор контрагента"
                      dictionaryLabel="Открыть справочник"
                      searchPlaceholder="Поиск"
                      emptyOptionLabel="Контрагент не выбран"
                      buttonClassName="h-10 border-amber-200 bg-white text-sm"
                      disabled={isReadOnly || form.isInternal || isCreationBillingBindingLocked}
                    />
                  </div>
                  {selectedCounterpartyValue && ((form.clientId && onOpenClient) || (form.legalEntityId && onOpenLegalEntity)) ? (
                    <a href={form.clientId ? `/clients/${form.clientId}` : `/?ppTab=legalEntities&ppLegalEntityId=${form.legalEntityId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-200 bg-white text-amber-700 transition hover:bg-amber-100" aria-label="Открыть карточку контрагента" title="Открыть карточку контрагента в новой вкладке">
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  ) : null}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <SystemSelect
                    aria-label="Дело"
                    value={form.clientCaseId ?? ''}
                    onChange={(event) => handleCaseChange(event.target.value)}
                    disabled={isReadOnly || form.isInternal || isCreationBillingBindingLocked || (!form.clientId && !form.legalEntityId) || !canViewCases || casesLoading || Boolean(casesError)}
                    className="min-w-0 flex-1 rounded-lg border border-amber-200 bg-white px-2 py-2 text-sm outline-none focus:border-amber-400 disabled:text-slate-400"
                  >
                    <option value="">Без дела</option>
                    {form.clientCaseId && !selectableClientCases.some(item => item.id === form.clientCaseId) ? <option value={form.clientCaseId}>{state?.task?.clientCaseId === form.clientCaseId && state.task.clientCaseTitle || 'Связанное дело'}</option> : null}
                    {selectableClientCases.map((clientCase) => (
                      <option key={clientCase.id} value={clientCase.id}>{clientCase.title}</option>
                    ))}
                  </SystemSelect>
                  {caseReferenceError}
                  {canViewCases && form.clientCaseId && onOpenCase ? (
                    <a href={`/cases/${form.clientCaseId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-200 bg-white text-amber-700 transition hover:bg-amber-100" aria-label="Открыть карточку дела" title="Открыть карточку дела в новой вкладке">
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  ) : null}
                  {state?.task?.salesRequestId ? (
                    <a href={`/?ppTab=requests&requestId=${state.task.salesRequestId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 shrink-0 items-center justify-center rounded-lg border border-blue-200 bg-white px-2 text-sm text-blue-700 transition hover:bg-blue-50" aria-label="Открыть заявку" title="Открыть заявку в новой вкладке">
                      Заявка №{state.task.salesRequestId}
                    </a>
                  ) : null}
                </div>
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="mb-2 text-sm font-semibold text-slate-700">Участники</div>
                <div className="grid gap-2">
                  <div
                    className="space-y-2 rounded-xl border border-violet-100 bg-violet-50/40 p-2"
                    data-testid="task-modern-approver-group"
                  >
                    <ModernParticipantRow
                      label="Согласующие"
                      count={visibleApprovers.length}
                      description="Принимают решение по задаче по очереди"
                      tone="violet"
                    />
                    {renderModernSelectedParticipantList('approver', visibleApprovers, 'task-modern-approver-list')}
                    {!isReadOnly ? (
                      <SystemSelect
                        aria-label="Добавить согласующего"
                        disabled={!assigneesAllowed || assigneesLoading || Boolean(assigneesError)}
                        value=""
                        onChange={(event) => {
                          const selected = assignees.find((assignee) => assignee.id === Number(event.target.value));
                          if (selected) addParticipant('approver', selected);
                        }}
                        className="w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-sm outline-none focus:border-violet-400"
                      >
                        <option value="">Добавить согласующего</option>
                        {getAvailableAssigneesForRole('approver').map((assignee) => (
                          <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
                        ))}
                      </SystemSelect>
                    ) : null}
                    <ModernTaskQuickField icon={<CalendarClock className="h-4 w-4" />} label="Срок согласования" embedded>
                      <SystemDateInput
                        type="datetime-local"
                        aria-label="Срок согласования"
                        value={form.approvalDueAt ?? ''}
                        onChange={(event) => update('approvalDueAt', event.target.value || null)}
                        disabled={isReadOnly}
                        data-testid="task-approval-due-at-input"
                        className="w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-sm outline-none focus:border-violet-400"
                      />
                    </ModernTaskQuickField>
                  </div>
                  <div
                    className="space-y-2 rounded-xl border border-sky-100 bg-sky-50/40 p-2"
                    data-testid="task-modern-observer-group"
                  >
                    <ModernParticipantRow
                      label="Наблюдатели"
                      count={visibleObservers.length}
                      description="Следят за задачей, но не принимают решение"
                      tone="sky"
                    />
                    {renderModernSelectedParticipantList('observer', visibleObservers, 'task-modern-observer-list')}
                    {!isReadOnly ? renderObserverPicker() : null}
                  </div>
                </div>
                {isReadOnly && canDeleteTask ? (
                  <button
                    type="button"
                    onClick={() => void handleDeleteTask()}
                    className="mt-2 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-rose-200 text-rose-600 transition hover:bg-rose-50"
                    aria-label="Удалить задачу"
                    title="Удалить задачу безвозвратно"
                  >
                    <Trash2 className="h-5 w-5" />
                  </button>
                ) : null}
              </section>

              {canShowApprovalActions ? (
                <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <div className="text-sm font-semibold text-emerald-900">Согласование</div>
                  <div className="mt-1 text-xs text-emerald-700">
                    Сейчас решение ожидается от вас.
                  </div>
                  <button
                    type="button"
                    onClick={() => shownApprovalTask && currentApprovalParticipant && onReviewApproval(shownApprovalTask, currentApprovalParticipant)}
                    data-testid="task-open-approval-decision"
                    className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm font-semibold text-violet-700 transition hover:bg-violet-50"
                  >
                    <Scale className="h-4 w-4" />
                    Открыть окно согласования
                  </button>
                  <div className="mt-3 grid gap-2">
                    <button
                      type="button"
                      onClick={() => handleApproveParticipant(currentApprovalParticipant!)}
                      className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700"
                    >
                      Согласовать
                    </button>
                    <button
                      type="button"
                      onClick={() => openRevisionReviewDialog(currentApprovalParticipant)}
                      className="rounded-lg border border-orange-200 bg-white px-3 py-2 text-sm font-semibold text-orange-700 transition hover:bg-orange-50"
                    >
                      На доработку
                    </button>
                  </div>
                </section>
              ) : null}

              <section className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-700">Метки</span>
                  <Bookmark className="h-4 w-4 text-slate-400" />
                </div>
                <input
                  value={tagText}
                  disabled={isReadOnly}
                  onChange={(event) => {
                    if (isReadOnly) return;
                    setTagText(event.target.value);
                    update('tags', unique(event.target.value.split(',')));
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-sm outline-none focus:border-blue-400 focus:bg-white"
                  placeholder="метка, еще метка"
                />
                {form.tags.length ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {form.tags.map((tag) => (
                      <span key={tag} className="rounded-md bg-emerald-100 px-2 py-1 text-xs font-semibold text-emerald-700">{tag}</span>
                    ))}
                  </div>
                ) : null}
              </section>

              <section className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-500">
                <div>Создано: {state?.task ? formatDateTime(state.task.createdAt) : 'после сохранения'}</div>
                <div className="mt-1">Создатель: {taskAuthorLabel}</div>
                <div className="mt-1 truncate">Тип: {typeOption.label}</div>
              </section>
            </aside>
          </div>

          <div className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <input
              value={changeComment}
              onChange={(event) => setChangeComment(event.target.value)}
              disabled={!taskId || isReadOnly}
              className="h-10 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none placeholder:text-slate-400 focus:border-blue-400 disabled:bg-slate-100"
              placeholder="Комментарий к изменению"
            />
            <div className="flex shrink-0 justify-end gap-2">
              <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                {isPage ? 'К журналу задач' : 'Отмена'}
              </button>
              {isLockedViewWithEditAccess ? (
                <button type="button" onClick={onEnableEdit} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800">
                  Редактировать задачу
                </button>
              ) : null}
              {!isReadOnly ? (
                <button type="button" onClick={() => void handleSaveForm()} disabled={taskSaving} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60">
                  {taskSaving ? 'Сохраняем...' : state?.task ? 'Сохранить' : 'Создать задачу'}
                </button>
              ) : null}
              {canChooseApprovalSubmission ? (
                <button type="button" onClick={() => void saveWithStatus('onApproval')} className="rounded-lg border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-700 transition hover:border-violet-300 hover:bg-violet-100">
                  Отправить на согласование
                </button>
              ) : null}
              {cardPreview?.state !== 'blocked' ? completionExceptionAction : null}
              {canUseWorkflowAction || isAwaitingApproval ? (
                <button type="button" onClick={() => void handleCompletionAction()} disabled={approvalCompletionDisabled} title={completionButtonLabel} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500">
                  {completionButtonLabel}
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {approvalChoiceDialog}
        {billingWizardDialog}
        {billingEditDialog}
        {revisionReviewDialog}
        {deadlineRequestReasonDialog}
        {approvalResultPromptDialog}
      </div>
    );
  }

  return (
    <div className={shellClassName} data-testid={isModernChrome ? 'task-modern-card-window' : 'task-legacy-card-window'}
      data-unsaved={Boolean(commentText.trim() || commentSaving)}>
      {weekScheduleDialog}
      <div className={panelClassName}>
        <div className={headerClassName}>
          <div className="min-w-0">
            {isPage ? (
              <button
                type="button"
                onClick={onClose}
                className="mb-4 inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
              >
                <ArrowLeft className="h-4 w-4" />
                Журнал задач
              </button>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-semibold text-slate-900">{isReadOnly ? 'Просмотр задачи' : state?.mode === 'edit' ? 'Редактировать задачу' : 'Новая задача'}</h2>
              {form.recurrenceEnabled && <TaskRecurrenceBadge />}
            </div>
            <p className="mt-1 text-sm text-slate-500">Заполните контрагента, исполнителя, срок и правила напоминаний.</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-start justify-end gap-2">
            {state?.task ? (
              <>
                {deadlineRequestAction}
                {quickTaskActions}
                {(state.task.status === 'new' || state.task.status === 'waiting' || state.task.status === 'revision') ? (
                  <button
                    type="button"
                    onClick={() => void saveWithStatus('inProgress')}
                    disabled={isReadOnly && !canPostComment}
                    className="inline-flex items-center justify-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {state.task.status === 'revision' ? 'Продолжить работу' : 'Принять в работу'}
                  </button>
                ) : null}
                {isLockedViewWithEditAccess ? (
                  <button
                    type="button"
                    onClick={onEnableEdit}
                    className="inline-flex items-center justify-center rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800"
                  >
                    Редактировать задачу
                  </button>
                ) : null}
                {canChooseApprovalSubmission ? (
                  <button
                    type="button"
                    onClick={() => void saveWithStatus('onApproval')}
                    className="inline-flex items-center justify-center rounded-xl border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-semibold text-violet-700 transition hover:border-violet-300 hover:bg-violet-100"
                  >
                    Отправить на согласование
                  </button>
                ) : null}
                {canUseWorkflowAction || isAwaitingApproval ? (
                  <button
                    type="button"
                    onClick={() => void handleCompletionAction()}
                    disabled={approvalCompletionDisabled}
                    title={completionButtonLabel}
                    className="inline-flex items-center justify-center rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    {completionButtonLabel}
                  </button>
                ) : null}
                {!isReadOnly ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setActionMenuOpen((open) => !open)}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
                      aria-label="Действия с задачей"
                      title="Действия с задачей"
                    >
                      <MoreHorizontal className="h-5 w-5" />
                    </button>
                    {actionMenuOpen ? (
                      <div className="absolute right-0 z-20 mt-2 w-72 overflow-hidden rounded-xl border border-slate-200 bg-white py-2 text-sm shadow-xl">
                        <button type="button" onClick={() => openQuickPanel('observer')} className="block w-full px-4 py-2 text-left text-slate-700 transition hover:bg-slate-50">
                          Добавить подписчика-наблюдателя
                        </button>
                        <button type="button" onClick={() => openQuickPanel('assignee')} className="block w-full px-4 py-2 text-left text-slate-700 transition hover:bg-slate-50">
                          Сменить исполнителя
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActionMenuOpen(false);
                            setQuickPanel(null);
                            titleInputRef.current?.focus();
                          }}
                          className="block w-full px-4 py-2 text-left text-slate-700 transition hover:bg-slate-50"
                        >
                          Редактировать
                        </button>
                        <button type="button" onClick={() => void saveWithStatus('waiting')} className="block w-full px-4 py-2 text-left text-slate-700 transition hover:bg-slate-50">
                          Поставить на паузу
                        </button>
                        <button type="button" onClick={() => void saveWithStatus('inProgress')} className="block w-full px-4 py-2 text-left text-slate-700 transition hover:bg-slate-50">
                          Вернуть в работу
                        </button>
                        {canDuplicateTask ? (
                          <button
                            type="button"
                            onClick={() => void handleDuplicateTask()}
                            className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-slate-700 transition hover:bg-slate-50"
                            title="Дублировать задачу — создать отдельную копию"
                            aria-label="Дублировать задачу"
                          >
                            <Copy className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" data-testid="task-duplicate-icon" />
                            <span>
                              <span className="block font-semibold">Дублировать задачу</span>
                              <span className="mt-0.5 block text-xs font-normal text-slate-400">Создать новую задачу с основными данными</span>
                            </span>
                          </button>
                        ) : null}
                        {canCancelTask ? (
                          <button
                            type="button"
                            onClick={() => void handleCancelTask()}
                            className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-slate-700 transition hover:bg-rose-50"
                            title="Отменить задачу — оставить в журнале со статусом «Отменена»"
                            aria-label="Отменить задачу"
                          >
                            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" data-testid="task-cancel-icon" />
                            <span>
                              <span className="block font-semibold">Отменить задачу</span>
                              <span className="mt-0.5 block text-xs font-normal text-slate-400">Оставить в журнале со статусом «Отменена»</span>
                            </span>
                          </button>
                        ) : null}
                        {canDeleteTask ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteTask()}
                            className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-rose-600 transition hover:bg-rose-50"
                            title="Удалить задачу безвозвратно"
                            aria-label="Удалить задачу"
                          >
                            <Trash2 className="mt-0.5 h-4 w-4 shrink-0" />
                            <span>
                              <span className="block font-semibold">Удалить задачу</span>
                              <span className="mt-0.5 block text-xs font-normal text-rose-400">Безвозвратно удалить запись из журнала</span>
                            </span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
            {!isPage ? (
              <button type="button" onClick={onClose} className="rounded-xl p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" aria-label="Закрыть">
                <X className="h-5 w-5" />
              </button>
            ) : null}
          </div>
        </div>

        {state?.task ? (
          <div className="flex flex-wrap items-center gap-2 px-6 pt-4">
            <TaskBillingBadge task={state.task} />
            {canSwitchToEdit ? <button type="button" onClick={() => setBillingEditOpen(true)} className="rounded-lg border border-amber-200 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50">Учёт и счёт</button> : null}
          </div>
        ) : form.clientBillingClassification ? (
          <div className={`mx-6 mt-4 rounded-xl border p-3 text-sm font-semibold ${form.clientBillingClassification === 'billable' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
            {form.clientBillingClassification === 'billable'
              ? form.billingMode === 'Fixed' ? 'Клиентская задача в рамках договора с фиксированной оплатой.' : 'Платная задача: после выполнения она останется на контроле до включения в счёт.'
              : form.clientId || form.legalEntityId
                ? 'Неоплачиваемая задача: привязана к контрагенту, но не будет учитываться при выставлении счёта.'
                : 'Внутренняя задача: не будет учитываться при выставлении счёта клиенту.'}
          </div>
        ) : null}

        <div className={bodyClassName}>
          {executorWorkflowHint ? <div className="mb-4">{executorWorkflowHint}</div> : null}
          {quickPanel === 'assignee' ? (
            <section className="mb-5 rounded-2xl border border-blue-100 bg-blue-50/70 p-4">
              <Field label="Новый исполнитель">
                <SystemSelect
                  aria-label="Новый исполнитель"
                  value={form.assigneeUserId ?? ''}
                  onChange={(event) => setPrimaryAssignee(Number(event.target.value) || null)}
                  className="form-input bg-white"
                >
                  <option value="">Без привязки к пользователю</option>
                  {assignees.map((assignee) => (
                    <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
                  ))}
                </SystemSelect>
              </Field>
            </section>
          ) : null}

          {quickPanel === 'observer' ? (
            <section className="mb-3 rounded-xl border border-blue-100 bg-blue-50/70 p-3">
              {renderObserverPicker(true)}
            </section>
          ) : null}

          <label className="mb-5 flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm text-slate-700">
            <SystemCheckbox
              type="checkbox"
              checked={Boolean(form.isInternal)}
              disabled={isReadOnly}
              onChange={(event) => handleInternalChange(event.target.checked)}
              data-testid="task-internal-checkbox"
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>
              <span className="font-semibold text-slate-900">Общая задача без контрагента</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">
                Включите только для общей задачи сотрудников. Неоплачиваемая задача клиента сохраняет выбранного контрагента и дело.
              </span>
            </span>
          </label>

          <div className="grid gap-5 lg:grid-cols-2">
            <Field label="Контрагент">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <LookupSelect
                    value={selectedCounterpartyValue}
                    options={counterpartyOptions}
                    onChange={handleCounterpartyChange}
                    placeholder="Выберите контрагента"
                    title="Выбор контрагента"
                    dictionaryLabel="Открыть справочник"
                    searchPlaceholder="Поиск по ФИО, названию, ИНН, телефону или email"
                    emptyOptionLabel="Контрагент не выбран"
                    emptyOptionDescription="Контрагент обязателен для задачи"
                    buttonClassName="h-11 border-slate-200 focus:border-blue-400"
                    noOptionsText="Контрагенты не найдены"
                    disabled={isReadOnly || form.isInternal || isCreationBillingBindingLocked}
                  />
                </div>
                {selectedCounterpartyValue && ((form.clientId && onOpenClient) || (form.legalEntityId && onOpenLegalEntity)) ? (
                  <a href={form.clientId ? `/clients/${form.clientId}` : `/?ppTab=legalEntities&ppLegalEntityId=${form.legalEntityId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700 transition hover:bg-amber-100" aria-label="Открыть карточку контрагента" title="Открыть карточку контрагента в новой вкладке">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                ) : null}
              </div>
            </Field>
            <Field label="Исполнители">
              {renderAssigneeControl()}
              {routeNotice ? <div className="mt-2">{routeNotice}</div> : null}
            </Field>
            <Field label="Постановщик">
              {state?.task && isAdminUser ? (
                <SystemSelect
                  value={form.authorUserId ?? ''}
                  onChange={(event) => setTaskAuthor(event.target.value)}
                  disabled={isReadOnly || !assigneesAllowed || assigneesLoading || Boolean(assigneesError)}
                  data-testid="task-author-select"
                  className="form-input disabled:bg-slate-50 disabled:text-slate-600"
                >
                  {form.authorUserId && !selectedTaskAuthor ? (
                    <option value={form.authorUserId}>{taskAuthorLabel}</option>
                  ) : null}
                  {assignees.map((assignee) => (
                    <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
                  ))}
                </SystemSelect>
              ) : (
                <input
                  value={taskAuthorLabel}
                  disabled
                  data-testid="task-author-display"
                  className="form-input bg-slate-50 text-slate-600"
                />
              )}
            </Field>
            <Field label="Имя основного исполнителя (если нет пользователя)">
              <input
                value={form.assigneeName}
                onChange={(event) => update('assigneeName', event.target.value)}
                disabled={isReadOnly || Boolean(form.assigneeUserId)}
                className="form-input disabled:bg-slate-50 disabled:text-slate-500"
              />
            </Field>
            <Field label="Наименование задачи">
              <div className="grid min-w-0">
                <span aria-hidden="true" className="form-input invisible col-start-1 row-start-1 !h-auto min-h-[44px] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{form.title || 'Что нужно сделать'} </span>
                <textarea
                  ref={(node) => { titleInputRef.current = node; }}
                  value={form.title}
                  onChange={(event) => update('title', event.target.value.replace(/[\r\n]/g, ''))}
                  onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }}
                  disabled={isReadOnly}
                  rows={1}
                  data-testid="task-title-input"
                  data-task-editor="true"
                  className="form-input col-start-1 row-start-1 !h-full min-w-0 resize-none overflow-hidden"
                  placeholder="Что нужно сделать"
                />
              </div>
            </Field>
            <Field label="Дело">
              <div className="flex items-center gap-2">
                <SystemSelect
                  aria-label="Дело"
                  value={form.clientCaseId ?? ''}
                  onChange={(event) => handleCaseChange(event.target.value)}
                  disabled={isReadOnly || form.isInternal || isCreationBillingBindingLocked || (!form.clientId && !form.legalEntityId) || !canViewCases || casesLoading || Boolean(casesError)}
                  className="form-input min-w-0 flex-1 disabled:bg-slate-50 disabled:text-slate-400"
                >
                  <option value="">Без дела</option>
                  {form.clientCaseId && !selectableClientCases.some(item => item.id === form.clientCaseId) ? <option value={form.clientCaseId}>{state?.task?.clientCaseId === form.clientCaseId && state.task.clientCaseTitle || 'Связанное дело'}</option> : null}
                  {selectableClientCases.map((clientCase) => (
                    <option key={clientCase.id} value={clientCase.id}>{clientCase.title}</option>
                  ))}
                </SystemSelect>
                {caseReferenceError}
                {canViewCases && form.clientCaseId && onOpenCase ? (
                  <a href={`/cases/${form.clientCaseId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700 transition hover:bg-amber-100" aria-label="Открыть карточку дела" title="Открыть карточку дела в новой вкладке">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                ) : null}
                {state?.task?.salesRequestId ? (
                  <a href={`/?ppTab=requests&requestId=${state.task.salesRequestId}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 shrink-0 items-center justify-center rounded-xl border border-blue-200 bg-blue-50 px-3 text-sm text-blue-700 transition hover:bg-blue-100" aria-label="Открыть заявку" title="Открыть заявку в новой вкладке">
                    Заявка №{state.task.salesRequestId}
                  </a>
                ) : null}
              </div>
            </Field>
            <Field label="Дата и время исполнения">
              <div className="flex gap-2">
                <SystemDateInput
                  type="datetime-local"
                  value={form.dueAt}
                  onChange={(event) => update('dueAt', event.target.value)}
                  disabled={isReadOnly || directDeadlineBlocked}
                  data-testid="task-due-at-input"
                  className="form-input min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => setScheduleOpen(true)}
                  disabled={isReadOnly || directDeadlineBlocked}
                  data-testid="task-day-schedule-toggle"
                  aria-expanded={scheduleOpen}
                  title="Открыть недельное расписание и выбрать свободное время"
                  className={`inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition ${
                    scheduleOpen
                      ? 'border-blue-300 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <CalendarClock className="h-4 w-4" />
                  <span className="hidden sm:inline">Неделя</span>
                </button>
              </div>
              {deadlineRestrictionHint}
              {scheduleHint}
            </Field>
            <Field label="Срок согласования">
              <SystemDateInput
                type="datetime-local"
                value={form.approvalDueAt ?? ''}
                onChange={(event) => update('approvalDueAt', event.target.value || null)}
                disabled={isReadOnly}
                data-testid="task-approval-due-at-input"
                className="form-input"
              />
            </Field>
            <Field label="Длительность">
              <SystemSelect
                data-testid="task-duration-input"
                value={durationMinutes}
                onChange={(event) => update('plannedDurationMinutes', Number(event.target.value))}
                disabled={isReadOnly || directDeadlineBlocked}
                className="form-input"
              >
                {taskDurationOptions(durationMinutes, originalScheduleTask).map((minutes) => (
                  <option key={minutes} value={minutes}>{formatDuration(minutes)}</option>
                ))}
              </SystemSelect>
            </Field>
            <Field label="Тип задачи">
              <SystemSelect value={form.type} onChange={(event) => update('type', event.target.value as TaskJournalType)} disabled={isReadOnly} className="form-input">
                {TYPE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </SystemSelect>
            </Field>
            <Field label="Приоритет">
              <SystemSelect value={form.priority} onChange={(event) => update('priority', event.target.value as TaskJournalPriority)} disabled={isReadOnly} className="form-input">
                {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </SystemSelect>
            </Field>
            <Field label="Статус">
              <SystemSelect data-testid="task-editor-status-select" value={form.status} onChange={(event) => update('status', event.target.value as TaskJournalStatus)} disabled={isReadOnly} className="form-input">
                {taskWorkflowStatusOptions(state?.task?.status, draftRequiresApproval, false, canUseWorkflowAction).map((option) =>
                    <option key={option.value} value={option.value}>{option.label}</option>)}
              </SystemSelect>
            </Field>
          </div>

          <section className="mt-5 rounded-2xl border border-emerald-100 bg-emerald-50/60 p-4">
            <label className="flex items-start gap-3 text-sm text-slate-700">
              <SystemCheckbox
                type="checkbox"
                checked={Boolean(form.contractorPaymentEnabled)}
                disabled={isReadOnly || !canUseContractorPayment}
                onChange={(event) => update('contractorPaymentEnabled', event.target.checked)}
                data-testid="task-contractor-payment-checkbox"
                className="mt-1 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-50"
              />
              <span>
                <span className="font-semibold text-slate-900">Оплата исполнителю</span>
                <span className="mt-1 block text-xs leading-5 text-slate-500">
                  {canUseContractorPayment
                    ? 'После сохранения задачи будет подготовлен ожидающий расходный платеж.'
                    : 'Доступно, когда у выбранного исполнителя в профиле включен признак привлеченного исполнителя.'}
                </span>
              </span>
            </label>
            {form.contractorPaymentEnabled ? (
              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <Field label="Сумма">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.contractorPaymentAmount ?? ''}
                    onChange={(event) => update('contractorPaymentAmount', event.target.value ? Number(event.target.value) : null)}
                    disabled={isReadOnly}
                    data-testid="task-contractor-payment-amount"
                    className="form-input bg-white"
                  />
                </Field>
                <Field label="Точная дата оплаты">
                  <SystemDateInput
                    type="date"
                    value={form.contractorPaymentDueDate ? String(form.contractorPaymentDueDate).split('T')[0] : ''}
                    onChange={(event) => update('contractorPaymentDueDate', event.target.value || null)}
                    disabled={isReadOnly}
                    data-testid="task-contractor-payment-date"
                    className="form-input bg-white"
                  />
                </Field>
                <div className="rounded-xl border border-emerald-100 bg-white px-3 py-3">
                  <label className="flex items-center gap-3 text-sm font-medium text-slate-700">
                    <SystemCheckbox
                      type="checkbox"
                      checked={Boolean(form.contractorPaymentOnResult)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setForm((prev) => ({
                          ...prev,
                          contractorPaymentOnResult: checked,
                          contractorPaymentResultDelayDays: checked
                            ? prev.contractorPaymentResultDelayDays ?? 5
                            : null,
                        }));
                      }}
                      disabled={isReadOnly}
                      data-testid="task-contractor-payment-on-result"
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                    />
                    Оплата по результату
                  </label>
                  {form.contractorPaymentOnResult ? (
                    <label className="mt-3 block text-xs font-medium text-slate-600">
                      Через дней после результата
                      <input
                        type="number"
                        min="0"
                        max="365"
                        step="1"
                        value={form.contractorPaymentResultDelayDays ?? ''}
                        onChange={(event) => update('contractorPaymentResultDelayDays', event.target.value === '' ? null : Number(event.target.value))}
                        disabled={isReadOnly}
                        data-testid="task-contractor-payment-result-delay-days"
                        className="form-input mt-1 bg-white"
                      />
                    </label>
                  ) : null}
                </div>
                {form.contractorPaymentOnResult && form.contractorPaymentDueDate ? (
                  <div className="md:col-span-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                    Заполните только один вариант: точную дату оплаты или оплату по результату.
                  </div>
                ) : form.contractorPaymentOnResult ? (
                  <div className="md:col-span-3 rounded-xl border border-emerald-100 bg-white px-3 py-2 text-sm text-slate-600">
                    Если задача уже закрыта, платеж будет поставлен от даты закрытия. Если задача еще не закрыта, платеж появится только после принятия работы и завершения задачи.
                  </div>
                ) : null}
                {form.contractorPaymentId ? (
                  <div className="md:col-span-3 rounded-xl border border-emerald-100 bg-white px-3 py-2 text-sm text-slate-600">
                    Платеж #{form.contractorPaymentId}
                    {form.contractorPaymentStatus ? ` · ${form.contractorPaymentStatus}` : ''}
                    {form.contractorPaymentAmount ? ` · ${formatCurrencySmart(Number(form.contractorPaymentAmount)).full}` : ''}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="mt-5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Наблюдатели и согласование</h3>
                <p className="mt-1 text-sm text-slate-500">Выберите наблюдателей и согласующих из пользователей системы.</p>
              </div>
              <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-500 ring-1 ring-slate-200">
                {additionalParticipantsCount} доп. участников
              </span>
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {(['approver', 'observer'] as TaskJournalParticipantRole[]).map((role) => {
                const visibleParticipants = getVisibleParticipantsByRole(role);
                const availableAssignees = getAvailableAssigneesForRole(role);

                return (
                  <Field key={role} label={PARTICIPANT_ROLE_LABELS[role]}>
                    <div
                      className="space-y-3 rounded-xl border border-slate-200 bg-white p-3"
                      data-testid={`task-legacy-${role}-group`}
                    >
                      <p className="text-xs leading-4 text-slate-500">
                        {role === 'approver'
                          ? 'Принимают решение по задаче по очереди.'
                          : 'Следят за задачей, но не принимают решение.'}
                      </p>
                      <div className="min-h-24 space-y-2">
                        {visibleParticipants.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-sm text-slate-400">
                            Пока никто не добавлен
                          </div>
                        ) : visibleParticipants.map((participant, index) => {
                          const participantName = getParticipantDisplayName(participant);
                          return (
                            <div
                              key={`${role}-${participant.id ?? participant.userId ?? participantName}-${index}`}
                              className="flex items-start justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-sm"
                            >
                              <span className="min-w-0">
                                <span className="block truncate font-semibold text-slate-700">{participantName}</span>
                                {participant.email ? <span className="block truncate text-xs text-slate-400">{participant.email}</span> : null}
                              </span>
                              {!isReadOnly ? (
                                <button
                                  type="button"
                                  onClick={() => removeParticipant(role, participant)}
                                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white hover:text-rose-600"
                                  aria-label={`${role === 'approver' ? 'Удалить согласующего' : 'Удалить наблюдателя'} ${participantActionName(participant, index)}`}
                                  title={role === 'approver' ? 'Удалить согласующего' : 'Удалить наблюдателя'}
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                      {!isReadOnly && role === 'observer' ? renderObserverPicker() : !isReadOnly ? (
                        <SystemSelect
                          aria-label={`Добавить: ${PARTICIPANT_ROLE_LABELS[role]}`}
                          value=""
                          onChange={(event) => {
                            const selected = assignees.find((assignee) => assignee.id === Number(event.target.value));
                            if (selected) {
                              addParticipant(role, selected);
                            }
                          }}
                          className="form-input bg-white"
                          disabled={availableAssignees.length === 0}
                        >
                          <option value="">
                            {availableAssignees.length === 0 ? 'Нет доступных пользователей' : '+ Добавить из справочника'}
                          </option>
                          {availableAssignees.map((assignee) => (
                            <option key={assignee.id} value={assignee.id}>
                              {assignee.email ? `${assignee.name} - ${assignee.email}` : assignee.name}
                            </option>
                          ))}
                        </SystemSelect>
                      ) : null}
                    </div>
                  </Field>
                );
              })}
            </div>

            {state?.task && approverParticipants.length > 0 ? (
              <div className="mt-4 rounded-xl border border-violet-100 bg-white p-3">
                <div className="text-sm font-semibold text-slate-800">Очередь согласования</div>
                {form.approvalDueAt ? (
                  <div className="mt-1 text-xs text-slate-500">Срок согласования: {formatDateTime(fromLocalInputValue(form.approvalDueAt))}</div>
                ) : null}
                <div className="mt-3 space-y-2">
                  {orderedApproverParticipants
                    .map((participant, index) => {
                      const isCurrentApprover = canShowApprovalActions && participant === currentApprovalParticipant;
                      const statusLabel =
                        participant.approvalStatus === 'approved'
                          ? 'Согласовано'
                          : participant.approvalStatus === 'revisionRequested'
                            ? 'На доработку'
                            : 'Ожидает решения';

                      return (
                        <div key={`${participant.userId ?? participant.displayName}-${index}`} className="flex flex-col gap-2 rounded-lg border border-slate-100 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-700">{index + 1}. {getParticipantDisplayName(participant)}</div>
                            <div className="mt-0.5 text-xs text-slate-400">{statusLabel}</div>
                            {participant.resolution ? <div className="mt-1 text-xs text-slate-500">{participant.resolution}</div> : null}
                          </div>
                          {isCurrentApprover && participant.approvalStatus !== 'approved' ? (
                            <div className="flex shrink-0 flex-wrap justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => shownApprovalTask && onReviewApproval(shownApprovalTask, participant)}
                                data-testid="task-open-approval-decision"
                                className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 transition hover:bg-violet-100"
                              >
                                Открыть окно решения
                              </button>
                              <button
                                type="button"
                                onClick={() => handleApproveParticipant(participant)}
                                className="rounded-lg border border-emerald-200 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-50"
                              >
                                Согласовать
                              </button>
                              <button
                                type="button"
                                onClick={() => openRevisionReviewDialog(participant)}
                                className="rounded-lg border border-orange-200 px-3 py-1.5 text-xs font-semibold text-orange-700 transition hover:bg-orange-50"
                              >
                                На доработку
                              </button>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                </div>
              </div>
            ) : null}
          </section>

          {courtTaskHint ? <div className="mt-5">{courtTaskHint}</div> : null}

          <div className="mt-5 grid gap-5" data-testid="task-text-fields">
            <Field label="Описание">
              <textarea value={form.description} onChange={(event) => update('description', event.target.value)} disabled={isReadOnly} data-testid="task-description-field" className="form-textarea min-h-[140px] resize-y" rows={6} placeholder="Контекст, телефоны, комментарии, откуда пришла задача" />
            </Field>
            <Field label="Результат">
              <textarea value={form.result} onChange={(event) => update('result', event.target.value)} disabled={!canEditResult || taskSaving} data-testid="task-result-field" className="form-textarea min-h-[120px] resize-y" rows={5} placeholder={canEditResult ? TASK_COMPLETION_RESULT_HINT : form.status === 'done' ? 'Нет прав на изменение' : 'Результат доступен при завершении задачи'} />
              {resultCorrectionButton}
              {revisionResultHint ?? (<p className="mt-1 text-xs text-slate-500">{canEditResult ? TASK_COMPLETION_RESULT_HINT : form.status === 'done' ? 'Нет прав на изменение' : 'Поле станет доступным после выбора завершенного статуса или нажатия кнопки завершения.'}</p>)}
              {resultError ? <p className="mt-1 text-xs font-semibold text-rose-600">{resultError}</p> : null}
            </Field>
          </div>

          {taskId && currentUserId ? <div className="mt-3"><TaskTimerPanel key={`${currentUserId}:${taskId}:${canPostComment}`} taskId={taskId} userId={currentUserId} canStart={canPostComment} timeZoneId={userTimeZoneId} /></div> : null}

          {taskId ? (
            <section className="mt-5 rounded-2xl border border-blue-200 bg-white p-4">
              <button type="button" onClick={() => setLegacyChatOpen((open) => !open)} className="flex w-full items-start justify-between gap-3 text-left" aria-expanded={legacyChatOpen}>
                <span>
                  <span className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
                  <MessageSquare className="h-4 w-4 text-blue-500" />
                  Чат задачи
                  </span>
                  <span className="mt-1 block text-sm text-slate-500">Рабочая переписка, ответы, файлы, упоминания и связанные задачи.</span>
                </span>
                <ChevronDown className={`mt-1 h-5 w-5 shrink-0 text-slate-400 transition ${legacyChatOpen ? 'rotate-180' : ''}`} />
              </button>
              {legacyChatOpen ? <div ref={initialChatPanel} className="mt-3"><TaskChatPanel taskId={taskId} initialMessageId={initialChatMessageId}
                onOpenTask={(linkedTaskId) => window.location.assign(`/tasks/${linkedTaskId}`)} /></div> : null}
            </section>
          ) : null}

          <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">Изменения и уведомления</h3>
            {taskId && !isReadOnly ? (
              <Field label="Комментарий к изменению" className="mt-4">
                <textarea
                  value={changeComment}
                  onChange={(event) => setChangeComment(event.target.value)}
                  className="form-textarea min-h-[84px]"
                  rows={3}
                  maxLength={4000}
                  placeholder="Что изменили по задаче"
                />
              </Field>
            ) : null}

            <div className="mt-4 grid gap-5 lg:grid-cols-2">
              <Field label="Напоминания">
                {reminderFields}
              </Field>
              <Field label="Каналы уведомлений">
                <div className="grid gap-2 sm:grid-cols-3">
                  {CHANNEL_OPTIONS.map((option) => {
                    const Icon = option.icon;
                    return (
                      <label key={option.value} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700">
                        <SystemCheckbox type="checkbox" checked={form.channels.includes(option.value)} disabled={isReadOnly} onChange={() => toggleArray('channels', option.value)} className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                        <Icon className="h-4 w-4 text-slate-400" />
                        {option.label}
                      </label>
                    );
                  })}
                </div>
              </Field>
            </div>
          </section>

          <Field label="Теги" className="mt-5">
            <input
              value={tagText}
              disabled={isReadOnly}
              onChange={(event) => {
                if (isReadOnly) return;
                setTagText(event.target.value);
                update('tags', unique(event.target.value.split(',')));
              }}
              className="form-input"
              placeholder="контроль, платеж, звонок"
            />
          </Field>

          <section className="mt-5 rounded-2xl border border-amber-200 bg-amber-50/40 p-4">
            <TaskRecurrenceEditor
              form={form}
              disabled={isReadOnly}
              onChange={(patch) => setForm((previous) => ({ ...previous, ...patch }))}
            />
          </section>

          {deadlineChangeRequestsSection ? (
            <div className="mt-5">
              {deadlineChangeRequestsSection}
            </div>
          ) : null}

          {taskId && canUploadFiles ? <TaskUploadStatusPanel key={taskId} taskId={taskId} revision={uploadStatusRevision + externalUploadStatusRevision} onPublished={refreshPublishedUploads} /> : null}

          <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
                  <FileText className="h-4 w-4 text-indigo-500" />
                  Файлы и версии
                </h3>
                <p className="mt-1 text-sm text-slate-500">Документы по задаче с версиями и историей загрузок.</p>
              </div>
              {canUploadFiles ? (
                <button
                  type="button"
                  onClick={() => newFileInputRef.current?.click()}
                  disabled={uploadingDocumentKey !== null}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  {uploadingDocumentKey === '__new' ? 'Загружаем...' : 'Добавить файл'}
                </button>
              ) : null}
            </div>

            <input
              ref={newFileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                void handleUploadFile(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
            />

            {!taskId ? (
              <div className="mt-4">
                {pendingFilesPanel ?? (
                  <div className="rounded-xl border border-dashed border-indigo-200 bg-indigo-50/40 px-4 py-6 text-sm text-slate-500">
                    Выберите файлы — они загрузятся автоматически после создания задачи.
                  </div>
                )}
              </div>
            ) : filesLoading ? (
              <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Загружаем файлы...</div>
            ) : fileGroups.length === 0 ? (
              <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Файлы пока не добавлены.</div>
            ) : (
              <div className="mt-4 space-y-3">
                {fileGroups.map((group) => (
                  <article key={group.documentKey} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white text-indigo-600 ring-1 ring-indigo-100">
                            <FileText className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-900">{group.latest.originalFileName}</div>
                            <div className="text-xs text-slate-500">
                              Последняя версия v{group.latest.version} · {formatFileSize(group.latest.sizeBytes)} · {formatDateTime(group.latest.uploadedAt)}
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <input
                          ref={(node) => {
                            versionInputRefs.current[group.documentKey] = node;
                          }}
                          type="file"
                          className="hidden"
                          onChange={(event) => {
                            void handleUploadFile(event.currentTarget.files, group.documentKey);
                            event.currentTarget.value = '';
                          }}
                        />
                        {canUploadFiles ? (
                        <button
                          type="button"
                          onClick={() => versionInputRefs.current[group.documentKey]?.click()}
                          disabled={uploadingDocumentKey !== null}
                          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <Plus className="h-4 w-4" />
                          {uploadingDocumentKey === group.documentKey ? 'Загружаем...' : 'Новая версия'}
                        </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="mt-3 divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
                      {group.versions.map((file) => (
                        <div key={file.id} className="flex flex-col gap-3 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                file.id === group.latest.id ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                              }`}>
                                v{file.version}{file.id === group.latest.id ? ' · актуальная' : ''}
                              </span>
                              <span className="truncate font-medium text-slate-800">{file.originalFileName}</span>
                            </div>
                            <div className="mt-1 text-xs text-slate-500">
                              {formatFileSize(file.sizeBytes)} · {file.uploadedByName} · {formatDateTime(file.uploadedAt)}
                              {file.clientCaseDocumentId ? ` · Документ дела #${file.clientCaseDocumentId}` : ''}
                            </div>
                          </div>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              onClick={() => void handleDownloadFile(file)}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition hover:bg-slate-50"
                              title="Скачать"
                              aria-label="Скачать файл"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                            {canSendFilesToYandexDisk ? (
                              <button
                                type="button"
                                onClick={() => void handleSendFileToYandexDisk(file)}
                                disabled={sendingYandexFileId === file.id}
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-sky-200 text-sky-600 transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-60"
                                title="Отправить на Я.Диск"
                                aria-label="Отправить файл на Я.Диск"
                              >
                                {sendingYandexFileId === file.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
                              </button>
                            ) : null}
                            {canDeleteFiles ? (
                            <button
                              type="button"
                              onClick={() => void handleDeleteFile(file)}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-rose-100 text-rose-600 transition hover:bg-rose-50"
                              title="Удалить"
                              aria-label="Удалить файл"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
                  <History className="h-4 w-4 text-blue-500" />
                  Комментарии и история
                </h3>
                <p className="mt-1 text-sm text-slate-500">Комментарии пользователей и системные изменения по задаче.</p>
              </div>
              {taskId ? (
                <span className="rounded-full bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-500 ring-1 ring-slate-200">
                  {comments.length} записей
                </span>
              ) : null}
            </div>

            {!taskId ? (
              <div className="mt-4 rounded-xl border border-blue-200 bg-blue-50/40 p-3">
                <textarea
                  ref={commentInputRef}
                  value={commentText}
                  disabled={firstCommentLocked}
                  onChange={(event) => setCommentText(event.target.value)}
                  className="form-textarea min-h-[84px] bg-white"
                  rows={3}
                  placeholder="Введите первый комментарий"
                  maxLength={4000}
                />
                <div className="mt-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={commentExternalCalendarVisible}
                      aria-describedby={calendarCommentHelpId}
                      disabled={firstCommentLocked}
                      onChange={(event) => setCommentExternalCalendarVisible(event.target.checked)}
                      className="form-checkbox"
                    />
                    Показать комментарий во внешнем календаре
                  </label>
                  <p id={calendarCommentHelpId} className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">{EXTERNAL_CALENDAR_COMMENT_HELP}</p>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-400">{commentText.trim().length}/4000</span>
                  <span className="text-xs font-semibold text-blue-700">Комментарий добавится при создании задачи</span>
                </div>
              </div>
            ) : (
              <>
                {calendarComments.panel}
                {canPostComment ? (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <textarea
                      ref={commentInputRef}
                      value={commentText}
                      onChange={(event) => setCommentText(event.target.value)}
                      className="form-textarea min-h-[84px] bg-white"
                      rows={3}
                      placeholder="Введите комментарий"
                      maxLength={4000}
                    />
                    <div className="mt-3">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={commentExternalCalendarVisible}
                          aria-describedby={calendarCommentHelpId}
                          onChange={(event) => setCommentExternalCalendarVisible(event.target.checked)}
                          className="form-checkbox"
                        />
                        Показать комментарий во внешнем календаре
                      </label>
                      <p id={calendarCommentHelpId} className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">{EXTERNAL_CALENDAR_COMMENT_HELP}</p>
                    </div>
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <span className="text-xs text-slate-400">{commentText.trim().length}/4000</span>
                      <button
                        type="button"
                        onClick={handleAddComment}
                        disabled={commentSaving || !commentText.trim()}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                      >
                        <MessageSquare className="h-4 w-4" />
                        {commentSaving ? 'Добавляем...' : 'Добавить комментарий'}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="mt-4 space-y-3">
                  {commentsLoading && !comments.length ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">Загружаем историю...</div>
                  ) : comments.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-500">История пока пустая.</div>
                  ) : comments.map((comment) => {
                    const isSystem = comment.kind === 'system';
                    const Icon = isSystem ? History : MessageSquare;
                    return (
                      <article
                        key={comment.id}
                        className={`rounded-xl border px-4 py-3 ${
                          isSystem
                            ? 'border-blue-100 bg-blue-50/60'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${
                            isSystem ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600'
                          }`}>
                            <Icon className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span className="font-semibold text-slate-800">{comment.authorName}</span>
                              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                isSystem ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'
                              }`}>
                                {isSystem ? 'История' : 'Комментарий'}
                              </span>
                              {!isSystem && comment.isExternalCalendarVisible ? (
                                <span className="rounded-full bg-cyan-50 px-2 py-0.5 text-[11px] font-semibold text-cyan-700 ring-1 ring-cyan-200">
                                  Разрешён показ в календаре
                                </span>
                              ) : null}
                            </div>
                            <div className="text-xs text-slate-400">{formatDateTime(comment.createdAt)}</div>
                          </div>
                        </div>
                        <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{comment.text}</p>
                        {calendarComments.revokeButton(comment)}
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-200 px-6 py-4 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">{isPage ? 'К журналу задач' : 'Отмена'}</button>
          {state?.task && canDeleteTask ? (
            <button type="button" onClick={() => void handleDeleteTask()} className="rounded-xl border border-rose-200 px-5 py-2.5 text-sm font-semibold text-rose-600 transition hover:bg-rose-50">
              Удалить задачу
            </button>
          ) : null}
          {isLockedViewWithEditAccess ? (
            <button type="button" onClick={onEnableEdit} className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800">
              Редактировать задачу
            </button>
          ) : null}
          {!isReadOnly ? (
            <button type="button" onClick={() => void handleSaveForm()} disabled={taskSaving} className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60">
              {taskSaving ? 'Сохраняем...' : state?.mode === 'edit' ? 'Сохранить' : 'Создать задачу'}
            </button>
          ) : null}
          {canChooseApprovalSubmission ? (
            <button type="button" onClick={() => void saveWithStatus('onApproval')} className="rounded-xl border border-violet-200 bg-violet-50 px-5 py-2.5 text-sm font-semibold text-violet-700 transition hover:border-violet-300 hover:bg-violet-100">
              Отправить на согласование
            </button>
          ) : null}
          {cardPreview?.state !== 'blocked' ? completionExceptionAction : null}
          {canUseWorkflowAction || isAwaitingApproval ? (
            <button type="button" onClick={() => void handleCompletionAction()} disabled={approvalCompletionDisabled} title={completionButtonLabel} className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500">
              {completionButtonLabel}
            </button>
          ) : null}
        </div>
      </div>
      {approvalChoiceDialog}
      {billingWizardDialog}
      {billingEditDialog}
      {revisionReviewDialog}
      {deadlineRequestReasonDialog}
      {approvalResultPromptDialog}
      <style>{`
        .form-input {
          height: 44px;
          width: 100%;
          border-radius: 12px;
          border: 1px solid var(--pp-border);
          background: var(--pp-input-bg);
          padding: 0 12px;
          font-size: 14px;
          color: var(--pp-text);
          outline: none;
        }
        .form-input:focus,
        .form-textarea:focus {
          border-color: var(--pp-primary);
          box-shadow: 0 0 0 2px var(--pp-primary-soft);
        }
        @supports (color: color-mix(in srgb, red, blue)) {
          .form-input:focus,
          .form-textarea:focus {
            box-shadow: 0 0 0 2px color-mix(in srgb, var(--pp-primary) 24%, transparent);
          }
        }
        .form-input:disabled,
        .form-textarea:disabled {
          cursor: not-allowed;
          background: var(--pp-surface-muted);
          color: var(--pp-text-muted);
        }
        .form-textarea {
          width: 100%;
          border-radius: 12px;
          border: 1px solid var(--pp-border);
          background: var(--pp-input-bg);
          padding: 10px 12px;
          font-size: 14px;
          color: var(--pp-text);
          outline: none;
          resize: vertical;
        }
      `}</style>
    </div>
  );
}

function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`block ${className}`}>
      <span className="mb-2 block text-sm font-semibold text-slate-700">{label}</span>
      {children}
    </div>
  );
}

function TaskRecurrenceEditor({
  form,
  disabled,
  onChange,
}: {
  form: TaskForm;
  disabled: boolean;
  onChange: (patch: Partial<TaskForm>) => void;
}) {
  const frequency = form.recurrenceFrequency ?? 'monthly';
  const nextAt = calculateRecurrencePreview(form);
  const dueAtMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(form.dueAt);
  const fallbackDueAt = new Date();
  const dueDefaults = dueAtMatch
    ? {
        dayOfWeek: new Date(Date.UTC(Number(dueAtMatch[1]), Number(dueAtMatch[2]) - 1, Number(dueAtMatch[3]))).getUTCDay(),
        dayOfMonth: Number(dueAtMatch[3]),
        month: Number(dueAtMatch[2]),
        timeMinutes: Number(dueAtMatch[4]) * 60 + Number(dueAtMatch[5]),
      }
    : {
        dayOfWeek: fallbackDueAt.getDay(),
        dayOfMonth: fallbackDueAt.getDate(),
        month: fallbackDueAt.getMonth() + 1,
        timeMinutes: fallbackDueAt.getHours() * 60 + fallbackDueAt.getMinutes(),
      };
  const enableRecurrence = (enabled: boolean) => {
    const wasEnabled = Boolean(form.recurrenceEnabled);
    onChange({
      recurrenceEnabled: enabled,
      recurrenceFrequency: form.recurrenceFrequency ?? 'monthly',
      recurrenceInterval: form.recurrenceInterval ?? 1,
      recurrenceDayOfWeek: form.recurrenceDayOfWeek ?? dueDefaults.dayOfWeek,
      recurrenceDayOfMonth: form.recurrenceDayOfMonth ?? dueDefaults.dayOfMonth,
      recurrenceMonth: form.recurrenceMonth ?? dueDefaults.month,
      recurrenceTimeMinutes: form.recurrenceTimeMinutes ?? dueDefaults.timeMinutes,
      recurrenceSkipWeekends: enabled && !wasEnabled ? true : Boolean(form.recurrenceSkipWeekends),
      recurrenceTimeZoneId: normalizeUserTimeZoneId(form.recurrenceTimeZoneId ?? activeTaskJournalTimeZoneId),
    });
  };

  return (
    <div className="space-y-3" data-testid="task-recurrence-editor">
      <label className="flex items-center justify-between gap-3 text-sm font-semibold text-slate-800">
        <span className="inline-flex items-center gap-2"><Repeat2 className="h-4 w-4 text-amber-600" />Повторять задачу</span>
        <SystemCheckbox
          type="checkbox"
          checked={Boolean(form.recurrenceEnabled)}
          disabled={disabled}
          onChange={(event) => enableRecurrence(event.target.checked)}
          aria-label="Повторять задачу"
          className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
        />
      </label>

      {form.recurrenceEnabled ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-slate-600">
              Периодичность
              <SystemSelect
                value={frequency}
                disabled={disabled}
                onChange={(event) => onChange({ recurrenceFrequency: event.target.value as TaskRecurrenceFrequency })}
                className="mt-1 form-input bg-white"
                aria-label="Периодичность повторения"
              >
                <option value="daily">Каждый день</option>
                <option value="weekly">Каждую неделю</option>
                <option value="monthly">Каждый месяц</option>
                <option value="yearly">Каждый год</option>
              </SystemSelect>
            </label>
            <label className="text-xs font-semibold text-slate-600">
              Интервал
              <input
                type="number"
                min={1}
                max={365}
                value={form.recurrenceInterval ?? 1}
                disabled={disabled}
                onChange={(event) => onChange({ recurrenceInterval: Number(event.target.value) || 1 })}
                className="mt-1 form-input bg-white"
                aria-label="Интервал повторения"
              />
            </label>
          </div>

          {frequency === 'weekly' ? (
            <label className="block text-xs font-semibold text-slate-600">
              День недели
              <SystemSelect value={form.recurrenceDayOfWeek ?? 1} disabled={disabled} onChange={(event) => onChange({ recurrenceDayOfWeek: Number(event.target.value) })} className="mt-1 form-input bg-white" aria-label="День недели повторения">
                {['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'].map((label, index) => <option key={label} value={index}>{label}</option>)}
              </SystemSelect>
            </label>
          ) : null}

          {frequency === 'monthly' || frequency === 'yearly' ? (
            <div className={`grid gap-3 ${frequency === 'yearly' ? 'sm:grid-cols-2' : ''}`}>
              {frequency === 'yearly' ? (
                <label className="text-xs font-semibold text-slate-600">
                  Месяц
                  <SystemSelect value={form.recurrenceMonth ?? 1} disabled={disabled} onChange={(event) => onChange({ recurrenceMonth: Number(event.target.value) })} className="mt-1 form-input bg-white" aria-label="Месяц повторения">
                    {['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'].map((label, index) => <option key={label} value={index + 1}>{label}</option>)}
                  </SystemSelect>
                </label>
              ) : null}
              <label className="text-xs font-semibold text-slate-600">
                Число месяца
                <input type="number" min={1} max={31} value={form.recurrenceDayOfMonth ?? 1} disabled={disabled} onChange={(event) => onChange({ recurrenceDayOfMonth: Number(event.target.value) || 1 })} className="mt-1 form-input bg-white" aria-label="Число месяца повторения" />
              </label>
            </div>
          ) : null}

          <label className="block text-xs font-semibold text-slate-600">
            Время
            <input type="time" value={formatRecurrenceTime(form.recurrenceTimeMinutes)} disabled={disabled} onChange={(event) => onChange({ recurrenceTimeMinutes: parseRecurrenceTime(event.target.value) })} className="mt-1 form-input bg-white" aria-label="Время повторения" />
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <SystemCheckbox type="checkbox" checked={Boolean(form.recurrenceSkipWeekends)} disabled={disabled} onChange={(event) => onChange({ recurrenceSkipWeekends: event.target.checked })} aria-label="Переносить повторение с выходных" className="h-4 w-4 rounded border-slate-300 text-amber-600" />
            Переносить с выходных на понедельник
          </label>
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">
            <div className="font-semibold">Следующее повторение: {nextAt ? formatDateTime(nextAt) : 'после сохранения'}</div>
            <div className="mt-1">Новая копия появится только после завершения текущей задачи. Результат, комментарии и файлы не копируются.</div>
          </div>
        </>
      ) : (
        <p className="text-xs leading-5 text-slate-500">После завершения можно автоматически создавать следующую задачу с теми же рабочими параметрами.</p>
      )}
    </div>
  );
}

function ModernTaskQuickField({
  icon,
  label,
  children,
  className = '',
  embedded = false,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
  className?: string;
  embedded?: boolean;
}) {
  return (
    <div className={`${embedded ? 'min-w-0' : 'rounded-xl bg-slate-50 p-2'} ${className}`}>
      <div className={`mb-1.5 flex items-center font-semibold text-slate-700 ${embedded ? 'justify-center gap-1.5 text-center text-xs' : 'gap-2 text-sm'}`}>
        <span className={`inline-flex shrink-0 items-center justify-center rounded-lg bg-white text-slate-500 ring-1 ring-slate-200 ${embedded ? 'h-6 w-6' : 'h-7 w-7'}`}>
          {icon}
        </span>
        {label}
      </div>
      {children}
    </div>
  );
}

function ModernParticipantRow({
  label,
  count,
  description,
  tone,
}: {
  label: string;
  count: number;
  description: string;
  tone: 'violet' | 'sky';
}) {
  const toneClass = tone === 'violet'
    ? 'bg-violet-100 text-violet-700 ring-violet-200'
    : 'bg-sky-100 text-sky-700 ring-sky-200';

  return (
    <div className="flex items-start justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-2 text-sm">
      <span className="min-w-0">
        <span className="block font-semibold text-slate-800">{label}</span>
        <span className="mt-0.5 block text-[11px] leading-4 text-slate-500">{description}</span>
      </span>
      <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${toneClass}`}>{count}</span>
    </div>
  );
}
