import { SystemDateInput } from '../ui/SystemDateInput';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, Download, ExternalLink, FileText, Loader2, TimerReset, XCircle } from 'lucide-react';
import { AUTH_SESSION_EXPIRED_EVENT, apiService, type PagedResult, type UserNotificationDto } from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useRolePermissions } from '../../hooks/useRolePermissions';
import { useAsyncOperationOwner } from '../../hooks/useAsyncOperationOwner';
import { captureAuthSessionIdentity, isAuthSessionIdentityCurrent } from '../../services/authService';
import { isExpectedRealtimeStartupError, TASK_JOURNAL_REALTIME_EVENT } from '../../services/realtimeNotifications';
import { emitUserNotificationsChanged, isTaskJournalRealtimeChange, USER_NOTIFICATIONS_EVENT, type UserNotificationsChangedDetail } from '../../utils/userNotifications';
import { parseUserNotificationMetadata } from '../../utils/userNotificationMetadata';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { normalizeUserTimeZoneId, USER_TIME_ZONE_SETTING_KEY } from '../../utils/timeZoneOptions';
import { DEADLINE_REVIEWER_UNAVAILABLE_HINT, TASK_JOURNAL_EVENT } from '../../utils/taskJournalStore';
import type {
  TaskJournalDeadlineChangeRequest,
  TaskJournalFile,
  TaskJournalItem,
  TaskJournalParticipant,
} from '../../utils/taskJournalStore';
import {
  FORCED_TASK_SNOOZE_OPTIONS,
  FORCED_TASK_SNOOZES_EVENT,
  getForcedTaskApprovalSnoozeKey,
  getForcedTaskDeadlineChangeSnoozeKey,
  getForcedTaskNotificationSnoozeKey,
  getForcedTaskSnoozeStorageKey,
  readForcedTaskSnoozes,
  shareForcedTaskSnooze,
  snoozeForcedTaskActions,
} from '../../utils/forcedTaskActionSnoozes';

type ForcedTaskRevisionModalProps = {
  onOpenTask?: (taskId: number) => void;
  onOpenCaseTasks?: (caseId: number) => void;
};

type ForcedTaskDecisionKind = 'revision' | 'completed' | 'completedApproval' | 'deadlineChangeRequest' | 'approvalRequest' | 'courtHearing';
type ForcedTaskQueueAction = 'acknowledge' | 'deadlineChangeDecision' | 'approvalDecision';

type ForcedTaskNotificationRule = {
  type: string;
  action: ForcedTaskQueueAction;
  resolveDecisionKind: (notification: UserNotificationDto) => ForcedTaskDecisionKind | null;
};

type ForcedTaskQueueItem = {
  notification: UserNotificationDto;
  rule: ForcedTaskNotificationRule;
  decisionKind: ForcedTaskDecisionKind;
};

const FORCED_TASK_ACKNOWLEDGEMENT_CONTENT = {
  completed: {
    title: 'Задача завершена', description: '', detailsTitle: 'Сообщение', info: '',
    primaryButton: 'Понятно', eyebrow: '',
  },
  completedApproval: {
    title: 'Задача согласована и завершена',
    description: 'Задача согласована, работа принята и задача закрыта. Ознакомьтесь с решением.',
    detailsTitle: 'Решение',
    info: 'Дополнительных действий по задаче не требуется. Сообщение закроется после подтверждения.',
    primaryButton: 'Ознакомлен', eyebrow: 'Согласование завершено',
  },
  revision: {
    title: 'Задача вернулась на доработку',
    description: 'Прочитайте рецензию. После исправления можно повторно направить задачу на согласование.',
    detailsTitle: 'Что исправить',
    info: 'Уже согласовавшие участники повторно в маршруте не участвуют. Исправьте замечания и отправьте задачу на согласование еще раз.',
    primaryButton: 'Информация прочитана', eyebrow: 'Задача на доработку',
  },
};

const FORCED_TASK_QUEUE_PAGE_SIZE = 25;
const FORCED_TASK_POLL_INTERVAL_MS = 30_000;
const FORCED_TASK_OPEN_SNOOZE_MINUTES = 10;

