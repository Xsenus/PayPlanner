import { notifyTaskJournalSettingsChanged } from '../../services/realtimeNotifications';
import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemSelect } from '../ui/SystemSelect';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, Loader2, RefreshCcw, RotateCcw, Save, Search, ShieldCheck, X } from 'lucide-react';
import {
  apiService,
  normalizeTaskJournalSettings,
  type TaskJournalAutomationDiagnosticsDto,
  type TaskJournalAutomationPreviewCategory,
  type TaskJournalAutomationPreviewDetailsDto,
  type TaskJournalAutomationPreviewDto,
  type TaskJournalSettingsDto,
  type TaskOverdueEscalationSettings,
} from '../../services/api';
import { useToast } from '../../hooks/useToast';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { USER_TIME_ZONE_OPTIONS } from '../../utils/timeZoneOptions';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';
import {
  cloneDefaultTaskStickerStyles,
  getTaskStickerInlineStyle,
  normalizeTaskStickerStyles,
  TASK_STICKER_DEFINITIONS,
  type TaskStickerStyle,
} from '../../utils/taskStickerStyles';

const DEFAULT_ESCALATION: TaskOverdueEscalationSettings = { enabled: false, recipientMode: 'employee' };

const CASE_BILLING_RULES = [
  { key: 'courtHearingBillingClassification', label: 'При подготовке и ручном создании задачи «Судебное заседание»' },
  { key: 'courtAttendanceBillingClassification', label: 'При создании задачи на участие в заседании' },
  { key: 'caseFinalReportBillingClassification', label: 'При создании задачи на итоговый отчёт по делу' },
  { key: 'cancelledTaskBillingClassification', label: 'При отмене задачи' },
] as const;

function savedDeadlineSelection(settings: TaskJournalSettingsDto) {
  return new Set(settings.restrictExecutorDeadlineChanges && settings.deadlineChangeRestrictionMode === 'selected'
    ? settings.deadlineChangeRestrictedUserIds ?? [] : []);
}

function sameDeadlineIds(left: ReadonlySet<number>, right: ReadonlySet<number>) {
  return left.size === right.size && [...left].every(id => right.has(id));
}

function settingsForForm(response: TaskJournalSettingsDto): TaskJournalSettingsDto {
  const form: TaskJournalSettingsDto = {
    ...normalizeTaskJournalSettings(response),
    deadlineChangeRestrictionMode: response.deadlineChangeRestrictionMode ?? 'all',
    deadlineChangeRestrictedUserIds: response.deadlineChangeRestrictedUserIds ?? [],
    stickerStyles: normalizeTaskStickerStyles(response.stickerStyles),
  };
  // The viewer's effective restriction is calculated by the server, never edited here.
  delete form.executorDeadlineRestrictionApplies;
  return form;
}

const DEFAULT_SETTINGS: TaskJournalSettingsDto = {
  restrictExecutorEditing: true,
  allowExecutorDeadlineChangeRequests: true,
  restrictExecutorDeadlineChanges: false,
  deadlineChangeReviewerUserId: null,
  executorCompletionAllowedUserIds: [],
  requireCompletionApproval: false,
  completionApprovalRequiredUserIds: [],
  completionApprovalReviewerUserId: null,
  requireCompletionResult: true,
  dailyOverdueReminderEnabled: true,
  birthdayTaskAutomationEnabled: false,
  employeeBirthdayTaskAutomationEnabled: false,
  birthdayTaskLeadDays: 7,
  birthdayClientUseSelectedAssignee: false,
  birthdayTaskAssigneeUserId: null,
  birthdayTaskAssigneeUserName: '',
  caseFinalReportAssigneeUserId: null,
  caseFinalReportAssigneeUserName: '',
  courtEventLeaderUserId: null,
  courtEventLeaderUserName: '',
  allowAdminCompleteAnyTask: true,
  financialDocumentsResponsibleUserId: null,
  financialDocumentsResponsibleUserName: '',
  approvalDueDays: 5,
  taskCardWindowMode: 'legacy',
  approvalQuickActionMode: 'completionButton',
  contractTaskBillingMode: 'retainContractTasks',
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

const AUTOMATION_PREVIEW_DETAILS_PAGE_SIZE = 20;

const AUTOMATION_ACTIVITY_SOURCE_LABELS: Record<string, string> = {
  caseCreated: 'создание дела',
  task: 'задача',
  taskComment: 'комментарий к задаче',
  document: 'документ',
  courtEvent: 'судебное событие',
  responsibleView: 'просмотр ответственным',
  activityConfirmation: 'ручное подтверждение',
  controlCycleEnded: 'завершение предыдущего контроля',
};

const AUTOMATION_PREVIEW_CATEGORY_LABELS: Record<TaskJournalAutomationPreviewCategory, string> = {
  candidate: 'Пора создать контроль',
  criticalCandidate: 'Достигнут критический срок',
  activeTask: 'Есть активная задача',
  unassigned: 'Нет исполнителя',
  recentActivity: 'Было недавнее движение',
  excludedStatus: 'Исключены по статусу',
  disabled: 'Автоконтроль выключен',
  vacation: 'Ответственный в отпуске',
};

function formatAutomationPreviewDate(value?: string | null) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? value
    : parsed.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
}