function captureNotificationSession() {
  try { return captureAuthSessionIdentity(); } catch { return null; }
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

function downloadBlob(fileName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

function getLatestTaskFiles(files: TaskJournalFile[]): TaskJournalFile[] {
  const latestByDocument = new Map<string, TaskJournalFile>();
  files.forEach((file) => {
    const current = latestByDocument.get(file.documentKey);
    if (!current || file.version > current.version || (file.version === current.version && file.id > current.id)) {
      latestByDocument.set(file.documentKey, file);
    }
  });

  return [...latestByDocument.values()]
    .sort((left, right) => Date.parse(right.uploadedAt) - Date.parse(left.uploadedAt) || right.id - left.id);
}

function SnoozeMenu({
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

function getNotificationMetadata(notification: UserNotificationDto): Record<string, unknown> {
  return parseUserNotificationMetadata(notification.metadataJson);
}

function readPositiveInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }

  return null;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function getDeadlineChangeRequestId(notification: UserNotificationDto): number | null {
  const metadata = getNotificationMetadata(notification);
  return readPositiveInteger(metadata.deadlineChangeRequestId);
}

function isFormerDeadlineReviewer(notifiedReviewerId: number | null, request: TaskJournalDeadlineChangeRequest, userId: number): boolean {
  return notifiedReviewerId === userId
    && typeof request.reviewerUserId === 'number'
    && request.reviewerUserId > 0
    && request.reviewerUserId !== userId;
}

function getDecisionKind(notification: UserNotificationDto): ForcedTaskDecisionKind | null {
  if (notification.type === 'courtHearing') {
    return notification.objectType === 'case' && (notification.objectId || readPositiveInteger(getNotificationMetadata(notification).clientCaseId))
      ? 'courtHearing'
      : null;
  }

  if (notification.type === 'taskDeadlineChangeRequested') {
    return notification.taskId && getDeadlineChangeRequestId(notification) ? 'deadlineChangeRequest' : null;
  }

  if (notification.type === 'taskApprovalRequested') {
    return notification.taskId ? 'approvalRequest' : null;
  }

  if (notification.type === 'taskRevisionRequested') {
    return 'revision';
  }

  if (notification.type === 'taskCompleted') {
    // The inbox combines durable ordinary-completion proof with current recipient channel preferences.
    return notification.taskId && notification.forcedModalEnabled === true
      ? 'completed'
      : null;
  }

  if (notification.type !== 'taskApproved') {
    return null;
  }

  const metadata = getNotificationMetadata(notification);
  const resultingStatus = typeof metadata.resultingStatus === 'string' ? metadata.resultingStatus : '';
  const status = typeof metadata.status === 'string' ? metadata.status : '';
  if (metadata.completed === true || resultingStatus === 'done' || status === 'done') {
    return 'completedApproval';
  }

  return null;
}

const FORCED_TASK_NOTIFICATION_RULES: ForcedTaskNotificationRule[] = [
  {
    type: 'courtHearing',
    action: 'acknowledge',
    resolveDecisionKind: getDecisionKind,
  },
  {
    type: 'taskApprovalRequested',
    action: 'approvalDecision',
    resolveDecisionKind: getDecisionKind,
  },
  {
    type: 'taskDeadlineChangeRequested',
    action: 'deadlineChangeDecision',
    resolveDecisionKind: getDecisionKind,
  },
  {
    type: 'taskRevisionRequested',
    action: 'acknowledge',
    resolveDecisionKind: getDecisionKind,
  },
  {
    type: 'taskApproved',
    action: 'acknowledge',
    resolveDecisionKind: getDecisionKind,
  },
  {
    type: 'taskCompleted',
    action: 'acknowledge',
    resolveDecisionKind: getDecisionKind,
  },
];

function buildForcedTaskQueueItem(notification: UserNotificationDto, rule: ForcedTaskNotificationRule): ForcedTaskQueueItem | null {
  if (notification.type !== rule.type) {
    return null;
  }

  if (notification.forcedModalEnabled === false) {
    return null;
  }

  const decisionKind = rule.resolveDecisionKind(notification);
  if (!decisionKind) {
    return null;
  }

  return {
    notification,
    rule,
    decisionKind,
  };
}

function getQueueItemActionSnoozeKey(item: ForcedTaskQueueItem): string | null {
  const taskId = item.notification.taskId;
  if (!taskId) {
    return null;
  }

  if (item.decisionKind === 'approvalRequest') {
    return getForcedTaskApprovalSnoozeKey(taskId);
  }

  if (item.decisionKind === 'deadlineChangeRequest') {
    const requestId = getDeadlineChangeRequestId(item.notification);
    return requestId ? getForcedTaskDeadlineChangeSnoozeKey(taskId, requestId) : null;
  }

  return null;
}

function excludeSnoozedItems(items: ForcedTaskQueueItem[], active: Record<string, number>) {
  const remaining = items.filter((item) => {
    const actionKey = getQueueItemActionSnoozeKey(item);
    return !active[getForcedTaskNotificationSnoozeKey(item.notification.id)] && !(actionKey && active[actionKey]);
  });
  return remaining.length === items.length ? items : remaining;
}

function getRevisionText(notification: UserNotificationDto): string {
  const metadata = getNotificationMetadata(notification);
  const resolution = metadata.resolution;
  if (typeof resolution === 'string' && resolution.trim()) {
    return resolution.trim();
  }

  return notification.bodyPreview || 'Задача возвращена на доработку. Откройте задачу и проверьте запись в истории.';
}

function getDecisionText(notification: UserNotificationDto, kind: ForcedTaskDecisionKind): string {
  if (kind === 'completed') {
    return notification.bodyPreview || 'Задача завершена.';
  }

  if (kind === 'completedApproval') {
    // Stored templates can include client names from before access was revoked.
    return 'Задача согласована и завершена. Работа принята, задача закрыта.';
  }

  return getRevisionText(notification);
}

function getTaskTitle(notification: UserNotificationDto): string {
  const title = notification.title?.trim();
  if (!title) {
    return notification.type === 'taskCompleted' ? 'Завершённая задача' : 'Задача вернулась на доработку';
  }

  return title
    .replace(/^Запрос переноса срока:\s*/i, '')
    .replace(/^Задача возвращена на доработку:\s*/i, '')
    .replace(/^Задача согласована и завершена:\s*/i, '')
    .replace(/^Задача согласована:\s*/i, '')
    .replace(/^Задача (?:завершена|выполнена):\s*/i, '')
    .trim() || title;
}

function isResolvedApprovalTask(task: TaskJournalItem): boolean {
  return ['new', 'inProgress', 'waiting', 'approved', 'revision', 'done', 'cancelled'].includes(task.status);
}

function getOrderedApprovers(task: TaskJournalItem): TaskJournalParticipant[] {
  return (task.participants ?? [])
    .filter((participant) => participant.role === 'approver')
    .slice()
    .sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || (left.id ?? 0) - (right.id ?? 0));
}

function getApprovalRestriction(task: TaskJournalItem, participant: TaskJournalParticipant | null, userId: number) {
  if (task.assigneeUserId === userId || task.participants?.some((item) => item.role === 'assignee' && item.userId === userId)) {
    return 'Вы входите в число исполнителей. Решение должен принять другой сотрудник. Обратитесь к администратору для исправления маршрута.';
  }
  if (!participant?.id || !participant.userId) {
    return 'Нет ожидающего согласующего. Обратитесь к администратору для исправления маршрута.';
  }
  if (participant.userId !== userId) return 'Сейчас решение принимает другой согласующий. Проверьте очередь в карточке задачи.';
  return null;
}

function getParticipantDisplayName(participant?: TaskJournalParticipant | null): string {
  return participant?.displayName?.trim() || participant?.name?.trim() || participant?.email?.trim() || '';
}

function isFinalApprovalParticipant(task: TaskJournalItem, participant?: TaskJournalParticipant | null): boolean {
  if (!participant) return false;
  const approvers = getOrderedApprovers(task);
  return approvers.length > 0 && approvers.every((item) => item.id === participant.id || item.approvalStatus === 'approved');
}

function getDefaultRevisionDueAtInput(task: TaskJournalItem, timeZoneId: string): string {
  const currentDueAt = new Date(task.dueAt);
  const now = new Date();
  if (!Number.isNaN(currentDueAt.getTime()) && currentDueAt.getTime() > now.getTime()) {
    return toTimeZoneDateTimeInput(currentDueAt.toISOString(), timeZoneId);
  }

  const nextDueAt = new Date(now);
  nextDueAt.setDate(nextDueAt.getDate() + 1);
  nextDueAt.setMinutes(0, 0, 0);
  return toTimeZoneDateTimeInput(nextDueAt.toISOString(), timeZoneId);
}

function sortQueueItems(left: ForcedTaskQueueItem, right: ForcedTaskQueueItem): number {
  const leftTime = Date.parse(left.notification.createdAt) || 0;
  const rightTime = Date.parse(right.notification.createdAt) || 0;
  return leftTime - rightTime || left.notification.id - right.notification.id;
}

type TaskContextPermissions = Pick<ReturnType<typeof useRolePermissions>, 'tasks' | 'clients' | 'legalEntities' | 'cases'>;

function NotificationTaskContext({ notification, permissions, fallbackTitle }: {
  fallbackTitle?: string;
  notification: UserNotificationDto;
  permissions: TaskContextPermissions;
}) {
  const [task, setTask] = useState<Pick<TaskJournalItem, 'title' | 'assigneeName' | 'clientName' | 'legalEntityName' | 'clientCaseTitle'> | null>(null);
  const taskId = notification.taskId;
  const canRead = permissions.tasks?.canView;
  const canReadClient = permissions.clients?.canView;
  const canReadCompany = permissions.legalEntities?.canView;
  const canReadCase = permissions.cases?.canView;
  useEffect(() => {
    if (!canRead || !taskId) return;
    const session = captureNotificationSession();
    if (!session) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && isAuthSessionIdentityCurrent(session);
    void apiService.getTaskJournalItem(taskId, { cache: 'no-store', signal })
      .then(async item => {
        if (!current() || item.id !== taskId) return;
        const { title, assigneeName, clientId, legalEntityId, clientCaseId } = item;
        setTask({ title, assigneeName });
        // A task can stay visible after access to its client or case has been revoked.
        // Resolve only the open notification, using each record's own authorization.
        const [client, company, matter] = await Promise.all([
          canReadClient && clientId ? apiService.getClient(clientId, { signal }).catch(() => null) : null,
          canReadCompany && legalEntityId ? apiService.getLegalEntity(legalEntityId, { signal }).catch(() => null) : null,
          canReadCase && clientCaseId ? apiService.getCaseV2(clientCaseId, { signal }).catch(() => null) : null,
        ]);
        if (current()) setTask({ title, assigneeName,
          clientName: client && client.id === clientId ? client.name : undefined,
          legalEntityName: company && company.id === legalEntityId ? company.shortName : undefined,
          clientCaseTitle: matter && matter.id === clientCaseId ? matter.title : undefined,
        });
      })
      .catch(() => { /* The notification can still be acknowledged after access is revoked. */ });
    return () => controller.abort();
  }, [canRead, canReadClient, canReadCompany, canReadCase, taskId]);

  const client = permissions.clients?.canView && task?.clientName?.trim();
  const company = permissions.legalEntities?.canView && task?.legalEntityName?.trim();
  const caseTitle = permissions.cases?.canView && task?.clientCaseTitle?.trim();
  return (
    <div className="mt-2 space-y-1 break-words text-sm text-slate-700">
      <p className="font-semibold">{taskId ? `Задача №${taskId}` : 'Задача'}</p>
      {canRead && task?.title?.trim() ? <p>{task.title.trim()}</p>
        : fallbackTitle ? <p className="line-clamp-2">{fallbackTitle}</p> : null}
      {client && <p>Клиент — {client}</p>}
      {company && <p>Организация — {company}</p>}
      {caseTitle && <p>Дело — {caseTitle}</p>}
      {canRead && task?.assigneeName?.trim() && <p>Исполнитель — {task.assigneeName.trim()}</p>}
    </div>
  );
}

export function ForcedTaskRevisionModal(props: ForcedTaskRevisionModalProps) {
  const { user } = useAuth();
  const permissions = useRolePermissions(user?.role?.id);
  const [authSignalEpoch, setAuthSignalEpoch] = useState(0);
  const lastSessionRef = useRef<ReturnType<typeof captureNotificationSession>>(null);
  const session = captureNotificationSession();
  if (session) lastSessionRef.current = session;
  useEffect(() => {
    const invalidateSession = () => {
      lastSessionRef.current = null;
      setAuthSignalEpoch(epoch => epoch + 1);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && !['pp_token', 'auth_token', 'pp.jwt', 'pp.auth-session-epoch.v1'].includes(event.key)) return;
      if (lastSessionRef.current && isAuthSessionIdentityCurrent(lastSessionRef.current)) return;
      invalidateSession();
    };
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, invalidateSession);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, invalidateSession);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);
  const ownerKey = JSON.stringify([
    user?.id, user?.role?.id, user?.departmentId, user?.department, permissions.tasks, permissions.cases,
    permissions.clients, permissions.legalEntities,
    Boolean(props.onOpenTask), Boolean(props.onOpenCaseTasks), authSignalEpoch, session ?? lastSessionRef.current,
  ]);
  return user ? <UserForcedTaskRevisionModal key={ownerKey} userId={user.id} permissions={permissions} {...props} /> : null;
}

function UserForcedTaskRevisionModal({ userId, permissions, onOpenTask, onOpenCaseTasks }: ForcedTaskRevisionModalProps & { userId: number; permissions: TaskContextPermissions }) {
  const [items, setItems] = useState<ForcedTaskQueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [acknowledgingId, setAcknowledgingId] = useState<number | null>(null);
  const [acknowledgeError, setAcknowledgeError] = useState<string | null>(null);
  const notificationActionScope = JSON.stringify([userId, Boolean(onOpenTask), Boolean(onOpenCaseTasks)]);
  const { capture: captureActionEpoch, isCurrent: isActionEpochCurrent } = useAsyncOperationOwner(notificationActionScope);
  const captureNotificationAction = useCallback(() => {
    const session = captureNotificationSession();
    if (!session) return null;
    const epoch = captureActionEpoch();
    return { isCurrent: () => isActionEpochCurrent(epoch) && isAuthSessionIdentityCurrent(session) };
  }, [captureActionEpoch, isActionEpochCurrent]);
  const [snoozeError, setSnoozeError] = useState<string | null>(null);
  useEffect(() => { setAcknowledgingId(null); setAcknowledgeError(null); }, [notificationActionScope]);
  const [timeZoneId, setTimeZoneId] = useState(() => normalizeUserTimeZoneId());
  const [deadlineChangeDueAt, setDeadlineChangeDueAt] = useState('');
  const [deadlineChangeComment, setDeadlineChangeComment] = useState('');
  const [deadlineChangeError, setDeadlineChangeError] = useState<string | null>(null);
  const [deadlineChangeRequest, setDeadlineChangeRequest] = useState<TaskJournalDeadlineChangeRequest | null>(null);
  const [deadlineChangeRequestLoading, setDeadlineChangeRequestLoading] = useState(false);
  const [deadlineReadFailed, setDeadlineReadFailed] = useState(false);
  const [deadlineReadAttempt, setDeadlineReadAttempt] = useState(0);
  const pendingDeadlineRead = useRef<symbol | null>(null);
  const deadlineTitleRef = useRef<HTMLHeadingElement>(null);
  const [deadlineChangeSaving, setDeadlineChangeSaving] = useState<'approve' | 'reject' | 'supersede' | null>(null);
  const [approvalTask, setApprovalTask] = useState<TaskJournalItem | null>(null);
  const [latestApprovalTask, setLatestApprovalTask] = useState<TaskJournalItem | null>(null);
  const [approvalConflict, setApprovalConflict] = useState(false);
  const [approvalTaskLoading, setApprovalTaskLoading] = useState(false);
  const approvalReadVersionRef = useRef(0);
  const [approvalUnavailable, setApprovalUnavailable] = useState(false);
  const [approvalFiles, setApprovalFiles] = useState<TaskJournalFile[]>([]);
  const [approvalFilesLoading, setApprovalFilesLoading] = useState(false);
  const [approvalFilesError, setApprovalFilesError] = useState<string | null>(null);
  const [approvalFileDownloadingId, setApprovalFileDownloadingId] = useState<number | null>(null);
  const [approvalRevisionText, setApprovalRevisionText] = useState('');
  const [approvalRevisionDueAt, setApprovalRevisionDueAt] = useState('');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [approvalSaving, setApprovalSaving] = useState<'approve' | 'approveComplete' | 'approveReturn' | 'revision' | null>(null);
  const approvalDraftRef = useRef<{
    key: string;
    dueAtEdited: boolean;
    presented?: TaskJournalItem;
    filesLoaded?: boolean;
  } | null>(null);
  const presentApprovalTask = useCallback((task: TaskJournalItem) => {
    const draft = approvalDraftRef.current;
    if (!draft) return;
    // A refresh can revoke the decision, but cannot rebind an open draft to a new submission.
    draft.presented ??= task;
    setApprovalTask(draft.presented);
    setLatestApprovalTask(task);
  }, []);
  const acknowledgedIdsRef = useRef<Set<number>>(new Set());
  const loadStateRef = useRef({ mounted: false, running: false, refreshRequested: false });

  const loadItems = useCallback(async (refreshIfRunning = true) => {
    const state = loadStateRef.current;
    const session = captureNotificationSession();
    const isCurrent = () => state.mounted && Boolean(session && isAuthSessionIdentityCurrent(session));
    if (!isCurrent()) return;
    if (state.running) {
      state.refreshRequested ||= refreshIfRunning;
      return;
    }
    state.running = true;
    setLoading(true);
    try {
      do {
        state.refreshRequested = false;
        try {
          const pages: PagedResult<UserNotificationDto>[] = [];
          // Leave room for other startup reads, including recovery of stored toasts.
          // Each rule keeps its own page and filters; queue ordering is unchanged.
          for (let offset = 0; offset < FORCED_TASK_NOTIFICATION_RULES.length; offset += 2) {
            if (!isCurrent()) return;
            const batch = await Promise.allSettled(FORCED_TASK_NOTIFICATION_RULES.slice(offset, offset + 2).map((rule) =>
              apiService.getUserNotifications({
                status: 'unread',
                type: rule.type,
                requiresAction: true,
                page: 1,
                pageSize: FORCED_TASK_QUEUE_PAGE_SIZE,
              })));
            if (!isCurrent()) return;
            // Finish the whole batch before retrying, even if one read failed early.
            const failure = batch.find(result => result.status === 'rejected');
            if (failure?.status === 'rejected') throw failure.reason;
            for (const result of batch) {
              if (result.status === 'fulfilled') pages.push(result.value);
            }
          }

          const nextItems = new Map<number, ForcedTaskQueueItem>();
          const activeSnoozes = readForcedTaskSnoozes(userId);
          pages.forEach((page, index) => {
            const rule = FORCED_TASK_NOTIFICATION_RULES[index];
            page.items.forEach((notification) => {
              if (notification.isRead || acknowledgedIdsRef.current.has(notification.id)) {
                return;
              }

              const queueItem = buildForcedTaskQueueItem(notification, rule);
              if (!queueItem) {
                return;
              }

              const notificationKey = getForcedTaskNotificationSnoozeKey(notification.id);
              const actionKey = getQueueItemActionSnoozeKey(queueItem);
              if (actionKey && activeSnoozes[notificationKey] > (activeSnoozes[actionKey] ?? 0)
                && shareForcedTaskSnooze(userId, notificationKey, actionKey)) {
                activeSnoozes[actionKey] = activeSnoozes[notificationKey];
              }

              nextItems.set(notification.id, queueItem);
            });
          });

          setItems(excludeSnoozedItems([...nextItems.values()], activeSnoozes).sort(sortQueueItems));
        } catch (error) {
          if (!isCurrent()) return;
          if (isExpectedRealtimeStartupError(error)) {
            console.debug('Mandatory task messages are unavailable; polling will retry.', error);
          } else {
            console.error('Failed to load forced task action messages.', error);
          }
        }
      } while (isCurrent() && state.refreshRequested);
    } finally {
      state.running = false;
      if (isCurrent()) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    let cancelled = false;

    apiService.getUserSetting(USER_TIME_ZONE_SETTING_KEY)
      .then((setting) => {
        if (!cancelled) {
          setTimeZoneId(normalizeUserTimeZoneId(setting?.value));
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const state = loadStateRef.current;
    state.mounted = true;
    // StrictMode's second setup shares this component's finite startup read.
    void loadItems(false);

    const handleNotificationsChanged = () => {
      void loadItems();
    };
    const intervalId = window.setInterval(() => void loadItems(), FORCED_TASK_POLL_INTERVAL_MS);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, handleNotificationsChanged);

    return () => {
      state.mounted = false;
      state.refreshRequested = false;
      window.clearInterval(intervalId);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, handleNotificationsChanged);
    };
  }, [loadItems]);

  useEffect(() => {
    const storageKey = getForcedTaskSnoozeStorageKey(userId);
    if (!storageKey) return;
    const refreshSnoozes = () => {
      const active = readForcedTaskSnoozes(userId);
      setItems((previous) => excludeSnoozedItems(previous, active));
    };
    const handleSnoozesChanged = (event: Event) => {
      if ((event as CustomEvent<{ userId?: number }>).detail?.userId === userId) refreshSnoozes();
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === storageKey) refreshSnoozes();
    };

    window.addEventListener(FORCED_TASK_SNOOZES_EVENT, handleSnoozesChanged);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(FORCED_TASK_SNOOZES_EVENT, handleSnoozesChanged);
      window.removeEventListener('storage', handleStorage);
    };
  }, [userId]);

  const currentItem = items[0] ?? null;
  const current = currentItem?.notification ?? null;
  const currentNotificationIdRef = useRef<number | null>(null);
  currentNotificationIdRef.current = current?.id ?? null;
  useEffect(() => { setSnoozeError(null); setAcknowledgeError(null); }, [current?.id]);
  const decisionKind = currentItem?.decisionKind ?? null;
  const decisionText = useMemo(() => current && decisionKind ? getDecisionText(current, decisionKind) : '', [current, decisionKind]);
  const approvalLatestFiles = useMemo(() => getLatestTaskFiles(approvalFiles), [approvalFiles]);
  const currentMetadata = useMemo(() => current ? getNotificationMetadata(current) : {}, [current]);
  const currentApprovalParticipantId = readPositiveInteger(currentMetadata.currentApproverId);
  const currentDeadlineChangeRequestId = readPositiveInteger(currentMetadata.deadlineChangeRequestId);
  const decisionOwner = useAsyncOperationOwner(JSON.stringify([
    current?.id, current?.taskId, currentApprovalParticipantId, currentDeadlineChangeRequestId,
  ]));
  const captureDecision = () => {
    const owner = captureNotificationAction();
    const epoch = decisionOwner.capture();
    return owner && (() => owner.isCurrent() && decisionOwner.isCurrent(epoch));
  };
  const currentDeadlineReviewerId = readPositiveInteger(currentMetadata.reviewerUserId);
  const currentDeadlineChangeTaskId = current?.taskId ?? null;
  const notificationRequestedDueAt = readString(currentMetadata.requestedDueAt);

  const finishNotificationById = useCallback(async (notificationId: number, reason: string) => {
    const owner = captureNotificationAction();
    if (!owner || currentNotificationIdRef.current !== notificationId) return false;
    await apiService.markUserNotificationRead(notificationId);
    if (!owner.isCurrent() || currentNotificationIdRef.current !== notificationId) return false;
    acknowledgedIdsRef.current.add(notificationId);
    setItems((previous) => previous.filter((item) => item.notification.id !== notificationId));
    emitUserNotificationsChanged({
      source: 'system',
      reason,
      unreadDelta: -1,
      notificationId,
    });
    return true;
  }, [captureNotificationAction]);

  useEffect(() => {
    // Keep the task and client in view, even if the date input becomes enabled later.
    if (decisionKind === 'deadlineChangeRequest') deadlineTitleRef.current?.focus();
  }, [current?.id, decisionKind, deadlineReadAttempt]);

  useEffect(() => {
    if (decisionKind !== 'deadlineChangeRequest') {
      setDeadlineChangeRequest(null);
      setDeadlineChangeRequestLoading(false);
      return;
    }

    // A newer live response can recover a failed or still pending initial read.
    const read = Symbol();
    pendingDeadlineRead.current = read;
    setDeadlineReadFailed(false);
    setDeadlineChangeRequest(null);
    setDeadlineChangeDueAt(notificationRequestedDueAt ? toTimeZoneDateTimeInput(notificationRequestedDueAt, timeZoneId) : '');
    setDeadlineChangeComment('');
    setDeadlineChangeError(null);
    setDeadlineChangeSaving(null);

    if (!currentDeadlineChangeTaskId || !currentDeadlineChangeRequestId) {
      setDeadlineChangeRequestLoading(false);
      return;
    }

    setDeadlineChangeRequestLoading(true);
    apiService.getTaskJournalDeadlineChangeRequest(currentDeadlineChangeTaskId, currentDeadlineChangeRequestId)
      .then(async (persistedRequest) => {
        if (pendingDeadlineRead.current !== read) return;

        if (!persistedRequest || persistedRequest.status.toLowerCase() !== 'pending') {
          if (current?.id) {
            await finishNotificationById(current.id, 'forced-task-deadline-change-processed');
          }
          return;
        }

        if (current?.id && isFormerDeadlineReviewer(currentDeadlineReviewerId, persistedRequest, userId)) {
          await finishNotificationById(current.id, 'forced-task-deadline-reviewer-changed');
          return;
        }

        pendingDeadlineRead.current = null;
        setDeadlineChangeRequestLoading(false);
        setDeadlineChangeRequest(persistedRequest);
        if (persistedRequest?.requestedDueAt) {
          setDeadlineChangeDueAt(toTimeZoneDateTimeInput(persistedRequest.requestedDueAt, timeZoneId));
        }
      })
      .catch(async (error) => {
        if (pendingDeadlineRead.current !== read) return;

        if (isHttpErrorStatus(error, 404) && current?.id) {
          try {
            await finishNotificationById(current.id, 'forced-task-deadline-change-unavailable');
          } catch (acknowledgeError) {
            if (pendingDeadlineRead.current === read) {
              setDeadlineReadFailed(true);
              console.error('Failed to close an unavailable deadline change request notification.', acknowledgeError);
            }
          }
          return;
        }

        setDeadlineReadFailed(true);
        console.error('Failed to load the deadline change request.', error);
      })
      .finally(() => {
        if (pendingDeadlineRead.current === read) {
          setDeadlineChangeRequestLoading(false);
        }
      });

    return () => {
      if (pendingDeadlineRead.current === read) pendingDeadlineRead.current = null;
    };
  }, [
    current?.id,
    currentDeadlineChangeRequestId,
    currentDeadlineReviewerId,
    currentDeadlineChangeTaskId,
    deadlineReadAttempt,
    decisionKind,
    finishNotificationById,
    notificationRequestedDueAt,
    timeZoneId,
    userId,
  ]);

  useEffect(() => {
    const notificationId = current?.id;
    if (decisionKind !== 'deadlineChangeRequest' || !notificationId || !currentDeadlineChangeTaskId || !currentDeadlineChangeRequestId || deadlineChangeSaving) return;

    let disposed = false;
    let running = false;
    let requested = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (disposed) return;
      if (running) { requested = true; return; }
      running = true;
      requested = false;
      try {
        const latest = await apiService.getTaskJournalDeadlineChangeRequest(currentDeadlineChangeTaskId, currentDeadlineChangeRequestId);
        if (disposed) return;
        if (!latest || latest.status.toLowerCase() !== 'pending' || isFormerDeadlineReviewer(currentDeadlineReviewerId, latest, userId)) {
          await finishNotificationById(notificationId, 'forced-task-deadline-refresh-closed');
        } else {
          if (pendingDeadlineRead.current !== null) {
            pendingDeadlineRead.current = null;
            setDeadlineChangeRequestLoading(false);
            setDeadlineReadFailed(false);
            setDeadlineChangeDueAt(toTimeZoneDateTimeInput(latest.requestedDueAt, timeZoneId));
          }
          setDeadlineChangeRequest(latest);
        }
      } catch (error) {
        if (!disposed && isHttpErrorStatus(error, 404)) {
          try { await finishNotificationById(notificationId, 'forced-task-deadline-change-unavailable'); } catch { /* Keep the draft if the notification cannot be closed. */ }
        }
      } finally {
        running = false;
        if (!disposed && requested) schedule();
      }
    };
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, 100);
    };
    const handleReconnect = (event: Event) => {
      const detail = (event as CustomEvent<UserNotificationsChangedDetail>).detail;
      if (isTaskJournalRealtimeChange(detail)) schedule();
    };
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
    window.addEventListener(TASK_JOURNAL_EVENT, schedule);
    window.addEventListener(USER_NOTIFICATIONS_EVENT, handleReconnect);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
      window.removeEventListener(TASK_JOURNAL_EVENT, schedule);
      window.removeEventListener(USER_NOTIFICATIONS_EVENT, handleReconnect);
    };
  }, [current?.id, currentDeadlineChangeRequestId, currentDeadlineChangeTaskId, currentDeadlineReviewerId, deadlineChangeSaving, deadlineReadAttempt, decisionKind, finishNotificationById, timeZoneId, userId]);

  useEffect(() => {
    if (!current || decisionKind !== 'approvalRequest' || !current.taskId) {
      approvalDraftRef.current = null;
      setLatestApprovalTask(null);
      setApprovalConflict(false);
      setApprovalTask(null);
      setApprovalTaskLoading(false);
      setApprovalUnavailable(false);
      setApprovalFiles([]);
      setApprovalFilesLoading(false);
      setApprovalFilesError(null);
      setApprovalFileDownloadingId(null);
      setApprovalRevisionText('');
      setApprovalRevisionDueAt('');
      setApprovalError(null);
      setApprovalSaving(null);
      return;
    }

    let cancelled = false;
    const draftKey = `${current.id}:${current.taskId}:${currentApprovalParticipantId ?? current.eventKey}`;
    if (approvalDraftRef.current?.key !== draftKey) {
      approvalDraftRef.current = { key: draftKey, dueAtEdited: false };
      setApprovalConflict(false);
      setApprovalRevisionText('');
      setApprovalRevisionDueAt('');
      setApprovalSaving(null);
    }
    const draft = approvalDraftRef.current;
    setApprovalTaskLoading(true);
    setApprovalUnavailable(false);
    setApprovalTask(null);
    setApprovalError(null);

    const notificationId = current.id;
    const readVersion = ++approvalReadVersionRef.current;
    const closeStaleApproval = async (reason: string) => {
      setApprovalUnavailable(true);
      try {
        await finishNotificationById(notificationId, reason);
      } catch {
        if (!cancelled) setApprovalError('Не удалось закрыть уведомление о неактуальной задаче. Повторите попытку.');
      }
    };
    apiService.getTaskJournalItem(current.taskId)
      .then(async (task) => {
        if (cancelled || readVersion !== approvalReadVersionRef.current) return;
        // Only recognized inactive states are conclusive; unknown or missing states retain the prompt.
        if (isResolvedApprovalTask(task)) {
          await closeStaleApproval('forced-task-approval-processed');
          return;
        }
        presentApprovalTask(task);
        if (!draft.dueAtEdited) setApprovalRevisionDueAt(getDefaultRevisionDueAtInput(draft.presented ?? task, timeZoneId));
      })
      .catch(async (error) => {
        if (cancelled || readVersion !== approvalReadVersionRef.current) return;
        if (isHttpErrorStatus(error, 404)) {
          await closeStaleApproval('forced-task-approval-unavailable');
        } else {
          setApprovalError(extractDisplayErrorMessage(error, 'Не удалось загрузить задачу для согласования.'));
        }
      })
      .finally(() => { if (!cancelled && readVersion === approvalReadVersionRef.current) setApprovalTaskLoading(false); });

    // Keep the displayed files with their result when the notification list refreshes.
    const needFiles = !draft.filesLoaded || !draft.presented;
    setApprovalFilesLoading(needFiles);
    if (needFiles) {
      draft.filesLoaded = false;
      setApprovalFiles([]);
      setApprovalFilesError(null);
      setApprovalFileDownloadingId(null);
      apiService.getTaskJournalFiles(current.taskId, { latestOnly: true })
        .then((files) => {
          if (cancelled) return;
          draft.filesLoaded = true;
          setApprovalFiles(files);
        })
        .catch((error) => { if (!cancelled) setApprovalFilesError(extractDisplayErrorMessage(error, 'Не удалось загрузить вложения задачи.')); })
        .finally(() => { if (!cancelled) setApprovalFilesLoading(false); });
    }

    return () => {
      cancelled = true;
    };
  }, [current?.id, current?.taskId, current, currentApprovalParticipantId, decisionKind, finishNotificationById, timeZoneId, presentApprovalTask]);

  useEffect(() => {
    const notificationId = current?.id;
    const taskId = current?.taskId;
    if (decisionKind !== 'approvalRequest' || !notificationId || !taskId || approvalSaving) return;
    let disposed = false;
    let running = false;
    let requested = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (disposed) return;
      if (running) { requested = true; return; }
      running = true;
      requested = false;
      const readVersion = ++approvalReadVersionRef.current;
      try {
        const task = await apiService.getTaskJournalItem(taskId);
        if (disposed || readVersion !== approvalReadVersionRef.current) return;
        if (isResolvedApprovalTask(task)) {
          setApprovalUnavailable(true);
          try { await finishNotificationById(notificationId, 'forced-task-approval-processed'); }
          catch { if (!disposed) setApprovalError('Не удалось закрыть уведомление о неактуальной задаче. Повторите попытку.'); }
        } else {
          setApprovalUnavailable(false);
          presentApprovalTask(task);
        }
      } catch (error) {
        if (disposed || readVersion !== approvalReadVersionRef.current) return;
        if (isHttpErrorStatus(error, 404)) {
          setApprovalUnavailable(true);
          try { await finishNotificationById(notificationId, 'forced-task-approval-unavailable'); }
          catch { if (!disposed) setApprovalError('Не удалось закрыть уведомление о неактуальной задаче. Повторите попытку.'); }
        } else if (!disposed) {
          setApprovalTask(null);
          setApprovalError(extractDisplayErrorMessage(error, 'Не удалось обновить задачу для согласования.'));
        }
      } finally {
        running = false;
        if (!disposed && readVersion === approvalReadVersionRef.current) setApprovalTaskLoading(false);
        if (!disposed && requested) schedule();
      }
    };
    const schedule = () => {
      // A change invalidates an older read immediately, before the debounce expires.
      approvalReadVersionRef.current += 1;
      setApprovalTaskLoading(true);
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = undefined; void refresh(); }, 100);
    };
    window.addEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
    window.addEventListener(TASK_JOURNAL_EVENT, schedule);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener(TASK_JOURNAL_REALTIME_EVENT, schedule);
      window.removeEventListener(TASK_JOURNAL_EVENT, schedule);
    };
  }, [current?.id, current?.taskId, decisionKind, approvalSaving, finishNotificationById, presentApprovalTask]);

  const finishCurrentNotification = async (reason: string) => {
    if (!current) return false;
    return finishNotificationById(current.id, reason);
  };

  const acknowledge = async (openTask = false) => {
    if (!current || acknowledgingId) return;

    const owner = captureNotificationAction();
    if (!owner) {
      setAcknowledgeError('Не удалось подтвердить текущую сессию. Повторите попытку.');
      return;
    }
    setAcknowledgingId(current.id);
    setAcknowledgeError(null);
    try {
      const acknowledged = await finishCurrentNotification('forced-task-action-read');
      if (!acknowledged || !owner.isCurrent()) return;
      if (openTask && current.taskId && onOpenTask) {
        onOpenTask(current.taskId);
      }
    } catch (error) {
      if (!owner.isCurrent() || currentNotificationIdRef.current !== current.id) return;
      setAcknowledgeError(extractDisplayErrorMessage(error, 'Не удалось отметить уведомление прочитанным. Повторите попытку.'));
      console.error('Failed to acknowledge task action message.', error);
    } finally {
      if (owner.isCurrent()) setAcknowledgingId(null);
    }
  };

  const snoozeCurrent = (minutes: number) => {
    if (!current) return;

    if (!snoozeForcedTaskActions(userId, [
      getForcedTaskNotificationSnoozeKey(current.id),
      currentItem ? getQueueItemActionSnoozeKey(currentItem) : null,
    ], minutes)) {
      setSnoozeError('Не удалось отложить: хранилище браузера недоступно.');
      return;
    }
    setSnoozeError(null);
    setItems((previous) => previous.filter((item) => item.notification.id !== current.id));
    emitUserNotificationsChanged({
      source: 'system',
      reason: 'forced-task-action-snoozed',
      notificationId: current.id,
    });
  };

  const openCurrentTask = () => {
    if (!current?.taskId || !onOpenTask || !currentItem) {
      return;
    }

    if (currentItem.rule.action === 'acknowledge') {
      void acknowledge(true);
      return;
    }

    snoozeCurrent(FORCED_TASK_OPEN_SNOOZE_MINUTES);
    onOpenTask(current.taskId);
  };

  const downloadApprovalFile = async (file: TaskJournalFile) => {
    const taskId = current?.taskId;
    const notificationId = current?.id;
    if (!taskId || !notificationId || approvalFileDownloadingId !== null) return;
    const owner = captureNotificationAction();
    if (!owner) return;
    const isCurrent = () => owner.isCurrent() && currentNotificationIdRef.current === notificationId;

    setApprovalFileDownloadingId(file.id);
    setApprovalFilesError(null);
    try {
      const response = await apiService.downloadTaskJournalFile(taskId, file.id);
      if (!isCurrent()) return;
      downloadBlob(response.fileName || file.originalFileName, response.blob);
    } catch (error) {
      if (isCurrent()) setApprovalFilesError(extractDisplayErrorMessage(error, 'Не удалось скачать вложение задачи.'));
    } finally {
      if (isCurrent()) setApprovalFileDownloadingId(null);
    }
  };

  const finishReassignedDeadlineOnForbidden = async (error: unknown, taskId: number, requestId: number, isCurrent: () => boolean): Promise<boolean> => {
    if (!current || !isHttpErrorStatus(error, 403)) return false;
    try {
      const latestRequest = await apiService.getTaskJournalDeadlineChangeRequest(taskId, requestId);
      if (isCurrent() && latestRequest && isFormerDeadlineReviewer(currentDeadlineReviewerId, latestRequest, userId)) {
        await finishCurrentNotification('forced-task-deadline-reviewer-changed');
        return true;
      }
    } catch {
      // Keep the original error and the user's input if the status cannot be confirmed.
    }
    return false;
  };

  const retireAppliedDeadline = async () => {
    const request = deadlineChangeRequest;
    if (deadlineChangeSaving || !request?.canSupersedeAppliedRequest || !current?.id
      || current.taskId !== request.taskJournalItemId || currentDeadlineChangeRequestId !== request.id) return;
    const owner = captureNotificationAction();
    if (!owner) return;
    const notificationId = current.id;
    setDeadlineChangeSaving('supersede');
    setDeadlineChangeError(null);
    try {
      const result = await apiService.supersedeAppliedDeadlineRequest(request.taskJournalItemId, request.id);
      if (!owner.isCurrent() || currentNotificationIdRef.current !== notificationId) return;
      if (result.id !== request.id || result.taskJournalItemId !== request.taskJournalItemId || result.status !== 'superseded') {
        setDeadlineChangeError('Сервер не подтвердил снятие запроса. Обновите задачу.');
        return;
      }
      await finishNotificationById(notificationId, 'forced-task-deadline-superseded');
    } catch (error) {
      if (owner.isCurrent() && currentNotificationIdRef.current === notificationId) {
        setDeadlineChangeError(extractDisplayErrorMessage(error, 'Не удалось снять запрос. Откройте задачу и проверьте срок.'));
      }
    } finally {
      if (owner.isCurrent()) setDeadlineChangeSaving(null);
    }
  };

  const approveDeadlineChange = async () => {
    if (!current || deadlineChangeSaving) return;

    const taskId = current.taskId;
    const requestId = getDeadlineChangeRequestId(current);
    if (!taskId || !requestId) {
      setDeadlineChangeError('Не удалось определить задачу или запрос переноса срока.');
      return;
    }

    if (!deadlineChangeDueAt) {
      setDeadlineChangeError('Укажите дату и время нового срока.');
      return;
    }

    const isCurrent = captureDecision();
    if (!isCurrent) return;
    setDeadlineChangeSaving('approve');
    setDeadlineChangeError(null);
    try {
      await apiService.approveTaskJournalDeadlineChangeRequest(taskId, requestId, {
        approvedDueAt: fromTimeZoneDateTimeInput(deadlineChangeDueAt, timeZoneId),
        comment: deadlineChangeComment.trim() || null,
      });
      if (isCurrent()) await finishCurrentNotification('forced-task-deadline-change-approved');
    } catch (error) {
      if (!isCurrent() || await finishReassignedDeadlineOnForbidden(error, taskId, requestId, isCurrent)) return;
      if (isCurrent()) setDeadlineChangeError(extractDisplayErrorMessage(error, 'Не удалось согласовать перенос срока.'));
    } finally {
      if (isCurrent()) setDeadlineChangeSaving(null);
    }
  };

  const rejectDeadlineChange = async () => {
    if (!current || deadlineChangeSaving) return;

    const taskId = current.taskId;
    const requestId = getDeadlineChangeRequestId(current);
    if (!taskId || !requestId) {
      setDeadlineChangeError('Не удалось определить задачу или запрос переноса срока.');
      return;
    }

    const comment = deadlineChangeComment.trim();
    if (!comment) {
      setDeadlineChangeError('Укажите причину отказа в переносе срока.');
      return;
    }

    const isCurrent = captureDecision();
    if (!isCurrent) return;
    setDeadlineChangeSaving('reject');
    setDeadlineChangeError(null);
    try {
      await apiService.rejectTaskJournalDeadlineChangeRequest(taskId, requestId, { comment });
      if (isCurrent()) await finishCurrentNotification('forced-task-deadline-change-rejected');
    } catch (error) {
      if (!isCurrent() || await finishReassignedDeadlineOnForbidden(error, taskId, requestId, isCurrent)) return;
      if (isCurrent()) setDeadlineChangeError(extractDisplayErrorMessage(error, 'Не удалось отклонить перенос срока.'));
    } finally {
      if (isCurrent()) setDeadlineChangeSaving(null);
    }
  };

  // The notification can refer to a previous order or to a participant replaced during revision.
  const approvalParticipant = approvalTask
    ? getOrderedApprovers(approvalTask).find((item) => item.approvalStatus !== 'approved') ?? null : null;
  const latestParticipant = latestApprovalTask
    ? getOrderedApprovers(latestApprovalTask).find((item) => item.approvalStatus !== 'approved') ?? null : null;
  const approvalRestriction = approvalTask && latestApprovalTask
    ? getApprovalRestriction(latestApprovalTask, latestParticipant, userId)
      ?? getApprovalRestriction(approvalTask, approvalParticipant, userId)
      ?? (approvalParticipant?.id !== latestParticipant?.id ? 'Этап согласования изменился. Откройте задачу и перечитайте результат.' : null)
    : null;
  const approvalDecisionDisabled = Boolean(approvalSaving || approvalTaskLoading || approvalFilesLoading || approvalUnavailable
    || !approvalTask || !latestApprovalTask || approvalTask.id !== current?.taskId || isResolvedApprovalTask(approvalTask)
    || approvalRestriction || approvalConflict);

  const approveTaskApprovalRequest = async (finalAction?: 'complete' | 'returnToAssignee') => {
    if (!current || !approvalTask || approvalDecisionDisabled || !approvalParticipant?.id) return;

    const taskId = current.taskId;
    if (!taskId) {
      setApprovalError('Не удалось определить задачу для согласования.');
      return;
    }

    const savingKey = finalAction === 'complete'
      ? 'approveComplete'
      : finalAction === 'returnToAssignee'
        ? 'approveReturn'
        : 'approve';
    const isCurrent = captureDecision();
    if (!isCurrent) return;
    setApprovalSaving(savingKey);
    setApprovalError(null);
    try {
      await apiService.updateTaskJournalApproval(
        taskId,
        'approved',
        approvalTask?.result?.trim() || undefined,
        approvalParticipant.id,
        finalAction,
        undefined,
        approvalTask.updatedAt ?? null,
      );
      if (isCurrent()) await finishCurrentNotification('forced-task-approval-approved');
    } catch (error) {
      if (!isCurrent()) return;
      if (isHttpErrorStatus(error, 409)) setApprovalConflict(true);
      else setApprovalError(extractDisplayErrorMessage(error, 'Не удалось согласовать задачу.'));
    } finally {
      if (isCurrent()) setApprovalSaving(null);
    }
  };

  const returnTaskApprovalToRevision = async () => {
    if (!current || !approvalTask || approvalDecisionDisabled || !approvalParticipant?.id) return;

    const taskId = current.taskId;
    if (!taskId) {
      setApprovalError('Не удалось определить задачу для согласования.');
      return;
    }

    const resolution = approvalRevisionText.trim();
    if (!resolution) {
      setApprovalError('Укажите, что нужно исправить перед возвратом задачи на доработку.');
      return;
    }

    const revisionDueAt = approvalRevisionDueAt ? fromTimeZoneDateTimeInput(approvalRevisionDueAt, timeZoneId) : undefined;
    const isCurrent = captureDecision();
    if (!isCurrent) return;
    setApprovalSaving('revision');
    setApprovalError(null);
    try {
      await apiService.updateTaskJournalApproval(
        taskId,
        'revisionRequested',
        resolution,
        approvalParticipant.id,
        undefined,
        revisionDueAt,
        approvalTask.updatedAt ?? null,
      );
      if (isCurrent()) await finishCurrentNotification('forced-task-approval-revision');
    } catch (error) {
      if (!isCurrent()) return;
      if (isHttpErrorStatus(error, 409)) setApprovalConflict(true);
      else setApprovalError(extractDisplayErrorMessage(error, 'Не удалось вернуть задачу на доработку.'));
    } finally {
      if (isCurrent()) setApprovalSaving(null);
    }
  };

  if (!current || !decisionKind) {
    return null;
  }

  if (decisionKind === 'courtHearing') {
    const caseId = current.objectId ?? readPositiveInteger(currentMetadata.clientCaseId);
    const queueCountText = items.length > 1 ? `Еще обязательных уведомлений: ${items.length - 1}` : null;
    const openCaseTasks = async () => {
      if (!caseId || !onOpenCaseTasks || acknowledgingId) return;
      const owner = captureNotificationAction();
      if (!owner) return;
      setAcknowledgingId(current.id);
      setAcknowledgeError(null);
      try {
        const acknowledged = await finishCurrentNotification('forced-court-hearing-read');
        if (acknowledged && owner.isCurrent()) onOpenCaseTasks(caseId);
      } catch (error) {
        if (!owner.isCurrent() || currentNotificationIdRef.current !== current.id) return;
        setAcknowledgeError(extractDisplayErrorMessage(error, 'Не удалось отметить уведомление прочитанным. Повторите попытку.'));
        console.error('Failed to acknowledge court hearing message.', error);
      } finally {
        if (owner.isCurrent()) setAcknowledgingId(null);
      }
    };

    return (
      <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-950/60 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6" role="dialog" aria-modal="true" aria-labelledby="forced-court-hearing-title" data-testid="forced-court-hearing-prompt">
        <div className="max-h-[calc(100vh-2rem)] w-full max-w-[min(44rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border-2 border-rose-500 bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white shadow-sm">
              <AlertTriangle className="h-6 w-6" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-rose-700">Обязательная проверка</p>
              <h2 id="forced-court-hearing-title" className="mt-1 text-xl font-extrabold uppercase leading-snug text-slate-950">
                Внимание — назначено судебное заседание по делу
              </h2>
              <p className="mt-2 text-base font-bold text-rose-700">Проверьте задачи для юриста</p>
              {queueCountText ? <p className="mt-1 text-xs font-semibold text-slate-500">{queueCountText}</p> : null}
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3">
            <p className="font-semibold text-slate-900">{getTaskTitle(current)}</p>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">{current.bodyPreview}</p>
          </div>

          <p className="mt-3 text-sm leading-6 text-slate-600">
            CRM автоматически поставила ответственному задачу типа «Судебное заседание». Откройте задачи дела и проверьте подготовку юриста.
          </p>

          {acknowledgeError ? <p role="alert" className="mt-2 text-sm text-red-700">{acknowledgeError}</p> : null}

          <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => void acknowledge(false)}
              disabled={acknowledgingId === current.id}
              className="w-full rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 sm:w-auto"
            >
              Ознакомлен
            </button>
            {caseId && onOpenCaseTasks ? (
              <button
                type="button"
                onClick={() => void openCaseTasks()}
                disabled={acknowledgingId === current.id}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-rose-700 disabled:opacity-60 sm:w-auto"
              >
                {acknowledgingId === current.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />}
                Открыть задачи дела
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (currentItem?.rule.action === 'approvalDecision') {
    const participant = approvalParticipant;
    const resultText = approvalTask?.result?.trim() || current.bodyPreview || 'Результат по задаче не заполнен.';
    const isFinalApprover = Boolean(approvalTask && (approvalRestriction && latestApprovalTask
      ? isFinalApprovalParticipant(latestApprovalTask, latestParticipant)
      : isFinalApprovalParticipant(approvalTask, participant)));
    const queueCountText = items.length > 1 ? `Еще обязательных уведомлений: ${items.length - 1}` : null;
    const isSaving = Boolean(approvalSaving);

    return (
      <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-950/55 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6" role="dialog" aria-modal="true" aria-labelledby="forced-task-approval-title" data-testid="forced-task-approval-prompt">
        <div className="max-h-[calc(100vh-2rem)] w-full max-w-[min(48rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-emerald-200 bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-700">Согласование задачи</p>
              <h2 id="forced-task-approval-title" className="mt-2 text-xl font-semibold text-slate-950">
                У вас задача на согласовании
              </h2>
              {queueCountText ? (
                <p className="mt-1 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">
                  {queueCountText}
                </p>
              ) : null}
              <p className="mt-2 line-clamp-2 text-sm text-slate-600">{approvalTask?.title || getTaskTitle(current)}</p>
            </div>
            <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
              <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {approvalRestriction || approvalConflict ? 'Решение недоступно' : 'Требует решения'}
              </span>
              <SnoozeMenu disabled={isSaving || approvalTaskLoading} onSnooze={snoozeCurrent} />
              {snoozeError ? <p role="alert" className="text-sm text-red-700">{snoozeError}</p> : null}
            </div>
          </div>

          <div className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 sm:grid-cols-2">
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Согласующий</div>
              <div className="mt-1 font-semibold text-slate-900">{getParticipantDisplayName(participant) || 'Не указан'}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Исполнитель</div>
              <div className="mt-1 font-semibold text-slate-900">{approvalTask?.assigneeName || 'Не указан'}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Постановщик</div>
              <div className="mt-1 font-medium">{approvalTask?.authorName || 'Не указан'}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Срок задачи</div>
              <div className="mt-1 font-medium">{approvalTask?.dueAt ? formatDateTimeInTimeZone(approvalTask.dueAt, timeZoneId) : 'Не указан'}</div>
            </div>
          </div>

          {approvalTaskLoading ? (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-sm text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              Загружаем данные задачи...
            </div>
          ) : null}

          {approvalRestriction && !approvalTaskLoading && !approvalUnavailable ? (
            <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {approvalRestriction}
            </p>
          ) : null}
          {approvalTask?.description ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm leading-6 text-slate-700">
              <div className="mb-1 text-xs font-semibold uppercase text-slate-400">Описание задачи</div>
              <div className="whitespace-pre-wrap">{approvalTask.description}</div>
            </div>
          ) : null}

          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm leading-6 text-emerald-950">
            <div className="mb-1 text-xs font-semibold uppercase text-emerald-700">Результат исполнителя</div>
            <div className="whitespace-pre-wrap">{resultText}</div>
          </div>

          <section className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-3" aria-labelledby="forced-task-approval-files-title">
            <div className="flex items-center justify-between gap-3">
              <div id="forced-task-approval-files-title" className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                <FileText className="h-4 w-4 text-slate-500" />
                Вложения к задаче
              </div>
              {!approvalFilesLoading ? (
                <span className="text-xs font-medium text-slate-400">{approvalLatestFiles.length}</span>
              ) : null}
            </div>
            {approvalFilesLoading ? (
              <div className="mt-3 flex items-center gap-2 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Загружаем вложения...
              </div>
            ) : approvalLatestFiles.length > 0 ? (
              <div className="mt-3 space-y-2">
                {approvalLatestFiles.map((file) => (
                  <div key={file.id} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200">
                      <FileText className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-800" title={file.originalFileName}>
                        {file.originalFileName}
                      </div>
                      <div className="text-xs text-slate-500">
                        v{file.version} · {formatFileSize(file.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void downloadApprovalFile(file)}
                      disabled={approvalFileDownloadingId !== null}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-blue-600 transition hover:bg-blue-50 disabled:cursor-wait disabled:opacity-60"
                      aria-label={`Скачать файл ${file.originalFileName}`}
                      title="Скачать файл"
                    >
                      {approvalFileDownloadingId === file.id
                        ? <Loader2 className="h-4 w-4 animate-spin" />
                        : <Download className="h-4 w-4" />}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-3 text-sm text-slate-500">К задаче не приложены файлы.</div>
            )}
            {approvalFilesError ? <p className="mt-2 text-sm font-semibold text-rose-600">{approvalFilesError}</p> : null}
          </section>

          <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="forced-task-approval-revision-due-at">
            Срок доработки
          </label>
          <SystemDateInput
            id="forced-task-approval-revision-due-at"
            type="datetime-local"
            value={approvalRevisionDueAt}
            onChange={(event) => {
              if (approvalDraftRef.current) approvalDraftRef.current.dueAtEdited = true;
              setApprovalRevisionDueAt(event.target.value);
              if (approvalError) setApprovalError(null);
            }}
            className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
            disabled={isSaving || approvalTaskLoading || Boolean(approvalRestriction)}
            aria-label="Срок доработки"
          />
          <p className="mt-2 text-sm text-slate-500">
            Поле используется только при возврате на доработку. Если задача согласована, срок доработки не применяется.
          </p>

          <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="forced-task-approval-revision-comment">
            Комментарий для возврата на доработку
          </label>
          <textarea
            id="forced-task-approval-revision-comment"
            value={approvalRevisionText}
            onChange={(event) => {
              setApprovalRevisionText(event.target.value);
              if (approvalError) setApprovalError(null);
            }}
            className="mt-2 block w-full min-h-[104px] resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
            rows={4}
            placeholder="Если задача требует правок, укажите что именно нужно исправить."
            disabled={isSaving || approvalTaskLoading || Boolean(approvalRestriction)}
          />
          {approvalConflict ? <p role="alert" className="mt-2 text-sm font-semibold text-rose-600">
            Задача изменилась. Откройте её заново и перечитайте результат перед решением.
          </p> : null}
          {approvalError ? <p className="mt-2 text-sm font-semibold text-rose-600">{approvalError}</p> : null}
          {approvalUnavailable && approvalError ? <button type="button" disabled={Boolean(acknowledgingId)} onClick={() => void acknowledge()} className="mt-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-60">Повторить закрытие уведомления</button> : null}

          <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
            {current.taskId && onOpenTask ? (
              <button
                type="button"
                onClick={openCurrentTask}
                disabled={isSaving}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 sm:w-auto"
              >
                <ExternalLink className="h-4 w-4" />
                Открыть задачу
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void returnTaskApprovalToRevision()}
              disabled={approvalDecisionDisabled}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-orange-200 bg-white px-4 py-2.5 text-sm font-semibold text-orange-700 transition hover:bg-orange-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {approvalSaving === 'revision' ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
              Вернуть на доработку
            </button>
            {isFinalApprover ? (
              <>
                <button
                  type="button"
                  onClick={() => void approveTaskApprovalRequest('returnToAssignee')}
                  disabled={approvalDecisionDisabled}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
                >
                  {approvalSaving === 'approveReturn' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Согласовать и отправить исполнителю
                </button>
                <button
                  type="button"
                  onClick={() => void approveTaskApprovalRequest('complete')}
                  disabled={approvalDecisionDisabled}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
                >
                  {approvalSaving === 'approveComplete' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Согласовать и завершить
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void approveTaskApprovalRequest()}
                disabled={approvalDecisionDisabled}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
              >
                {approvalSaving === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Согласовать
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (currentItem?.rule.action === 'deadlineChangeDecision') {
    const requestedDueAt = deadlineChangeRequest?.requestedDueAt || notificationRequestedDueAt;
    const actualDueAt = deadlineChangeRequest?.actualDueAt;
    const currentDueAt = actualDueAt || deadlineChangeRequest?.currentDueAt || readString(currentMetadata.currentDueAt);
    const independent = deadlineChangeRequest?.requiresIndependentReviewer === true;
    const stale = Boolean(independent && actualDueAt && Date.parse(actualDueAt) !== Date.parse(deadlineChangeRequest!.currentDueAt));
    const noReviewer = independent && !deadlineChangeRequest?.reviewerUserId;
    const cannotDecide = independent && (deadlineChangeRequest?.reviewerUserId !== userId || deadlineChangeRequest?.requestedByUserId === userId);
    const applied = stale && Date.parse(currentDueAt) === Date.parse(requestedDueAt);
    const canRetire = noReviewer && applied && deadlineChangeRequest?.canSupersedeAppliedRequest === true;
    const formattedRequestedDueAt = requestedDueAt ? formatDateTimeInTimeZone(requestedDueAt, timeZoneId) : 'Не указано';
    const formattedCurrentDueAt = currentDueAt ? formatDateTimeInTimeZone(currentDueAt, timeZoneId) : 'Не указано';
    const requestedByName = deadlineChangeRequest?.requestedByName || readString(currentMetadata.requestedByName) || 'Не указано';
    const reviewerName = noReviewer ? 'Не назначен'
      : deadlineChangeRequest?.reviewerName || readString(currentMetadata.reviewerName) || 'Не указано';
    const reason = deadlineChangeRequest?.reason
      || readString(currentMetadata.reason)
      || current.bodyPreview
      || 'Причина переноса срока не указана.';
    const queueCountText = items.length > 1 ? `Еще обязательных уведомлений: ${items.length - 1}` : null;
    const isSaving = Boolean(deadlineChangeSaving) || deadlineChangeRequestLoading;

    return (
      <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-950/55 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6" role="dialog" aria-modal="true" aria-labelledby="forced-deadline-change-title" data-testid="forced-deadline-change-prompt">
        <div className="max-h-[calc(100vh-2rem)] w-full max-w-[min(46rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl border border-amber-200 bg-white p-4 shadow-2xl sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-700">Запрос переноса срока</p>
              <h2 ref={deadlineTitleRef} tabIndex={-1} id="forced-deadline-change-title" className="mt-2 text-xl font-semibold text-slate-950">
                У вас запросили перенос срока по задаче
              </h2>
              {queueCountText ? (
                <p className="mt-1 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">
                  {queueCountText}
                </p>
              ) : null}
              <NotificationTaskContext
                key={JSON.stringify([current.id, current.taskId, permissions.tasks?.canView,
                  permissions.clients?.canView, permissions.legalEntities?.canView, permissions.cases?.canView])}
                notification={current}
                permissions={permissions}
                fallbackTitle={getTaskTitle(current)}
              />
            </div>
            <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
              <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                <TimerReset className="h-3.5 w-3.5" />
                {canRetire ? 'Срок уже установлен' : noReviewer ? 'Нет согласующего'
                  : cannotDecide ? 'Ожидает решения' : deadlineReadFailed ? 'Запрос не загружен' : 'Требует решения'}
              </span>
              <SnoozeMenu disabled={isSaving} onSnooze={snoozeCurrent} />
              {snoozeError ? <p role="alert" className="text-sm text-red-700">{snoozeError}</p> : null}
            </div>
          </div>

          <div className="mt-5 grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 sm:grid-cols-2">
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Запросил</div>
              <div className="mt-1 font-semibold text-slate-900">{requestedByName}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">{independent ? 'Согласующий' : 'Постановщик'}</div>
              <div className="mt-1 font-semibold text-slate-900">{reviewerName}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Текущий срок</div>
              <div className="mt-1 font-medium text-slate-900">{formattedCurrentDueAt}</div>
            </div>
            <div>
              <div className="text-xs font-semibold uppercase text-slate-400">Запрошенный срок</div>
              <div className="mt-1 font-semibold text-blue-700">{formattedRequestedDueAt}</div>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-sm leading-6 text-amber-950">
            <span className="font-semibold">Причина переноса:</span> {reason}
          </div>

          {cannotDecide || stale ? (
            <p role="status" className="mt-3 text-sm font-medium text-amber-900">
              {applied ? 'Запрошенный срок уже установлен. ' : stale ? 'Срок задачи уже изменился. ' : ''}
              {canRetire ? 'Можно снять устаревший запрос без согласования и изменения даты. Для другой даты нужен новый запрос.'
                : noReviewer ? DEADLINE_REVIEWER_UNAVAILABLE_HINT
                : cannotDecide ? 'Этот запрос должен рассмотреть другой согласующий.'
                : 'Отклоните прежний запрос с указанием причины. Для другой даты нужен новый запрос.'}
            </p>
          ) : null}

          {deadlineReadFailed && !deadlineChangeRequest ? (
            <div role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              Не удалось загрузить запрос переноса. Дата и возможность согласования пока не подтверждены.
              <button
                type="button"
                className="mt-2 block rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold hover:bg-amber-100"
                onClick={() => setDeadlineReadAttempt((attempt) => attempt + 1)}
              >
                Повторить загрузку запроса
              </button>
            </div>
          ) : null}

          <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="forced-deadline-change-due-at">
            Новый срок задачи
          </label>
          <SystemDateInput
            id="forced-deadline-change-due-at"
            type="datetime-local"
            value={deadlineChangeDueAt}
            onChange={(event) => {
              setDeadlineChangeDueAt(event.target.value);
              if (deadlineChangeError) setDeadlineChangeError(null);
            }}
            className="mt-2 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
            disabled={isSaving || cannotDecide || stale || !deadlineChangeRequest}
            aria-label="Новый срок задачи"
          />
          <p className="mt-2 text-sm text-slate-500">
            {deadlineChangeRequestLoading
              ? 'Загружаем дату из сохраненного запроса...'
              : cannotDecide || stale || !deadlineChangeRequest ? null : 'По умолчанию указана дата, которую запросил исполнитель. Перед согласованием ее можно изменить.'}
          </p>

          <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="forced-deadline-change-comment">
            Комментарий к решению
          </label>
          <textarea
            id="forced-deadline-change-comment"
            value={deadlineChangeComment}
            onChange={(event) => {
              setDeadlineChangeComment(event.target.value);
              if (deadlineChangeError) setDeadlineChangeError(null);
            }}
            className="mt-2 block w-full min-h-[96px] resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-wait disabled:bg-slate-50"
            rows={4}
            placeholder="Для отказа укажите причину. Для согласования комментарий можно оставить пустым."
            disabled={isSaving || cannotDecide || !deadlineChangeRequest}
          />
          {deadlineChangeError ? <p className="mt-2 text-sm font-semibold text-rose-600">{deadlineChangeError}</p> : null}

          <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
            {current.taskId && onOpenTask ? (
              <button
                type="button"
                onClick={openCurrentTask}
                disabled={isSaving}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 sm:w-auto"
              >
                <ExternalLink className="h-4 w-4" />
                Открыть задачу
              </button>
            ) : null}
            {canRetire ? (
              <button
                type="button"
                onClick={() => void retireAppliedDeadline()}
                disabled={isSaving}
                className="rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
              >
                Снять запрос без изменения срока
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void rejectDeadlineChange()}
              disabled={isSaving || cannotDecide || !deadlineChangeRequest}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-white px-4 py-2.5 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {deadlineChangeSaving === 'reject' ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
              Отказать
            </button>
            <button
              type="button"
              onClick={() => void approveDeadlineChange()}
              disabled={isSaving || !deadlineChangeDueAt || cannotDecide || stale || !deadlineChangeRequest}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-wait disabled:opacity-60 sm:w-auto"
            >
              {deadlineChangeSaving === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              Согласовать перенос
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isOrdinaryCompletion = decisionKind === 'completed';
  const isCompleted = decisionKind === 'completedApproval' || decisionKind === 'completed';
  const content = isOrdinaryCompletion
    ? FORCED_TASK_ACKNOWLEDGEMENT_CONTENT.completed
    : isCompleted
      ? FORCED_TASK_ACKNOWLEDGEMENT_CONTENT.completedApproval
      : FORCED_TASK_ACKNOWLEDGEMENT_CONTENT.revision;
  const modalEyebrowClassName = isCompleted
    ? 'text-xs font-semibold uppercase tracking-[0.16em] text-emerald-600'
    : 'text-xs font-semibold uppercase tracking-[0.16em] text-orange-600';
  const infoClassName = isCompleted
    ? 'mt-2 text-sm leading-6 text-emerald-700'
    : 'mt-2 text-sm leading-6 text-slate-500';
  const buttonClassName = isCompleted
    ? 'w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto'
    : 'w-full rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto';
  const queueCountText = items.length > 1 ? `Еще обязательных уведомлений: ${items.length - 1}` : null;

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-slate-900/45 px-3 py-4 backdrop-blur-sm sm:items-center sm:px-4 sm:py-6" role="dialog" aria-modal="true" aria-labelledby="forced-task-revision-title" data-testid="forced-task-action-queue">
      <div className={`max-h-[calc(100vh-2rem)] w-full max-w-[min(42rem,calc(100vw-1.5rem))] overflow-y-auto rounded-2xl bg-white shadow-2xl ${isOrdinaryCompletion ? 'p-3 sm:p-4' : 'p-4 sm:p-6'}`}>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            {content.eyebrow ? <p className={modalEyebrowClassName}>{content.eyebrow}</p> : null}
            <h2 id="forced-task-revision-title" className={`${isOrdinaryCompletion ? '' : 'mt-2'} text-xl font-semibold text-slate-900`}>
              {content.title}
            </h2>
            {queueCountText ? (
              <p className="mt-1 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">
                {queueCountText}
              </p>
            ) : null}
            {decisionKind === 'completedApproval'
              ? <NotificationTaskContext key={JSON.stringify([current.id, current.taskId, permissions.tasks?.canView,
                  permissions.clients?.canView, permissions.legalEntities?.canView, permissions.cases?.canView])} notification={current} permissions={permissions} />
              : <p className="mt-2 line-clamp-2 text-sm text-slate-500">{getTaskTitle(current)}</p>}
            {content.description ? <p className="mt-2 text-sm leading-6 text-slate-600">{content.description}</p> : null}
          </div>
          <SnoozeMenu disabled={acknowledgingId === current.id} onSnooze={snoozeCurrent} />
        </div>
        {snoozeError ? <p role="alert" className="mt-2 text-sm text-red-700">{snoozeError}</p> : null}

        {acknowledgeError ? <p role="alert" className="mt-2 text-sm text-red-700">{acknowledgeError}</p> : null}

        <div className={`${isOrdinaryCompletion ? 'mt-3' : 'mt-5'} block text-sm font-semibold text-slate-700`}>
          {content.detailsTitle}
        </div>
        <div className={`mt-2 max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm leading-6 text-slate-700 shadow-sm ${isOrdinaryCompletion ? '' : 'min-h-[120px] sm:min-h-[150px]'}`} data-testid="forced-task-message-box">
          {decisionText}
        </div>
        {content.info ? <p className={infoClassName}>{content.info}</p> : null}

        <div className={`flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end ${isOrdinaryCompletion ? 'mt-3 gap-2' : 'mt-6 gap-3'}`}>
          {current.taskId && onOpenTask ? (
            <button
              type="button"
              onClick={openCurrentTask}
              disabled={acknowledgingId === current.id}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60 sm:w-auto"
            >
              <ExternalLink className="h-4 w-4" />
              {isOrdinaryCompletion ? 'К задаче' : 'Открыть задачу'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void acknowledge(false)}
            disabled={acknowledgingId === current.id}
            className={buttonClassName}
          >
            {acknowledgingId === current.id || loading ? <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 inline h-4 w-4" />}
            {content.primaryButton}
          </button>
        </div>
      </div>
    </div>
  );
}