function formatDiagnosticDate(value?: string | null) {
  if (!value) {
    return 'Еще не было';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function TaskStickerStyleEditor({
  title,
  style,
  disabled,
  onChange,
  onReset,
}: {
  title: string;
  style: TaskStickerStyle;
  disabled: boolean;
  onChange: (nextStyle: TaskStickerStyle) => void;
  onReset: () => void;
}) {
  const update = <K extends keyof TaskStickerStyle>(field: K, value: TaskStickerStyle[K]) => {
    onChange({ ...style, [field]: value });
  };

  const colorFields = [
    { key: 'backgroundColor' as const, label: 'Фон' },
    { key: 'textColor' as const, label: 'Текст' },
    { key: 'borderColor' as const, label: 'Рамка' },
  ];

  return (
    <article className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h6 className="text-sm font-semibold text-slate-800">{title}</h6>
          <span
            className="mt-2 inline-flex max-w-full rounded-full border px-2.5 py-1 text-[11px] font-semibold"
            style={getTaskStickerInlineStyle(style)}
            title={style.label}
          >
            <span className="truncate">{style.shortLabel}</span>
          </span>
        </div>
        <button
          type="button"
          onClick={onReset}
          disabled={disabled}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          title={`Сбросить оформление «${title}»`}
          aria-label={`Сбросить оформление «${title}»`}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Сбросить
        </button>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs font-medium text-slate-600">
          Полное название
          <input
            value={style.label}
            onChange={(event) => update('label', event.target.value)}
            disabled={disabled}
            maxLength={80}
            aria-label={`${title}: полное название`}
            className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm text-slate-800 outline-none focus:border-blue-400"
          />
        </label>
        <label className="text-xs font-medium text-slate-600">
          Короткое название
          <input
            value={style.shortLabel}
            onChange={(event) => update('shortLabel', event.target.value)}
            disabled={disabled}
            maxLength={30}
            aria-label={`${title}: короткое название`}
            className="mt-1 h-9 w-full rounded-lg border border-slate-200 px-2.5 text-sm text-slate-800 outline-none focus:border-blue-400"
          />
        </label>
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        {colorFields.map((field) => (
          <label key={field.key} className="text-xs font-medium text-slate-600">
            {field.label}
            <span className="mt-1 flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-2">
              <input
                type="color"
                value={style[field.key]}
                onChange={(event) => update(field.key, event.target.value)}
                disabled={disabled}
                aria-label={`${title}: ${field.label.toLowerCase()}`}
                className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
              />
              <span className="truncate font-mono text-[11px] uppercase text-slate-500">{style[field.key]}</span>
            </span>
          </label>
        ))}
      </div>
    </article>
  );
}

export function TaskJournalSettings({
  onOpenCase,
}: {
  onOpenCase?: (caseId: number, clientId?: number | null) => void;
} = {}) {
  const toast = useToast();
  const sectionId = useId();
  const [settings, setSettings] = useState<TaskJournalSettingsDto>(DEFAULT_SETTINGS);
  const [assignees, setAssignees] = useState<TaskJournalAssignee[]>([]);
  const [assigneeStatus, setAssigneeStatus] = useState<'ready' | 'failed' | 'retrying'>('ready');
  const approvalMode = settings.completionApprovalMode ?? (settings.requireCompletionApproval ? 'all' : 'off');
  const approvalEnabled = approvalMode !== 'off';
  const stageOrder = settings.completionApprovalStageOrder ?? 'keepOrder';
  const onRevision = settings.completionApprovalOnRevision ?? 'resume';
  const availableAssigneeIds = new Set(assignees.map((user) => user.id));
  const deadlineSelectionRef = useRef<HTMLFieldSetElement>(null);
  const [confirmedDeadlineIds, setConfirmedDeadlineIds] = useState<ReadonlySet<number>>(() => new Set<number>());
  const [deadlineDraft, setDeadlineDraft] = useState<Pick<TaskJournalSettingsDto,
    'restrictExecutorDeadlineChanges' | 'deadlineChangeRestrictionMode' | 'deadlineChangeRestrictedUserIds'> | null>(null);
  const selectedDeadlineIds = new Set(settings.deadlineChangeRestrictedUserIds ?? []);
  const selectDeadlineEmployees = settings.restrictExecutorDeadlineChanges && settings.deadlineChangeRestrictionMode === 'selected';
  // При сбое справочника можно сохранить только прежний непустой выбор. Сервер проверит активность сотрудников.
  const keepSavedDeadlineSelection = selectedDeadlineIds.size > 0 && sameDeadlineIds(selectedDeadlineIds, confirmedDeadlineIds);
  const missingDeadlineEmployee = selectDeadlineEmployees && (assigneeStatus === 'ready'
    ? !assignees.some(({ id }) => selectedDeadlineIds.has(id))
    : !keepSavedDeadlineSelection);
  const [escalationDepartments, setEscalationDepartments] = useState<Array<{ id: number; name: string }> | null>(null);
  const [escalationDepartmentsUnavailable, setEscalationDepartmentsUnavailable] = useState(false);
  const escalation = settings.overdueEscalation ?? DEFAULT_ESCALATION;
  const needsEscalationDepartments = escalation.enabled && escalation.recipientMode === 'department';
  const [taskRoles, setTaskRoles] = useState<Array<{ id: number; name: string }> | null>(null);
  const [taskRolesError, setTaskRolesError] = useState(false);
  const deadlineAdminRoles = taskRoles?.filter((role) => role.name.toLowerCase() === 'admin') ?? [];
  const deadlineExceptions = [
    { key: 'deadlineChangeAdminExceptionRoleIds', title: 'Поставил задачу себе' },
    { key: 'deadlineChangeAdminOtherAuthorRoleIds', title: 'Задачу поставил другой сотрудник' },
  ] as const;

  const loadTaskRoles = async () => {
    if (taskRoles !== null) return;
    setTaskRolesError(false);
    try {
      setTaskRoles(await apiService.getTaskObserverManagerRoles());
    } catch {
      setTaskRolesError(true);
    }
  };
  const setDeadlineSelection = (key: typeof deadlineExceptions[number]['key'] | 'deadlineChangeRestrictedUserIds', id: number, selected: boolean) => {
    if (key === 'deadlineChangeRestrictedUserIds') setDeadlineDraft(null);
    setSettings((current) => {
      const ids = new Set(current[key] ?? []);
      if (selected) ids.add(id);
      else ids.delete(id);
      return { ...current, [key]: [...ids] };
    });
  };
  const [diagnostics, setDiagnostics] = useState<TaskJournalAutomationDiagnosticsDto | null>(null);
  const [preview, setPreview] = useState<TaskJournalAutomationPreviewDto | null>(null);
  const [previewDetails, setPreviewDetails] = useState<TaskJournalAutomationPreviewDetailsDto | null>(null);
  const [previewDetailsCategory, setPreviewDetailsCategory] = useState<TaskJournalAutomationPreviewCategory | null>(null);
  const [previewDetailsSearchDraft, setPreviewDetailsSearchDraft] = useState('');
  const [previewDetailsSearch, setPreviewDetailsSearch] = useState('');
  const [previewDetailsError, setPreviewDetailsError] = useState<string | null>(null);
  const [previewDetailsRetry, setPreviewDetailsRetry] = useState<{
    category: TaskJournalAutomationPreviewCategory;
    append: boolean;
    search: string;
  } | null>(null);
  const [previewDetailsLoading, setPreviewDetailsLoading] = useState(false);
  const [previewDetailsLoadingMore, setPreviewDetailsLoadingMore] = useState(false);
  const previewDetailsRequestRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refreshDiagnostics = useCallback(async () => {
    setDiagnosticsLoading(true);
    try {
      const response = await apiService.getTaskJournalAutomationDiagnostics();
      setDiagnostics(response);
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось обновить диагностику автоконтроля дел.'), 'Автоконтроль дел');
    } finally {
      setDiagnosticsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    Promise.all([
      apiService.getTaskJournalSettings(),
      apiService.getTaskJournalAssignees().catch(() => null),
      apiService.getTaskJournalAutomationDiagnostics().catch(() => null),
    ])
      .then(([response, nextAssignees, nextDiagnostics]) => {
        if (active) {
          setSettings(settingsForForm(response));
          setDeadlineDraft(null);
          setConfirmedDeadlineIds(savedDeadlineSelection(response));
          setAssignees(nextAssignees ?? []);
          setAssigneeStatus(nextAssignees ? 'ready' : 'failed');
          setDiagnostics(nextDiagnostics);
        }
      })
      .catch((error) => {
        if (active) {
          setLoadFailed(true);
          toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить настройки журнала задач.'), 'Журнал задач');
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [loadAttempt, toast]);

  const retryAssignees = async () => {
    setAssigneeStatus('retrying');
    try {
      setAssignees(await apiService.getTaskJournalAssignees());
      setAssigneeStatus('ready');
    } catch {
      setAssigneeStatus('failed');
    }
  };

  useEffect(() => {
    if (!needsEscalationDepartments || escalationDepartments !== null) return;
    const controller = new AbortController();
    setEscalationDepartmentsUnavailable(false);
    void apiService.getDict('departments', { signal: controller.signal })
      .then((items) => {
        if (!controller.signal.aborted) setEscalationDepartments(items.filter((item) => item.isActive));
      })
      .catch(() => {
        if (!controller.signal.aborted) setEscalationDepartmentsUnavailable(true);
      });
    return () => controller.abort();
  }, [escalationDepartments, needsEscalationDepartments]);

  const changeEscalation = (patch: Partial<TaskOverdueEscalationSettings>) => setSettings((current) => ({
    ...current,
    overdueEscalation: { ...(current.overdueEscalation ?? DEFAULT_ESCALATION), ...patch },
  }));

  const escalationAssignees = needsEscalationDepartments
    ? assignees.filter((user) => escalation.departmentId != null && user.departmentId === escalation.departmentId)
    : assignees;

  const save = async () => {
    if (loading || loadFailed || saving) return;
    if (missingDeadlineEmployee) {
      setMessage(null);
      deadlineSelectionRef.current?.focus();
      toast.error(assigneeStatus === 'ready'
        ? 'Выберите хотя бы одного действующего сотрудника для запрета переноса срока.'
        : 'Для проверки запрета переноса срока загрузите список сотрудников.', 'Журнал задач');
      return;
    }
    if (approvalEnabled && !settings.completionApprovalReviewerUserId) {
      setMessage(null);
      toast.error('Выберите руководителя для согласования задач.', 'Журнал задач');
      return;
    }
    if (approvalEnabled && settings.completionApprovalBackupUserId && settings.completionApprovalBackupUserId === settings.completionApprovalReviewerUserId) {
      setMessage(null);
      toast.error('Выберите резервного согласующего, который отличается от руководителя.', 'Журнал задач');
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const response = await apiService.updateTaskJournalSettings({
        ...settings,
        deadlineChangeReviewerUserId: settings.deadlineChangeReviewerUserId ?? 0,
        // Hidden reviewer fields must not prevent disabling approval after a reviewer loses access.
        completionApprovalReviewerUserId: approvalEnabled ? settings.completionApprovalReviewerUserId : undefined,
        completionApprovalBackupUserId: approvalEnabled ? settings.completionApprovalBackupUserId ?? 0 : undefined,
        completionApprovalOrder: approvalEnabled ? settings.completionApprovalOrder ?? 'authorFirst' : undefined,
        completionApprovalStageOrder: approvalEnabled ? stageOrder : undefined,
        completionApprovalOnRevision: approvalEnabled ? onRevision : undefined,
      });
      const saved = settingsForForm(response);
      setSettings(saved);
      setConfirmedDeadlineIds(savedDeadlineSelection(saved));
      setDeadlineDraft(null);
      notifyTaskJournalSettingsChanged();
      void refreshDiagnostics();
      const savedDeadlineIds = new Set(saved.deadlineChangeRestrictedUserIds ?? []);
      if (Boolean(saved.restrictExecutorDeadlineChanges) !== Boolean(settings.restrictExecutorDeadlineChanges)
        || saved.deadlineChangeRestrictionMode !== settings.deadlineChangeRestrictionMode
        || !sameDeadlineIds(selectedDeadlineIds, savedDeadlineIds)) {
        setDeadlineDraft({
          restrictExecutorDeadlineChanges: settings.restrictExecutorDeadlineChanges,
          deadlineChangeRestrictionMode: settings.deadlineChangeRestrictionMode,
          deadlineChangeRestrictedUserIds: [...selectedDeadlineIds],
        });
        toast.error('Сервер не подтвердил настройки запрета переноса срока. В форме показаны сохранённые значения.', 'Журнал задач');
        return;
      }
      if (approvalEnabled && ((saved.completionApprovalStageOrder ?? 'keepOrder') !== stageOrder
        || (saved.completionApprovalOnRevision ?? 'resume') !== onRevision)) {
        toast.error('Сервер не подтвердил порядок согласования или правило доработки. Проверьте сохранённые значения.', 'Журнал задач');
        return;
      }
      if (CASE_BILLING_RULES.some(({ key }) => settings[key] !== undefined && saved[key] !== settings[key])) {
        toast.error('Сервер не подтвердил правила учёта задач по делу. Проверьте сохранённые значения.', 'Журнал задач');
        return;
      }
      setMessage('Настройки сохранены.');
      toast.success('Настройки журнала задач сохранены.', 'Журнал задач');
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось сохранить настройки журнала задач.'), 'Журнал задач');
    } finally {
      setSaving(false);
    }
  };

  const previewAutomationImpact = async () => {
    previewDetailsRequestRef.current += 1;
    setPreviewDetails(null);
    setPreviewDetailsCategory(null);
    setPreviewDetailsSearchDraft('');
    setPreviewDetailsSearch('');
    setPreviewDetailsError(null);
    setPreviewDetailsRetry(null);
    setPreviewDetailsLoading(false);
    setPreviewDetailsLoadingMore(false);
    setPreviewLoading(true);
    try {
      const response = await apiService.previewTaskJournalCaseAutomation(
        settings.caseInactivityDays,
        settings.caseInactivityEscalationDays,
        settings.caseInactivityDefaultAssigneeUserId ?? 0,
        settings.caseInactivityLimit,
      );
      setPreview(response);
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, 'Не удалось рассчитать влияние новых правил.'), 'Автоконтроль дел');
    } finally {
      setPreviewLoading(false);
    }
  };

  const closePreviewDetails = () => {
    previewDetailsRequestRef.current += 1;
    setPreviewDetails(null);
    setPreviewDetailsCategory(null);
    setPreviewDetailsSearchDraft('');
    setPreviewDetailsSearch('');
    setPreviewDetailsError(null);
    setPreviewDetailsRetry(null);
    setPreviewDetailsLoading(false);
    setPreviewDetailsLoadingMore(false);
  };

  const loadPreviewDetails = async (
    category: TaskJournalAutomationPreviewCategory,
    append = false,
    searchOverride?: string,
  ) => {
    if (!append && searchOverride === undefined && previewDetailsCategory === category && previewDetails) {
      closePreviewDetails();
      return;
    }

    const normalizedSearch = (searchOverride ?? (append ? previewDetailsSearch : '')).trim();
    const canPreserveCurrentDetails = previewDetailsCategory === category && previewDetails !== null;
    const requestId = previewDetailsRequestRef.current + 1;
    previewDetailsRequestRef.current = requestId;
    setPreviewDetailsCategory(category);
    setPreviewDetailsError(null);
    setPreviewDetailsRetry(null);
    if (append) {
      setPreviewDetailsLoadingMore(true);
    } else {
      if (searchOverride === undefined) {
        setPreviewDetailsSearchDraft('');
      }
      if (!canPreserveCurrentDetails) {
        setPreviewDetails(null);
        setPreviewDetailsSearch('');
      }
      setPreviewDetailsLoading(true);
    }

    try {
      const response = await apiService.getTaskJournalAutomationPreviewDetails({
        inactivityDays: preview?.inactivityDays ?? settings.caseInactivityDays,
        escalationDays: preview?.escalationDays ?? settings.caseInactivityEscalationDays,
        defaultAssigneeUserId: settings.caseInactivityDefaultAssigneeUserId ?? 0,
        category,
        ...(normalizedSearch ? { search: normalizedSearch } : {}),
        offset: append ? previewDetails?.items.length ?? 0 : 0,
        limit: AUTOMATION_PREVIEW_DETAILS_PAGE_SIZE,
      });
      if (previewDetailsRequestRef.current !== requestId) return;
      if (!append) {
        setPreviewDetailsSearch(normalizedSearch);
      }
      setPreviewDetails((current) => append && current?.category === response.category
        ? { ...response, items: current.items.concat(response.items) }
        : response);
    } catch (error) {
      if (previewDetailsRequestRef.current !== requestId) return;
      const errorMessage = extractDisplayErrorMessage(error, 'Не удалось загрузить дела выбранной категории.');
      setPreviewDetailsError(errorMessage);
      setPreviewDetailsRetry({ category, append, search: normalizedSearch });
      toast.error(errorMessage, 'Предварительный расчёт');
    } finally {
      if (previewDetailsRequestRef.current === requestId) {
        setPreviewDetailsLoading(false);
        setPreviewDetailsLoadingMore(false);
      }
    }
  };

  const previewDailyLimit = preview?.dailyLimit ?? settings.caseInactivityLimit;
  const previewNextRunCount = preview?.nextRunCandidateCount ?? Math.min(
    preview?.candidateCount ?? 0,
    previewDailyLimit,
  );
  const previewDeferredByLimitCount = preview?.deferredByLimitCount ?? Math.max(
    0,
    (preview?.candidateCount ?? 0) - previewDailyLimit,
  );
  const diagnosticNextRunCount = diagnostics
    ? diagnostics.nextRunCandidateCount ?? Math.min(diagnostics.visibleCandidateCount, diagnostics.limit)
    : null;
  const diagnosticDeferredCount = diagnostics
    ? diagnostics.deferredByLimitCount ?? Math.max(0, diagnostics.visibleCandidateCount - diagnostics.limit)
    : null;
  const defaultAssigneeUnavailable = diagnostics?.defaultAssigneeUserId != null &&
    diagnostics.defaultAssigneeAvailable === false;

  return (
    <div className="rounded-3xl border border-gray-200 bg-white p-6 shadow-sm">
      <div className="mb-4">
        <h4 className="text-xl font-semibold text-gray-900">Журнал задач</h4>
        <nav aria-label="Разделы настроек журнала задач" className="mt-3 flex flex-wrap gap-2">
          {[
            { key: 'approval', label: 'Согласование результата' },
            { key: 'deadline', label: 'Перенос сроков' },
            { key: 'billing', label: 'Учёт задач' },
          ].map(({ key, label }) => (
            <button key={key} type="button" aria-controls={`${sectionId}-${key}`}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50"
              onClick={() => {
                const section = document.getElementById(`${sectionId}-${key}`);
                section?.focus({ preventScroll: true });
                section?.scrollIntoView?.({ block: 'start' });
              }}>
              {label}
            </button>
          ))}
        </nav>
      </div>

      <div className="space-y-3">
        {loadFailed && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Настройки не загружены. Сохранение недоступно.
            <button type="button" onClick={() => setLoadAttempt(value => value + 1)} className="font-semibold underline">
              Повторить загрузку
            </button>
          </div>
        )}
        <section className="rounded-2xl border border-rose-200 bg-rose-50/60 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Ответственный за счета, акты и договоры</h5>
          <p className="mt-1 text-gray-600">Этот сотрудник контролирует очередь платных задач без счёта и автоматически подставляется ответственным при подготовке счёта из журнала задач.</p>
          <label className="mt-3 block max-w-xl">
            <span className="text-sm font-medium text-gray-700">Ответственный сотрудник</span>
            <SystemSelect
              aria-label="Ответственный за счета, акты и договоры"
              value={settings.financialDocumentsResponsibleUserId ?? ''}
              onChange={(event) => setSettings((prev) => ({
                ...prev,
                financialDocumentsResponsibleUserId: event.target.value ? Number(event.target.value) : null,
              }))}
              disabled={loading || saving}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            >
              <option value="">Не назначен</option>
              {assignees.map((assignee) => (
                <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
              ))}
            </SystemSelect>
          </label>
        </section>

        <section id={`${sectionId}-billing`} tabIndex={-1} aria-label="Учёт задач" className="scroll-mt-20 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Учёт задач по договору</h5>
          <label className="mt-3 block max-w-xl">
            <span className="text-sm font-medium text-gray-700">Изменение учёта договорных задач</span>
            <SystemSelect
              aria-label="Изменение учёта договорных задач"
              value={settings.contractTaskBillingMode ?? 'retainContractTasks'}
              onChange={(event) => setSettings((prev) => ({
                ...prev,
                contractTaskBillingMode: event.target.value === 'allowFutureClassification'
                  ? 'allowFutureClassification'
                  : 'retainContractTasks',
              }))}
              disabled={loading || saving}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="retainContractTasks">Не менять учёт договорных задач</option>
              <option value="allowFutureClassification">Разрешить менять учёт без изменения договора</option>
            </SystemSelect>
          </label>
          <p className="mt-2 text-xs text-gray-600">По умолчанию задачи по существующему договору пропускаются при смене учёта. Если разрешить изменение, договор, его сумма, режим оплаты и прошлые начисления сохранятся. Задачи фиксированного договора не попадут в очередь отдельных счетов.</p>
          <p className="mt-1 text-xs text-gray-600">Задачи со счётом, оплатой или выплатой исполнителю сохраняются без изменений при любом режиме.</p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Учёт задач по делу</h5>
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={settings.allowActualInvoicesWithoutCase !== false}
              disabled={loading || loadFailed || saving}
              onChange={event => {
                const checked = event.target.checked;
                setSettings(current => ({ ...current, allowActualInvoicesWithoutCase: checked }));
              }} />
            Разрешать счета без дела по действующему договору с оплатой по факту
          </label>
          <p className="mt-1 text-xs text-gray-600">Для подготовки и привязки счёта выберите задачи одного клиента по одному договору. Задачи с делом оформляются отдельно.</p>
          <label className="mt-2 flex items-start gap-2">
            <input type="checkbox" checked={settings.requireContractOnTaskCreation !== false}
              disabled={loading || loadFailed || saving}
              onChange={event => {
                const checked = event.target.checked;
                setSettings(current => ({ ...current, requireContractOnTaskCreation: checked }));
              }} />
            Применять условия действующего договора при создании клиентской задачи по делу
          </label>
          <p className="mt-1 text-xs text-gray-600">Если у клиента есть заключённый договор, выберите его в мастере. При фиксированной оплате работа входит в договор, при оплате по факту ожидает счёта. Для внутренних задач без клиента и автоматических напоминаний действуют отдельные правила.</p>
          <div className="mt-2 grid gap-3 md:grid-cols-2">
            {CASE_BILLING_RULES.map(({ key, label }) => (
              <label key={key} className="min-w-0 font-medium">
                {label}
                <SystemSelect
                  aria-label={label}
                  value={settings[key] ?? ''}
                  disabled={loading || loadFailed || saving || settings[key] === undefined}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === 'billable' || value === 'internal') {
                      setSettings(current => ({ ...current, [key]: value }));
                    }
                  }}
                  className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal disabled:bg-gray-100"
                >
                  {settings[key] === undefined && <option value="" disabled>{loading ? 'Загрузка…' : 'Правило недоступно'}</option>}
                  <option value="billable">Платная задача</option>
                  <option value="internal">Внутренняя задача</option>
                </SystemSelect>
              </label>
            ))}
          </div>
          <p className="mt-2 text-xs text-gray-600">По умолчанию при закрытии дела задача на итоговый отчёт создаётся как внутренняя (неоплачиваемая).</p>
          <p className="mt-1 text-xs text-gray-600">Правила применяются, только если вид учёта ещё не выбран и у задачи нет финансовых связей. Ручной выбор имеет приоритет.</p>
          <p className="mt-1 text-xs text-gray-600">Сохранение настроек не пересчитывает существующие задачи и не создаёт счета.</p>
        </section>

        <div className="rounded-2xl border border-blue-100 bg-blue-50/60 p-3 text-sm text-gray-700">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="font-semibold text-gray-900">Окно карточки задачи</div>
              <div className="mt-1 text-gray-600">
                Администратор выбирает вид карточки сразу для всех сотрудников. Старая карточка остается доступной для быстрого возврата.
              </div>
            </div>
            <div className="inline-flex rounded-xl bg-white p-1 shadow-sm ring-1 ring-blue-100" role="group" aria-label="Окно карточки задачи">
              {([
                { value: 'legacy', label: 'Старая' },
                { value: 'modern', label: 'Новая' },
              ] as const).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setSettings((prev) => ({ ...prev, taskCardWindowMode: option.value }))}
                  disabled={loading || saving}
                  className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
                    settings.taskCardWindowMode === option.value
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-blue-50'
                  } disabled:cursor-not-allowed disabled:opacity-60`}
                  aria-pressed={settings.taskCardWindowMode === option.value}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <section className="rounded-2xl border border-sky-200 bg-sky-50/40 p-3 text-sm text-gray-700">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h5 className="font-semibold text-gray-900">Стикеры задач</h5>
              <p className="mt-1 max-w-3xl text-gray-500">
                Настройте единые названия и цвета меток приоритета и учёта в счёте. Оформление применяется для всех сотрудников в журнале, на доске и в карточках задач.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSettings((prev) => ({ ...prev, stickerStyles: cloneDefaultTaskStickerStyles() }))}
              disabled={loading || saving}
              className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-sky-200 bg-white px-3 text-xs font-semibold text-sky-700 transition hover:bg-sky-50 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
              Сбросить все
            </button>
          </div>

          {([
            { group: 'priority' as const, title: 'Приоритеты' },
            { group: 'billing' as const, title: 'Учёт в счёте' },
          ]).map((section) => (
            <div key={section.group} className="mt-4">
              <h6 className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">{section.title}</h6>
              <div className="grid gap-3 xl:grid-cols-2">
                {TASK_STICKER_DEFINITIONS
                  .filter((definition) => definition.group === section.group)
                  .map((definition) => (
                    <TaskStickerStyleEditor
                      key={definition.key}
                      title={definition.title}
                      style={settings.stickerStyles[definition.key]}
                      disabled={loading || saving}
                      onChange={(nextStyle) => setSettings((prev) => ({
                        ...prev,
                        stickerStyles: {
                          ...prev.stickerStyles,
                          [definition.key]: nextStyle,
                        },
                      }))}
                      onReset={() => {
                        const defaults = cloneDefaultTaskStickerStyles();
                        setSettings((prev) => ({
                          ...prev,
                          stickerStyles: {
                            ...prev.stickerStyles,
                            [definition.key]: defaults[definition.key],
                          },
                        }));
                      }}
                    />
                  ))}
              </div>
            </div>
          ))}
        </section>

        <div className="rounded-2xl border border-violet-200 bg-violet-50/50 p-3 text-sm text-gray-700">
          <div className="font-semibold text-gray-900">Действие кнопки завершения при согласовании</div>
          <div className="mt-1 text-gray-600">
            Выберите, как сотрудник принимает решение по задаче со статусом «На согласовании». Обычное завершение такой задачи блокируется в обоих режимах.
          </div>
          <div className="mt-3 grid gap-2 md:grid-cols-2" role="radiogroup" aria-label="Действие при согласовании задачи">
            {([
              {
                value: 'completionButton',
                title: 'Через кнопку «Завершить»',
                description: 'Зелёная кнопка открывает окно согласования. Отдельный значок решения не показывается.',
              },
              {
                value: 'separateButton',
                title: 'Отдельным значком согласования',
                description: 'Кнопка завершения неактивна, а решение открывается отдельным значком согласования.',
              },
            ] as const).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={settings.approvalQuickActionMode === option.value}
                onClick={() => setSettings((prev) => ({ ...prev, approvalQuickActionMode: option.value }))}
                disabled={loading || saving}
                className={`rounded-xl border p-3 text-left transition ${
                  settings.approvalQuickActionMode === option.value
                    ? 'border-violet-400 bg-white text-violet-950 shadow-sm ring-1 ring-violet-200'
                    : 'border-violet-100 bg-white/70 text-slate-700 hover:border-violet-300'
                } disabled:cursor-not-allowed disabled:opacity-60`}
              >
                <span className="block font-semibold">{option.title}</span>
                <span className="mt-1 block text-xs font-normal text-slate-500">{option.description}</span>
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.restrictExecutorEditing}
            onChange={(event) => setSettings((prev) => ({ ...prev, restrictExecutorEditing: event.target.checked }))}
            disabled={loading || saving}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <span>
            <span className="block font-semibold text-gray-900">Исполнитель открывает задачу только на просмотр</span>
            <span className="mt-1 block text-gray-500">Поля задачи, срок, участники и удаление доступны постановщику или администратору. Исполнитель по-прежнему может добавлять комментарии и файлы, а также отправлять результат на согласование.</span>
          </span>
        </label>

        <details className="rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-700"
          onToggle={(event) => { if (event.currentTarget.open) void loadTaskRoles(); }}>
          <summary className="cursor-pointer font-semibold text-gray-900">Руководящие роли для подбора наблюдателей</summary>
          <p className="mt-1 text-xs text-gray-500">Сотрудники с этими ролями отображаются в фильтре «Руководители».</p>
          {taskRolesError ? <p role="alert" className="text-xs text-red-700">Не удалось загрузить роли.</p> : null}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
            {taskRoles?.map((role) => (
              <label key={role.id} className="flex items-center gap-2">
                <SystemCheckbox
                  checked={settings.observerManagerRoleIds?.includes(role.id) ?? false}
                  disabled={saving || loading}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSettings((current) => {
                      const ids = new Set(current.observerManagerRoleIds ?? []);
                      if (checked) ids.add(role.id);
                      else ids.delete(role.id);
                      return { ...current, observerManagerRoleIds: [...ids] };
                    });
                  }}
                />
                {role.name}
              </label>
            ))}
          </div>
        </details>

        <label className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.dailyOverdueReminderEnabled}
            onChange={(event) => setSettings((prev) => ({ ...prev, dailyOverdueReminderEnabled: event.target.checked }))}
            disabled={loading || saving}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-amber-600 focus:ring-amber-500"
          />
          <span>
            <span className="block font-semibold text-gray-900">Ежедневно напоминать сотрудникам о просроченных задачах</span>
            <span className="mt-1 block text-gray-500">Один раз в день после входа CRM покажет сотруднику количество его просроченных задач и предложит сразу открыть их список.</span>
          </span>
        </label>

        <section className="rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-700">
          <label className="flex items-start gap-2 font-semibold text-gray-900">
            <SystemCheckbox
              checked={escalation.enabled}
              onChange={(event) => changeEscalation({ enabled: event.target.checked })}
              disabled={loading || saving}
            />
            Эскалация просроченных задач
          </label>
          <p className="mt-1 text-xs text-gray-500">
            Через 24 часа после срока CRM уведомит выбранного сотрудника. Если задача всё ещё просрочена, через 24 часа после первого уведомления CRM напомнит о ней один раз.
          </p>
          {escalation.enabled && (
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="block">Кому сообщать</span>
                <SystemSelect
                  value={escalation.recipientMode}
                  disabled={loading || saving}
                  onChange={(event) => changeEscalation({
                    recipientMode: event.target.value === 'department' ? 'department' : 'employee',
                    departmentId: null,
                    recipientUserId: null,
                  })}
                >
                  <option value="employee">Сотруднику</option>
                  <option value="department">Ответственному отдела</option>
                </SystemSelect>
              </label>
              {needsEscalationDepartments && (
                <label className="space-y-1">
                  <span className="block">Отдел</span>
                  <SystemSelect
                    value={escalation.departmentId ?? ''}
                    disabled={loading || saving || escalationDepartments === null}
                    onChange={(event) => changeEscalation({ departmentId: Number(event.target.value) || null, recipientUserId: null })}
                  >
                    <option value="">{escalationDepartmentsUnavailable ? 'Не удалось загрузить отделы' : 'Выберите отдел'}</option>
                    {escalation.departmentId != null && !escalationDepartments?.some((item) => item.id === escalation.departmentId) && (
                      <option value={escalation.departmentId}>Сохранённый отдел недоступен</option>
                    )}
                    {escalationDepartments?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </SystemSelect>
                </label>
              )}
              <label className="space-y-1">
                <span className="block">{needsEscalationDepartments ? 'Ответственный отдела' : 'Сотрудник'}</span>
                <SystemSelect
                  value={escalation.recipientUserId ?? ''}
                  disabled={loading || saving || (needsEscalationDepartments && !escalation.departmentId)}
                  onChange={(event) => changeEscalation({ recipientUserId: Number(event.target.value) || null })}
                >
                  <option value="">Выберите сотрудника</option>
                  {escalation.recipientUserId != null && !escalationAssignees.some((item) => item.id === escalation.recipientUserId) && (
                    <option value={escalation.recipientUserId}>Сохранённый сотрудник недоступен</option>
                  )}
                  {escalationAssignees.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </SystemSelect>
              </label>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-fuchsia-200 bg-fuchsia-50/70 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Поздравления с днём рождения</h5>
          <p className="mt-1 text-xs text-gray-500">CRM создаёт по одной задаче на человека в год. Дата задачи — день рождения, время — 10:00 в часовом поясе автоконтроля дел.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex items-start gap-2">
              <SystemCheckbox type="checkbox" checked={settings.birthdayTaskAutomationEnabled}
                onChange={(event) => setSettings((prev) => ({ ...prev, birthdayTaskAutomationEnabled: event.target.checked }))}
                disabled={loading || saving} className="mt-0.5 h-4 w-4" />
              <span>Поздравлять клиентов</span>
            </label>
            <label className="flex items-start gap-2">
              <SystemCheckbox type="checkbox" checked={settings.employeeBirthdayTaskAutomationEnabled}
                onChange={(event) => setSettings((prev) => ({ ...prev, employeeBirthdayTaskAutomationEnabled: event.target.checked }))}
                disabled={loading || saving} className="mt-0.5 h-4 w-4" />
              <span>Поздравлять сотрудников</span>
            </label>
            <label className="block">
              <span className="block text-xs font-medium">За сколько дней создать задачу</span>
              <input type="number" min={0} max={60} value={settings.birthdayTaskLeadDays}
                onChange={(event) => setSettings((prev) => ({ ...prev, birthdayTaskLeadDays: Math.min(60, Math.max(0, Number(event.target.value) || 0)) }))}
                disabled={loading || saving} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm" />
            </label>
            <label className="block">
              <span className="block text-xs font-medium">Кому назначать поздравление клиента</span>
              <SystemSelect aria-label="Кому назначать поздравление клиента" value={settings.birthdayClientUseSelectedAssignee ? 'selected' : 'responsible'}
                onChange={(event) => setSettings((prev) => ({ ...prev, birthdayClientUseSelectedAssignee: event.target.value === 'selected' }))}
                disabled={loading || saving || !settings.birthdayTaskAutomationEnabled}
                className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="responsible">Ответственному за клиента</option>
                <option value="selected">Выбранному сотруднику</option>
              </SystemSelect>
            </label>
            <label className="block sm:col-span-2">
              <span className="block text-xs font-medium">Ответственный за поздравления сотрудников и клиентов при выборе выше</span>
              <SystemSelect aria-label="Ответственный за поздравления сотрудников и клиентов" value={settings.birthdayTaskAssigneeUserId ?? ''}
                onChange={(event) => setSettings((prev) => ({ ...prev, birthdayTaskAssigneeUserId: event.target.value ? Number(event.target.value) : null }))}
                disabled={loading || saving || (!settings.employeeBirthdayTaskAutomationEnabled && !settings.birthdayClientUseSelectedAssignee)}
                className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                <option value="">Выберите сотрудника</option>
                {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.name}</option>)}
              </SystemSelect>
              <span className="mt-1 block text-xs text-gray-500">Нужен активный сотрудник. Если он станет недоступен, новые задачи не создаются до смены ответственного.</span>
            </label>
          </div>
        </section>

        <section className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Итоговый отчёт по закрытому делу</h5>
          <p className="mt-1 text-xs text-gray-600">При закрытии судебного дела CRM создаст отдельную задачу «Закрыть дело, сформировать отчёт» со сроком через 10 дней. Она останется открытой, даже когда остальные задачи дела завершатся автоматически.</p>
          <label className="mt-3 block">
            <span className="block text-xs font-medium">Ответственный за итоговые отчёты</span>
            <SystemSelect aria-label="Ответственный за итоговые отчёты" value={settings.caseFinalReportAssigneeUserId ?? ''}
              onChange={(event) => setSettings((prev) => ({ ...prev, caseFinalReportAssigneeUserId: event.target.value ? Number(event.target.value) : null }))}
              disabled={loading || saving}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">Выберите сотрудника</option>
              {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.name}</option>)}
            </SystemSelect>
          </label>
          <p className="mt-2 text-xs text-gray-600">Выбранному сотруднику нужен доступ ко всем делам. Пока он не назначен, закрытие судебного дела попросит настроить ответственного.</p>
        </section>

        <section className="rounded-xl border border-cyan-200 bg-cyan-50/50 p-3 text-sm text-gray-700">
          <h5 className="font-semibold text-gray-900">Уведомления руководителю по судебным делам</h5>
          <p className="mt-1 text-xs text-gray-600">При переносе заседания или фиксации судебного решения выбранный руководитель получит уведомление дополнительно к ответственным за дело.</p>
          <label className="mt-3 block">
            <span className="block text-xs font-medium">Общий руководитель</span>
            <SystemSelect aria-label="Руководитель для судебных уведомлений" value={settings.courtEventLeaderUserId ?? ''}
              onChange={(event) => setSettings((prev) => ({ ...prev, courtEventLeaderUserId: event.target.value ? Number(event.target.value) : null }))}
              disabled={loading || saving}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">Не назначен</option>
              {assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.name}</option>)}
            </SystemSelect>
          </label>
          <p className="mt-2 text-xs text-gray-600">Нужен доступ ко всем делам. Если руководитель не назначен или потеряет доступ, дополнительные уведомления ему не отправляются.</p>
        </section>

        <section id={`${sectionId}-approval`} tabIndex={-1} aria-label="Согласование результата" className="scroll-mt-20 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3 text-sm text-gray-700">
          <div className="mb-3 space-y-2 rounded-lg border border-slate-200 bg-white p-3">
            <label className="grid gap-1 font-semibold text-gray-900 sm:max-w-sm">
              Обязательное согласование результата
              <SystemSelect
                aria-label="Обязательное согласование результата"
                value={approvalMode}
                onChange={(event) => {
                  const mode = event.target.value as NonNullable<TaskJournalSettingsDto['completionApprovalMode']>;
                  setSettings((prev) => ({ ...prev, completionApprovalMode: mode, requireCompletionApproval: mode === 'all' }));
                }}
                disabled={loading || saving}
                className="form-input"
              >
                <option value="off">Выключено</option>
                <option value="all">Для всех</option>
                <option value="selected">Для выбранных сотрудников</option>
              </SystemSelect>
            </label>
            {approvalEnabled ? (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <label className="grid gap-1 text-sm text-gray-700">
                  Порядок выбора согласующего
                  <SystemSelect
                    aria-label="Порядок выбора согласующего"
                    value={settings.completionApprovalOrder ?? 'authorFirst'}
                    onChange={(event) => {
                      const order = event.target.value as TaskJournalSettingsDto['completionApprovalOrder'];
                      setSettings((prev) => ({ ...prev, completionApprovalOrder: order }));
                    }}
                    disabled={loading || saving}
                    className="form-input"
                  >
                    <option value="authorFirst">Постановщик, затем руководитель</option>
                    <option value="managerFirst">Руководитель, затем постановщик</option>
                    <option value="managerOnly">Руководитель без постановщика</option>
                  </SystemSelect>
                </label>
                <label className="grid gap-1 text-sm text-gray-700">
                  Руководитель для согласования задач
                  <SystemSelect
                    aria-label="Руководитель для согласования задач"
                    value={settings.completionApprovalReviewerUserId ?? ''}
                    onChange={(event) => setSettings((prev) => ({
                      ...prev, completionApprovalReviewerUserId: event.target.value ? Number(event.target.value) : null,
                    }))}
                    disabled={loading || saving}
                    className="form-input"
                  >
                    <option value="">Выберите руководителя</option>
                    {settings.completionApprovalReviewerUserId && !availableAssigneeIds.has(settings.completionApprovalReviewerUserId) ? (
                      <option value={settings.completionApprovalReviewerUserId} disabled>Назначенный руководитель недоступен</option>
                    ) : null}
                    {assignees.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                  </SystemSelect>
                </label>
                <label className="grid gap-1 text-sm text-gray-700">
                  Резервный согласующий
                  <SystemSelect
                    aria-label="Резервный согласующий"
                    value={settings.completionApprovalBackupUserId || ''}
                    onChange={(event) => {
                      const id = Number(event.target.value);
                      setSettings((prev) => ({ ...prev, completionApprovalBackupUserId: id || null }));
                    }}
                    disabled={loading || saving}
                    className="form-input"
                  >
                    <option value="">Без резервного согласующего</option>
                    {settings.completionApprovalBackupUserId && !availableAssigneeIds.has(settings.completionApprovalBackupUserId) ? (
                      <option value={settings.completionApprovalBackupUserId} disabled>Резервный согласующий недоступен</option>
                    ) : null}
                    {assignees.map((user) => (
                      <option key={user.id} value={user.id} disabled={user.id === settings.completionApprovalReviewerUserId}>{user.name}</option>
                    ))}
                  </SystemSelect>
                </label>
                <p className="text-gray-600 md:col-span-full">
                  Исполнители и отправитель результата не могут его согласовать. Если руководитель сдаёт работу за исполнителя,
                  CRM пропускает руководителя. Когда никто из основных согласующих не подходит, нужен доступный резервный.
                  Без него попросите исполнителя отправить результат самостоятельно или назначьте другого согласующего в настройках.
                </p>
                {settings.completionApprovalOrder === 'managerOnly' ? (
                  <p className="text-gray-600 md:col-span-full">
                    «Руководитель без постановщика» относится только к автоматическому выбору.
                    Резервный согласующий и ручные этапы сохраняются. Постановщик может участвовать в них,
                    если он не исполнитель и не отправляет результат.
                  </p>
                ) : null}
                <div className="grid gap-3 md:col-span-full md:grid-cols-2">
                  <label className="grid content-start gap-1 text-gray-700">
                    Порядок этапов согласования
                    <SystemSelect
                      aria-label="Порядок этапов согласования"
                      value={stageOrder}
                      onChange={(event) => {
                        const order = event.target.value as TaskJournalSettingsDto['completionApprovalStageOrder'];
                        setSettings((prev) => ({ ...prev, completionApprovalStageOrder: order }));
                      }}
                      disabled={loading || saving}
                      className="form-input"
                    >
                      <option value="keepOrder">Сохранить порядок из карточки</option>
                      <option value="requiredFirst">Сначала обязательный согласующий</option>
                    </SystemSelect>
                    <span className="text-xs text-gray-600">
                      {stageOrder === 'requiredFirst'
                        ? 'Если обязательный согласующий уже в очереди, CRM перенесёт его на первое место. Порядок остальных этапов сохранится.'
                        : 'Если обязательного согласующего ещё нет в очереди, CRM добавит его первым. Если он уже в очереди, его место сохранится.'}
                    </span>
                  </label>
                  <label className="grid content-start gap-1 text-gray-700">
                    После возврата на доработку
                    <SystemSelect
                      aria-label="После возврата на доработку"
                      value={onRevision}
                      onChange={(event) => {
                        const revision = event.target.value as TaskJournalSettingsDto['completionApprovalOnRevision'];
                        setSettings((prev) => ({ ...prev, completionApprovalOnRevision: revision }));
                      }}
                      disabled={loading || saving}
                      className="form-input"
                    >
                      <option value="resume">Продолжить согласование</option>
                      <option value="restart">Пройти все этапы заново</option>
                    </SystemSelect>
                    <span className="text-xs text-gray-600">
                      {onRevision === 'restart'
                        ? 'После повторной отправки все согласующие снова проверят результат, даже если уже одобрили его.'
                        : 'При неизменном составе участников CRM зачтёт пройденные этапы и продолжит с первого непройденного.'}
                    </span>
                  </label>
                </div>
              </div>
            ) : !loading && !loadFailed ? (
              <p className="text-sm text-gray-600">
                Выберите «Для всех» или «Для выбранных сотрудников», чтобы настроить руководителя, резервного согласующего,
                порядок этапов и повторное согласование после доработки.
              </p>
            ) : null}
            {approvalMode === 'selected' ? (
            <fieldset className="space-y-2 border-t border-slate-200 pt-2">
              <legend className="pr-2 font-semibold text-gray-900">Всегда согласовывать результат перед закрытием</legend>
              <p className="text-gray-600">Отметьте сотрудников, для задач которых нужно согласование, включая задачи, поставленные себе.</p>
              <div className="grid max-h-36 gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
                {assignees.map(({ id, name }) => (
                  <label key={id} className="flex min-w-0 items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5">
                    <SystemCheckbox
                      type="checkbox"
                      checked={settings.completionApprovalRequiredUserIds?.includes(id) ?? false}
                      onChange={({ target: { checked } }) => setSettings((prev) => ({
                        ...prev,
                        completionApprovalRequiredUserIds: checked
                          ? [...(prev.completionApprovalRequiredUserIds ?? []), id]
                          : prev.completionApprovalRequiredUserIds?.filter((userId) => userId !== id) ?? [],
                      }))}
                      disabled={loading || saving}
                    />
                    <span className="truncate">{name}</span>
                  </label>
                ))}
                {settings.completionApprovalRequiredUserIds?.filter((id) => !availableAssigneeIds.has(id)).map((id) => (
                  <label key={id} className="flex items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5">
                    <SystemCheckbox
                      type="checkbox"
                      checked
                      onChange={() => setSettings((prev) => ({
                        ...prev, completionApprovalRequiredUserIds: prev.completionApprovalRequiredUserIds?.filter((userId) => userId !== id),
                      }))}
                      disabled={loading || saving}
                    />
                    <span>Недоступный сотрудник №{id}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            ) : null}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h5 className="font-semibold text-gray-900">Кто может завершать назначенные задачи</h5>
              <p className="mt-1 text-gray-500">
                Все назначенные исполнители могут приложить результат и отправить задачу на согласование.
                Отмеченные сотрудники могут закрывать назначенные им задачи напрямую, только если согласование не требуется.
                Обязательную проверку проходят и задачи, которые исполнитель поставил себе.
              </p>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={() => setSettings((prev) => ({
                  ...prev,
                  executorCompletionAllowedUserIds: assignees.map((assignee) => assignee.id),
                }))}
                disabled={loading || saving || assignees.length === 0}
                className="rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
              >
                Выбрать всех
              </button>
              <button
                type="button"
                onClick={() => setSettings((prev) => ({ ...prev, executorCompletionAllowedUserIds: [] }))}
                disabled={loading || saving || settings.executorCompletionAllowedUserIds.length === 0}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                Очистить
              </button>
            </div>
          </div>
          <div className="mt-3 grid max-h-48 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3" data-testid="executor-completion-access-list">
            {assignees.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-3 text-slate-500 sm:col-span-2 xl:col-span-3">
                {loading ? 'Загружаем сотрудников...' : 'Нет доступных сотрудников.'}
              </div>
            ) : assignees.map((assignee) => {
              const checked = settings.executorCompletionAllowedUserIds.includes(assignee.id);
              return (
                <label key={assignee.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 hover:border-emerald-300">
                  <SystemCheckbox
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => setSettings((prev) => ({
                      ...prev,
                      executorCompletionAllowedUserIds: event.target.checked
                        ? Array.from(new Set([...prev.executorCompletionAllowedUserIds, assignee.id]))
                        : prev.executorCompletionAllowedUserIds.filter((id) => id !== assignee.id),
                    }))}
                    disabled={loading || saving}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-800">{assignee.name}</span>
                    {assignee.email ? <span className="block truncate text-xs text-slate-500">{assignee.email}</span> : null}
                  </span>
                </label>
              );
            })}
            {settings.executorCompletionAllowedUserIds.filter((id) => !availableAssigneeIds.has(id)).map((id) => (
              <label key={id} className="flex items-center gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2">
                <SystemCheckbox
                  type="checkbox"
                  checked
                  onChange={() => setSettings((prev) => ({
                    ...prev, executorCompletionAllowedUserIds: prev.executorCompletionAllowedUserIds.filter((userId) => userId !== id),
                  }))}
                  disabled={loading || saving}
                />
                <span>Сотрудник №{id} отсутствует в списке</span>
              </label>
            ))}
          </div>
          <div className="mt-2 text-xs font-medium text-emerald-800">
            Выбрано: {settings.executorCompletionAllowedUserIds.length}
          </div>
        </section>

        <section id={`${sectionId}-deadline`} tabIndex={-1} aria-label="Перенос сроков" className="scroll-mt-20 space-y-3 rounded-2xl border border-gray-200 bg-white p-3 text-sm text-gray-700">
          <label className="flex items-start gap-3">
            <SystemCheckbox
              type="checkbox"
              checked={Boolean(settings.restrictExecutorDeadlineChanges)}
              onChange={(event) => {
                setDeadlineDraft(null);
                setSettings((prev) => ({ ...prev, restrictExecutorDeadlineChanges: event.target.checked }));
              }}
              disabled={loading || saving}
              className="mt-0.5 h-4 w-4 rounded border-gray-300"
            />
            <span>
              <span className="block font-semibold text-gray-900">Запретить исполнителям менять срок напрямую</span>
              <span className="mt-1 block text-gray-500">Запрет действует и для задач, которые исполнитель поставил себе. Для администраторов учитываются исключения по ролям.</span>
            </span>
          </label>
          {deadlineDraft && (
            <div role="alert" className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
              <p>Сохранённые настройки отличаются от вашего выбора. Чтобы повторить попытку, верните свой выбор и нажмите «Сохранить».</p>
              <button type="button" className="font-medium underline" disabled={loading || saving}
                onClick={() => {
                  setSettings((current) => ({ ...current, ...deadlineDraft }));
                  setDeadlineDraft(null);
                }}>
                Вернуть мой выбор сотрудников и режим
              </button>
            </div>
          )}
          {settings.restrictExecutorDeadlineChanges ? (
            <label className="grid min-w-0 max-w-md gap-1 font-medium">
              На кого действует запрет
              <SystemSelect
                aria-label="На кого действует запрет"
                value={settings.deadlineChangeRestrictionMode ?? 'all'}
                onChange={(event) => {
                  const mode: 'selected' | 'all' = event.target.value === 'selected' ? 'selected' : 'all';
                  setDeadlineDraft(null);
                  setSettings((prev) => ({ ...prev, deadlineChangeRestrictionMode: mode }));
                }}
                disabled={loading || saving}
                className="form-input min-w-0"
              >
                <option value="all">Все исполнители</option>
                <option value="selected">Только выбранные сотрудники</option>
              </SystemSelect>
            </label>
          ) : null}
          {selectDeadlineEmployees ? (
            <fieldset ref={deadlineSelectionRef} tabIndex={-1} className="min-w-0 space-y-2 border-t border-slate-200 pt-2 [overflow-wrap:anywhere]">
              <legend className="max-w-full pr-2 font-semibold text-gray-900">Сотрудники с запретом переноса срока</legend>
              {selectedDeadlineIds.size === 0 ? (
                    <p role="alert" className="text-xs text-amber-800">
                      Если в сохранённых настройках список пуст, запрет действует для всех исполнителей. Выберите сотрудников и сохраните настройки.
                    </p>
                  ) : (
                    <p className="text-xs text-gray-600">Для остальных исполнителей сохраняются обычные права на редактирование задачи.</p>
                  )}
              {assigneeStatus !== 'ready' ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-amber-800">
                  Не удалось загрузить список сотрудников.
                  {keepSavedDeadlineSelection ? ' При сохранении других настроек сервер проверит ранее выбранных сотрудников.' : null}
                  <button type="button" onClick={() => void retryAssignees()} disabled={saving || assigneeStatus === 'retrying'}
                    className="font-medium underline">
                    {assigneeStatus === 'retrying' ? 'Загружаем сотрудников…' : 'Повторить загрузку сотрудников'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
                    {assignees.map(({ id, name, email }) => (
                      <label key={id} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5">
                        <SystemCheckbox
                          checked={selectedDeadlineIds.has(id)}
                          onChange={(event) => setDeadlineSelection('deadlineChangeRestrictedUserIds', id, event.target.checked)}
                          disabled={loading || saving}
                        />
                        <span className="min-w-0 break-words">
                          {name}
                          {email && email !== name ? <span className="block text-xs text-slate-500">{email}</span> : null}
                        </span>
                      </label>
                    ))}
                    {[...selectedDeadlineIds].filter(id => !availableAssigneeIds.has(id)).map(id => (
                      <label key={id} className="flex min-w-0 items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5">
                        <SystemCheckbox checked disabled={loading || saving}
                          onChange={() => setDeadlineSelection('deadlineChangeRestrictedUserIds', id, false)} />
                        Недоступный сотрудник №{id}
                      </label>
                    ))}
                  </div>
                  <p role="status" className={missingDeadlineEmployee ? 'text-amber-800' : 'text-gray-600'}>
                    {assignees.length === 0 ? 'Нет доступных сотрудников. Отключите запрет или выберите режим «Все исполнители».'
                      : missingDeadlineEmployee ? 'Выберите хотя бы одного действующего сотрудника.'
                      : `Выбрано сотрудников: ${selectedDeadlineIds.size}`}
                  </p>
                </>
              )}
            </fieldset>
          ) : null}
          <label className="block max-w-md">
            <span className="mb-1 block font-medium">Руководитель по переносам</span>
            <SystemSelect
              aria-label="Руководитель по переносам"
              value={settings.deadlineChangeReviewerUserId ?? ''}
              onChange={(event) => setSettings((prev) => ({ ...prev, deadlineChangeReviewerUserId: Number(event.target.value) || null }))}
              disabled={loading || saving}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2"
            >
              <option value="">Не выбран</option>
              {settings.deadlineChangeReviewerUserId && !assignees.some((user) => user.id === settings.deadlineChangeReviewerUserId) ? (
                <option value={settings.deadlineChangeReviewerUserId} disabled>Назначенный руководитель недоступен</option>
              ) : null}
              {assignees.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </SystemSelect>
            <span className="mt-1 block text-gray-500">Решает запрос, если постановщик выполняет задачу или потерял к ней доступ.</span>
          </label>
          <details className="rounded-xl border border-gray-200 p-3"
            onToggle={(event) => { if (event.currentTarget.open) void loadTaskRoles(); }}>
            <summary className="cursor-pointer font-semibold text-gray-900">Исключения для ролей администратора</summary>
            <p className="my-2 text-xs text-gray-600">
              Выберите, когда администратор-исполнитель может сам изменить срок в журнале задач без согласования.
              Настройка действует для всей выбранной роли, а не для отдельной компании. Доступ к задачам не меняется.
              Можно включить оба варианта или ни одного. При прямом переносе активной задачи другого постановщика
              открытый запрос получит статус «Заменено» без согласования или отказа.
            </p>
            {taskRolesError ? <p role="alert" className="text-xs text-red-700">Не удалось загрузить роли.</p> : null}
            {deadlineExceptions.map(({ key, title }) => {
              const selected = settings[key] ?? [];
              const unavailable = taskRoles === null ? [] : selected.filter((id) =>
                !deadlineAdminRoles.some((role) => role.id === id));
              return (
                <fieldset key={key} className="mt-3 space-y-2">
                  <legend className="font-medium text-gray-800">{title}</legend>
                  {key === 'deadlineChangeAdminOtherAuthorRoleIds' && settings[key] == null ? (
                    <p className="text-xs text-gray-600">Сервер ещё не поддерживает это исключение.</p>
                  ) : deadlineAdminRoles.map((role) => (
                    <label key={role.id} className="flex items-center gap-2">
                      <SystemCheckbox type="checkbox" checked={selected.includes(role.id)} disabled={loading || saving}
                        onChange={(event) => setDeadlineSelection(key, role.id, event.target.checked)} />
                      {deadlineAdminRoles.length === 1 ? 'Администратор' : `Администратор (${role.name}, №${role.id})`}
                    </label>
                  ))}
                  {unavailable.map((id) => (
                    <label key={id} className="flex items-center gap-2 text-gray-600">
                      <SystemCheckbox type="checkbox" checked disabled={loading || saving}
                        onChange={() => setDeadlineSelection(key, id, false)} />
                      Недоступная роль №{id}
                    </label>
                  ))}
                </fieldset>
              );
            })}
          </details>
        </section>

        <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.allowExecutorDeadlineChangeRequests}
            onChange={(event) => setSettings((prev) => ({ ...prev, allowExecutorDeadlineChangeRequests: event.target.checked }))}
            disabled={loading || saving}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          />
          <span>
            <span className="block font-semibold text-gray-900">Разрешить запрос переноса срока</span>
            <span className="mt-1 block text-gray-500">Новый срок применяется после решения постановщика или руководителя по переносам.</span>
          </span>
        </label>

        <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.requireCompletionResult}
            onChange={(event) => setSettings((prev) => ({ ...prev, requireCompletionResult: event.target.checked }))}
            disabled={loading || saving}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <span>
            <span className="block font-semibold text-gray-900">Требовать результат при завершении задачи</span>
            <span className="mt-1 block text-gray-500">Если выключено, задачу можно закрыть без описания результата. Право закрытия по ролям сохраняется без изменений.</span>
          </span>
        </label>

        <label className="block rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <span className="block font-semibold text-gray-900">Срок согласования задачи, дней</span>
          <span className="mt-1 block text-gray-500">Если в карточке не указан отдельный срок согласования, CRM автоматически поставит срок от даты отправки на согласование.</span>
          <input
            type="number"
            min={1}
            max={365}
            value={settings.approvalDueDays}
            onChange={(event) => setSettings((prev) => ({
              ...prev,
              approvalDueDays: Math.min(365, Math.max(1, Number(event.target.value) || 1)),
            }))}
            disabled={loading || saving}
            className="mt-3 w-full max-w-40 rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            data-testid="task-approval-due-days-input"
          />
        </label>

        <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.allowAdminCompleteAnyTask}
            onChange={(event) => setSettings((prev) => ({ ...prev, allowAdminCompleteAnyTask: event.target.checked }))}
            disabled={loading || saving}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <span>
            <span className="block font-semibold text-gray-900">Разрешить завершение без согласования</span>
            <span className="mt-1 block text-gray-500">Администратор с правом «Завершать любые задачи» может закрыть задачу за другого исполнителя отдельным действием. Нужно указать причину, она сохранится в истории. Если администратор сам входит в число исполнителей, это исключение недоступно.</span>
          </span>
        </label>
      </div>

      <div className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h5 className="text-base font-semibold text-gray-900">Автоконтроль дел</h5>
            <p className="mt-1 max-w-4xl text-sm text-gray-500">Система создаёт контрольную задачу, когда после последнего значимого движения проходит заданный срок. Учитываются задачи, комментарии, документы, судебные события, просмотр ответственным и ручное подтверждение активности.</p>
          </div>
          <label className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700">
            <SystemCheckbox
              type="checkbox"
              checked={settings.caseInactivityAutomationEnabled}
              onChange={(event) => setSettings((prev) => ({ ...prev, caseInactivityAutomationEnabled: event.target.checked }))}
              disabled={loading || saving}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            Включено
          </label>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-3" aria-label="Этапы автоконтроля">
          <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-center">
            <div className="text-xs font-semibold uppercase tracking-wide text-blue-700">Первый контроль</div>
            <div className="mt-1 text-lg font-semibold text-slate-900">
              Через {settings.caseInactivityDays} дн. без активности
            </div>
          </div>
          <div className="rounded-xl border border-amber-100 bg-amber-50/60 p-3 text-center">
            <div className="text-xs font-semibold uppercase tracking-wide text-amber-700">Повтор</div>
            <div className="mt-1 text-lg font-semibold text-slate-900">
              Через {settings.caseInactivityFirstRepeatAfterDays} дн. после контроля
            </div>
          </div>
          <div className="rounded-xl border border-rose-100 bg-rose-50/60 p-3 text-center">
            <div className="text-xs font-semibold uppercase tracking-wide text-rose-700">Критическая эскалация</div>
            <div className="mt-1 text-lg font-semibold text-slate-900">
              Через {settings.caseInactivityCriticalRepeatAfterDays} дн. или при {settings.caseInactivityEscalationDays} дн. тишины
            </div>
          </div>
        </div>

        <div className="pp-automation-preview mt-3 rounded-xl border p-3" data-testid="case-inactivity-preview-panel">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm text-slate-700">
              <div className="font-semibold text-slate-900">Предварительный расчёт</div>
              {preview ? (
                <div className="mt-1" data-testid="case-inactivity-preview-result">
                  При пороге {preview.inactivityDays} дн. готово <strong>{preview.candidateCount}</strong> дел,
                  из них <strong>{preview.escalationCandidateCount}</strong> достигли критического порога {preview.escalationDays} дн.
                </div>
              ) : (
                <div className="mt-1 text-slate-500">Покажет ожидаемое число дел и объяснит, почему остальные не попадут под правило.</div>
              )}
              <div className="pp-automation-preview-safe mt-2 inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] font-semibold">
                <ShieldCheck className="h-3.5 w-3.5" />
                Безопасный расчёт: задачи не создаются, настройки не сохраняются
              </div>
            </div>
            <button
              type="button"
              onClick={() => void previewAutomationImpact()}
              disabled={loading || previewLoading}
              className="pp-automation-preview-action inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCcw className={`h-4 w-4 ${previewLoading ? 'animate-spin' : ''}`} />
              {previewLoading ? 'Расчёт...' : 'Рассчитать влияние'}
            </button>
          </div>

          {preview ? (
            <div className="mt-3" data-testid="case-inactivity-preview-breakdown">
              <div className="pp-automation-preview-run-plan mb-2 grid gap-2 sm:grid-cols-2" data-testid="case-inactivity-preview-run-plan">
                <div className="pp-automation-preview-run-plan-primary rounded-lg border px-3 py-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold">Ближайший запуск</span>
                    <strong className="text-lg">{previewNextRunCount}</strong>
                  </div>
                  <div className="mt-0.5 text-[11px] leading-4">
                    Новых задач при дневном лимите {previewDailyLimit}
                  </div>
                </div>
                <div className={`rounded-lg border px-3 py-2 ${previewDeferredByLimitCount > 0 ? 'pp-automation-preview-run-plan-deferred' : 'pp-automation-preview-run-plan-empty'}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold">Останется в очереди</span>
                    <strong className="text-lg">{previewDeferredByLimitCount}</strong>
                  </div>
                  <div className="mt-0.5 text-[11px] leading-4">
                    {previewDeferredByLimitCount > 0
                      ? 'Будут обработаны следующими ежедневными запусками'
                      : 'Вся очередь войдёт в ближайший ежедневный запуск'}
                  </div>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <div className="pp-automation-preview-card rounded-lg border px-3 py-2 shadow-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-slate-600">Проверено дел</span>
                    <strong className="text-lg text-slate-900">{preview.trackedCaseCount ?? preview.candidateCount}</strong>
                  </div>
                  <div className="mt-0.5 text-[11px] leading-4 text-slate-500">Все дела с действующим клиентом или организацией</div>
                </div>
                {([
                  ['candidate', preview.candidateCount, 'Все дела с наступившим сроком'],
                  ['criticalCandidate', preview.escalationCandidateCount, `Без движения не менее ${preview.escalationDays} дн.`],
                  ['activeTask', preview.activeTaskCount ?? 0, 'Контроль пока не требуется'],
                  ['unassigned', preview.unassignedCount ?? 0, 'Нужен ответственный или резервный исполнитель'],
                  ['recentActivity', preview.recentlyActiveCount ?? 0, `Ещё не прошло ${preview.inactivityDays} дн.`],
                  ['excludedStatus', preview.excludedByStatusCount ?? 0, 'Приостановленные, закрытые и проигранные'],
                  ['disabled', preview.disabledCount ?? 0, 'Индивидуальное исключение в карточке дела'],
                  ['vacation', preview.pausedByVacationCount ?? 0, 'Проверка продолжится после возвращения'],
                ] as const).map(([category, value, hint]) => (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={previewDetailsCategory === category}
                    aria-label={`${AUTOMATION_PREVIEW_CATEGORY_LABELS[category]}: ${value}. Показать дела`}
                    onClick={() => void loadPreviewDetails(category)}
                    disabled={value === 0 || previewDetailsLoading || previewDetailsLoadingMore}
                    className={`pp-automation-preview-card pp-automation-preview-card-interactive rounded-lg border px-3 py-2 text-left shadow-sm transition disabled:cursor-default disabled:opacity-60 ${category === 'criticalCandidate' ? 'pp-automation-preview-card-critical' : ''} ${category === 'unassigned' ? 'pp-automation-preview-card-warning' : ''} ${previewDetailsCategory === category ? 'pp-automation-preview-card-active' : ''}`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-medium text-slate-600">{AUTOMATION_PREVIEW_CATEGORY_LABELS[category]}</span>
                      <strong className="text-lg text-slate-900">{value}</strong>
                    </div>
                    <div className="mt-0.5 text-[11px] leading-4 text-slate-500">{hint}</div>
                    <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700">
                      {previewDetailsCategory === category && previewDetailsLoading
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <ChevronDown className={`h-3 w-3 transition ${previewDetailsCategory === category ? 'rotate-180' : ''}`} />}
                      {previewDetailsCategory === category ? 'Скрыть список' : 'Показать дела'}
                    </div>
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-slate-500">Основные причины показаны без пересечений. Критический срок — отдельная подгруппа дел, уже входящих в «Пора создать контроль».</p>

              {previewDetailsCategory ? (
                <section className="pp-automation-preview-details mt-3 rounded-xl border p-3" data-testid="case-inactivity-preview-details">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h6 className="text-sm font-semibold text-slate-900">{AUTOMATION_PREVIEW_CATEGORY_LABELS[previewDetailsCategory]}</h6>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {previewDetails
                          ? `${previewDetailsSearch ? 'По запросу показано' : 'Показано'} ${previewDetails.items.length} из ${previewDetails.totalCount}`
                          : previewDetailsError
                            ? 'Список пока не загружен'
                            : 'Загружаем дела и точную причину для каждого...'}
                        {previewDetails && ['candidate', 'criticalCandidate', 'recentActivity'].includes(previewDetailsCategory)
                          ? ' · Самые срочные выше'
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closePreviewDetails}
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition hover:bg-slate-50"
                      aria-label="Закрыть детализацию"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <form
                    className="mt-3 flex flex-col gap-2 sm:flex-row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void loadPreviewDetails(previewDetailsCategory, false, previewDetailsSearchDraft);
                    }}
                    role="search"
                  >
                    <label className="relative min-w-0 flex-1">
                      <span className="sr-only">Поиск дел в выбранной категории</span>
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        value={previewDetailsSearchDraft}
                        onChange={(event) => setPreviewDetailsSearchDraft(event.target.value)}
                        placeholder="Дело, клиент или ответственный"
                        disabled={previewDetailsLoading || previewDetailsLoadingMore}
                        className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-800 outline-none transition focus:border-blue-400 disabled:opacity-60"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={previewDetailsLoading || previewDetailsLoadingMore}
                      className="pp-automation-preview-action inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60"
                    >
                      <Search className="h-3.5 w-3.5" />
                      Найти
                    </button>
                    {previewDetailsSearch ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewDetailsSearchDraft('');
                          void loadPreviewDetails(previewDetailsCategory, false, '');
                        }}
                        disabled={previewDetailsLoading || previewDetailsLoadingMore}
                        className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60"
                      >
                        Сбросить
                      </button>
                    ) : null}
                  </form>

                  {previewDetailsError && previewDetailsRetry ? (
                    <div className="pp-automation-preview-error mt-3 flex flex-col gap-2 rounded-lg border px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between" role="alert">
                      <span>{previewDetailsError}</span>
                      <button
                        type="button"
                        onClick={() => void loadPreviewDetails(
                          previewDetailsRetry.category,
                          previewDetailsRetry.append,
                          previewDetailsRetry.search,
                        )}
                        disabled={previewDetailsLoading || previewDetailsLoadingMore}
                        className="pp-automation-preview-error-action inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60"
                      >
                        <RefreshCcw className="h-3.5 w-3.5" />
                        Повторить
                      </button>
                    </div>
                  ) : null}

                  {previewDetailsLoading && previewDetails ? (
                    <div className="mt-3 flex items-center gap-2 text-xs font-medium text-slate-500" role="status">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Обновляем список...
                    </div>
                  ) : null}

                  {previewDetailsLoading && !previewDetails ? (
                    <div className="mt-3 flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-6 text-sm text-slate-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Загружаем дела...
                    </div>
                  ) : previewDetails && previewDetails.items.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      {previewDetails.items.map((item) => {
                        const ownerName = item.clientName || item.legalEntityName || 'Контрагент не указан';
                        const activitySource = item.lastActivitySource
                          ? AUTOMATION_ACTIVITY_SOURCE_LABELS[item.lastActivitySource] ?? item.lastActivitySource
                          : 'источник не указан';
                        return (
                          <article key={item.clientCaseId} className="pp-automation-preview-detail-row rounded-lg border px-3 py-2">
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-slate-900">{item.clientCaseTitle}</div>
                                <div className="mt-0.5 text-xs text-slate-600">{ownerName}</div>
                                <div className="mt-1 text-xs font-medium text-slate-700">{item.explanation}</div>
                                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-medium">
                                  <span className="pp-automation-preview-deadline rounded-full border px-2 py-1">
                                    Порог первого контроля: {formatAutomationPreviewDate(item.firstControlDueAt)}
                                  </span>
                                  <span className="pp-automation-preview-deadline-critical rounded-full border px-2 py-1">
                                    Критический порог: {formatAutomationPreviewDate(item.criticalControlDueAt)}
                                  </span>
                                </div>
                                <div className="mt-1 text-[11px] text-slate-500">
                                  Последняя контрольная точка: {formatAutomationPreviewDate(item.lastActivityAt)} · {activitySource}
                                  {item.responsibleName ? ` · Ответственный: ${item.responsibleName}` : ''}
                                </div>
                              </div>
                              {onOpenCase ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenCase(item.clientCaseId, item.clientId)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-blue-700 transition hover:bg-blue-50"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  Открыть дело
                                </button>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                      {previewDetails.items.length < previewDetails.totalCount ? (
                        <button
                          type="button"
                          onClick={() => void loadPreviewDetails(previewDetails.category, true)}
                          disabled={previewDetailsLoadingMore}
                          className="pp-automation-preview-action inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-60"
                        >
                          {previewDetailsLoadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          {previewDetailsLoadingMore ? 'Загружаем...' : 'Показать ещё'}
                        </button>
                      ) : null}
                    </div>
                  ) : previewDetails && !previewDetailsError ? (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-4 text-sm text-slate-500">
                      {previewDetailsSearch
                        ? `По запросу «${previewDetailsSearch}» дел в этой категории не найдено.`
                        : 'В этой категории дел больше нет.'}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <label className="block">
            <span className="text-sm font-medium text-gray-700">Период без движения, дней</span>
            <input
              type="number"
              min={1}
              max={365}
              value={settings.caseInactivityDays}
              onChange={(event) => {
                setPreview(null);
                closePreviewDetails();
                setSettings((prev) => ({
                  ...prev,
                  caseInactivityDays: Math.min(365, Math.max(1, Number(event.target.value) || 1)),
                  caseInactivityEscalationDays: Math.max(
                    prev.caseInactivityEscalationDays,
                    Math.min(365, Math.max(1, Number(event.target.value) || 1)),
                  ),
                }));
              }}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            />
          </label>

          <label className="block">
            <span className="text-sm font-medium text-gray-700">Дневной лимит новых задач</span>
            <input
              type="number"
              min={1}
              max={100}
              value={settings.caseInactivityLimit}
              onChange={(event) => {
                setPreview(null);
                closePreviewDetails();
                setSettings((prev) => ({
                  ...prev,
                  caseInactivityLimit: Math.min(100, Math.max(1, Number(event.target.value) || 1)),
                }));
              }}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            />
            <span className="mt-1 block text-xs text-gray-500">Автоматический проход выполняется раз в сутки и создаёт не больше указанного числа задач.</span>
          </label>

          <label className="block">
            <span className="text-sm font-medium text-gray-700">Время автоматического запуска</span>
            <input
              type="time"
              aria-label="Время автоматического запуска"
              value={settings.caseInactivityRunLocalTime || '09:00'}
              onChange={(event) => setSettings((prev) => ({
                ...prev,
                caseInactivityRunLocalTime: event.target.value || '09:00',
              }))}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            />
            <span className="mt-1 block text-xs text-gray-500">Автоматический проход выполняется один раз в сутки.</span>
          </label>

          <label className="block">
            <span className="text-sm font-medium text-gray-700">Часовой пояс запуска</span>
            <SystemSelect
              aria-label="Часовой пояс запуска"
              value={settings.caseInactivityScheduleTimeZone || 'Europe/Moscow'}
              onChange={(event) => setSettings((prev) => ({
                ...prev,
                caseInactivityScheduleTimeZone: event.target.value,
              }))}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            >
              {USER_TIME_ZONE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </SystemSelect>
            <span className="mt-1 block text-xs text-gray-500">Время выше интерпретируется в выбранном часовом поясе.</span>
          </label>

          <label className="block">
            <span className="text-sm font-medium text-gray-700">Резервный исполнитель</span>
            <SystemSelect
              aria-label="Резервный исполнитель"
              value={settings.caseInactivityDefaultAssigneeUserId ?? ''}
              onChange={(event) => {
                setPreview(null);
                closePreviewDetails();
                setSettings((prev) => ({
                  ...prev,
                  caseInactivityDefaultAssigneeUserId: event.target.value ? Number(event.target.value) : null,
                }));
              }}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            >
              <option value="">Ответственный по делу</option>
              {assignees.map((assignee) => (
                <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
              ))}
            </SystemSelect>
            <span className="mt-1 block text-xs text-gray-500">Используется только если у дела, клиента или юрлица нет ответственного.</span>
          </label>

          <label className="block">
            <span className="text-sm font-medium text-gray-700">Эскалация через, дней</span>
            <input
              type="number"
              min={1}
              max={365}
              value={settings.caseInactivityEscalationDays}
              onChange={(event) => {
                setPreview(null);
                closePreviewDetails();
                setSettings((prev) => ({
                  ...prev,
                  caseInactivityEscalationDays: Math.min(365, Math.max(prev.caseInactivityDays, Number(event.target.value) || prev.caseInactivityDays)),
                }));
              }}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            />
            <span className="mt-1 block text-xs text-gray-500">После этого срока контрольная задача станет срочной.</span>
          </label>

          <label className="block md:col-span-2">
            <span className="text-sm font-medium text-gray-700">Ответственный за эскалации</span>
            <SystemSelect
              value={settings.caseInactivityEscalationUserId ?? ''}
              onChange={(event) => setSettings((prev) => ({
                ...prev,
                caseInactivityEscalationUserId: event.target.value ? Number(event.target.value) : null,
              }))}
              disabled={loading || saving || !settings.caseInactivityAutomationEnabled}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
            >
              <option value="">Без отдельного наблюдателя</option>
              {assignees.map((assignee) => (
                <option key={assignee.id} value={assignee.id}>{assignee.name}</option>
              ))}
            </SystemSelect>
            <span className="mt-1 block text-xs text-gray-500">Если дело превысило порог эскалации, этот пользователь добавится наблюдателем.</span>
          </label>
        </div>

        <div className="pp-automation-diagnostics mt-4 rounded-2xl border p-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h6 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Текущая работа автоконтроля</h6>
              <p className="mt-1 text-sm text-slate-500">
                Фактические сохранённые правила: доступный исполнитель, отпуск, сроки и дневной лимит.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshDiagnostics()}
              disabled={loading || diagnosticsLoading}
              className="pp-automation-diagnostics-action inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCcw className={`h-4 w-4 ${diagnosticsLoading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4" data-testid="case-inactivity-diagnostics-cards">
            <div className={`pp-automation-diagnostics-card rounded-xl border p-3 ${diagnostics?.enabled ? 'pp-automation-diagnostics-card-success' : ''}`}>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Состояние</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">
                {diagnostics ? (diagnostics.enabled ? 'Включен' : 'Выключен') : '—'}
              </div>
              <div className="mt-1 text-xs text-slate-500">Ежедневный автоконтроль</div>
            </div>
            <div className="pp-automation-diagnostics-card rounded-xl border p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Готово сейчас</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnostics?.visibleCandidateCount ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">Подходят под все правила</div>
            </div>
            <div className="pp-automation-diagnostics-card pp-automation-diagnostics-card-primary rounded-xl border p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Создаст за запуск</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnosticNextRunCount ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">С учётом дневного лимита</div>
            </div>
            <div className={`pp-automation-diagnostics-card rounded-xl border p-3 ${(diagnosticDeferredCount ?? 0) > 0 ? 'pp-automation-diagnostics-card-warning' : 'pp-automation-diagnostics-card-success'}`}>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Останется в очереди</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnosticDeferredCount ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">Перейдут на следующий день</div>
            </div>
            <div className="pp-automation-diagnostics-card rounded-xl border p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Критический срок</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnostics?.visibleEscalationCandidateCount ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">Требуют эскалации</div>
            </div>
            <div className={`pp-automation-diagnostics-card rounded-xl border p-3 ${(diagnostics?.visibleUnassignedCount ?? 0) > 0 ? 'pp-automation-diagnostics-card-warning' : 'pp-automation-diagnostics-card-success'}`}>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Без исполнителя</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnostics?.visibleUnassignedCount ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">Задачу создать нельзя</div>
            </div>
            <div className="pp-automation-diagnostics-card rounded-xl border p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Создано за 7 дней</div>
              <div className="mt-1 text-lg font-semibold text-slate-900">{diagnostics?.createdTaskCountLast7Days ?? '—'}</div>
              <div className="mt-1 text-xs text-slate-500">Результат работы системы</div>
            </div>
          </div>

          <dl className="mt-4 grid gap-3 text-sm text-slate-600 md:grid-cols-2">
            <div>
              <dt className="font-medium text-slate-500">Последнее срабатывание</dt>
              <dd className="mt-1 text-slate-900">{formatDiagnosticDate(diagnostics?.lastCreatedAt)}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Следующий плановый запуск</dt>
              <dd className="mt-1 text-slate-900">
                {diagnostics?.scheduleDueNow
                  ? 'Ожидается сейчас'
                  : formatDiagnosticDate(diagnostics?.nextScheduledRunAt)}
                {diagnostics?.enabled ? ` · ${settings.caseInactivityScheduleTimeZone}` : ''}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Резервный исполнитель</dt>
              <dd className={`mt-1 text-slate-900 ${defaultAssigneeUnavailable ? 'pp-automation-diagnostics-warning-text' : ''}`}>
                {diagnostics?.defaultAssigneeName || 'Ответственный по делу'}
                {defaultAssigneeUnavailable ? ' — сейчас недоступен' : ''}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Ответственный за эскалации</dt>
              <dd className="mt-1 text-slate-900">{diagnostics?.escalationUserName || 'Не задан'}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-500">Порог контроля</dt>
              <dd className="mt-1 text-slate-900">
                {diagnostics ? `${diagnostics.inactivityDays} дн., лимит ${diagnostics.limit}` : '—'}
              </dd>
            </div>
          </dl>

          {diagnostics?.lastCreatedDescription ? (
            <div className="pp-automation-diagnostics-last mt-3 rounded-xl border p-3 text-sm">
              {diagnostics.lastCreatedDescription}
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-6 flex min-h-10 items-center justify-between gap-3">
        <span className="text-sm text-gray-600">{message}</span>
        <button
          type="button"
          onClick={() => void save()}
          disabled={loading || loadFailed || saving}
          className="ml-auto inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Сохранение...' : 'Сохранить'}
        </button>
      </div>
    </div>
  );
}
