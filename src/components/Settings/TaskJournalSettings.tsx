import { SystemCheckbox } from '../ui/SystemCheckbox';
import { SystemSelect } from '../ui/SystemSelect';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, Loader2, RefreshCcw, RotateCcw, Save, Search, ShieldCheck, X } from 'lucide-react';
import {
  apiService,
  type CaseFinalReportAssigneeOption,
  type TaskJournalAutomationDiagnosticsDto,
  type TaskJournalAutomationPreviewCategory,
  type TaskJournalAutomationPreviewDetailsDto,
  type TaskJournalAutomationPreviewDto,
  type TaskJournalSettingsDto,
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

const DEFAULT_SETTINGS: TaskJournalSettingsDto = {
  restrictExecutorEditing: true,
  allowExecutorDeadlineChangeRequests: true,
  executorCompletionAllowedUserIds: [],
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
  const [settings, setSettings] = useState<TaskJournalSettingsDto>(DEFAULT_SETTINGS);
  const [assignees, setAssignees] = useState<TaskJournalAssignee[]>([]);
  const [finalReportAssignees, setFinalReportAssignees] = useState<CaseFinalReportAssigneeOption[] | null>(null);
  const [finalReportAssigneesError, setFinalReportAssigneesError] = useState(false);
  const [finalReportAssigneesRetry, setFinalReportAssigneesRetry] = useState(0);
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
  const [settingsReadError, setSettingsReadError] = useState<string | null>(null);
  const [settingsReadAttempt, setSettingsReadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const finalReportSection = useRef<HTMLElement>(null);
  const executorCompletionSection = useRef<HTMLElement>(null);
  const reportAssigneeCompletionCheckbox = useRef<HTMLInputElement>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && window.location.hash === '#case-final-report') {
      finalReportSection.current?.focus({ preventScroll: true });
      finalReportSection.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [loading]);

  useEffect(() => {
    const controller = new AbortController();
    void apiService.getCaseFinalReportAssignees({ signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setFinalReportAssignees(items);
    }).catch(() => {
      if (!controller.signal.aborted) setFinalReportAssigneesError(true);
    });
    return () => controller.abort();
  }, [finalReportAssigneesRetry]);

  const finalReportAssigneeId = settings.caseFinalReportAssigneeUserId;
  const finalReportAssignee = finalReportAssignees?.find(assignee => assignee.id === finalReportAssigneeId);
  const finalReportAssigneeUnavailable = finalReportAssigneeId != null
    && finalReportAssignees !== null && !finalReportAssignee;
  const reportAssigneeNeedsCompletionPermission = finalReportAssignee?.isAdmin === false
    && typeof finalReportAssignee.canEditOwnTasks === 'boolean'
    && !settings.executorCompletionAllowedUserIds.includes(finalReportAssignee.id)
    && (settings.restrictExecutorEditing || !finalReportAssignee.canEditOwnTasks);
  const reloadFinalReportAssignees = () => {
    setFinalReportAssignees(null);
    setFinalReportAssigneesError(false);
    setFinalReportAssigneesRetry(value => value + 1);
  };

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
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      apiService.getTaskJournalSettings({ fresh: true, signal: controller.signal }),
      apiService.getTaskJournalAssignees().catch(() => [] as TaskJournalAssignee[]),
      apiService.getTaskJournalAutomationDiagnostics().catch(() => null),
    ])
      .then(([response, nextAssignees, nextDiagnostics]) => {
        if (!controller.signal.aborted) {
          setSettings({
            ...response,
            contractTaskBillingMode: response.contractTaskBillingMode === 'allowFutureClassification'
              ? 'allowFutureClassification'
              : 'retainContractTasks',
            stickerStyles: normalizeTaskStickerStyles(response.stickerStyles),
          });
          setAssignees(nextAssignees);
          setDiagnostics(nextDiagnostics);
          setSettingsReadError(null);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setSettingsReadError(extractDisplayErrorMessage(error, 'Не удалось загрузить настройки журнала задач.'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [settingsReadAttempt]);

  const save = async () => {
    if (loading || saving || settingsReadError || finalReportAssigneeUnavailable) return;
    setSaving(true);
    setMessage(null);
    try {
      const response = await apiService.updateTaskJournalSettings(settings);
      if ((response?.caseFinalReportAssigneeUserId ?? null) !== (settings.caseFinalReportAssigneeUserId ?? null)) {
        const text = 'CRM не подтвердила назначение ответственного за итоговые отчёты. Проверьте выбранного сотрудника.';
        setMessage(text);
        toast.error(text, 'Журнал задач');
        reloadFinalReportAssignees();
        return;
      }
      setSettings({
        ...response,
        contractTaskBillingMode: response.contractTaskBillingMode === 'allowFutureClassification'
          ? 'allowFutureClassification'
          : 'retainContractTasks',
        stickerStyles: normalizeTaskStickerStyles(response.stickerStyles),
      });
      void refreshDiagnostics();
      setMessage('Настройки сохранены.');
      toast.success('Настройки журнала задач сохранены.', 'Журнал задач');
    } catch (error) {
      const message = extractDisplayErrorMessage(error, 'Не удалось сохранить настройки журнала задач.');
      if (/^Ответственному за итоговые отчёты нужен доступ ко всем делам(?: и к журналу задач)?\.$/.test(message)) {
        reloadFinalReportAssignees();
      }
      toast.error(message, 'Журнал задач');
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

  if (settingsReadError) {
    return (
      <div className="rounded-3xl border border-gray-200 bg-white p-6 shadow-sm">
        <h4 className="text-xl font-semibold text-gray-900">Журнал задач</h4>
        <p role="alert" className="mt-3 text-sm text-rose-700">{settingsReadError}</p>
        <button type="button" disabled={loading} onClick={() => {
          setLoading(true);
          setSettingsReadAttempt(attempt => attempt + 1);
        }} className="mt-3 text-sm font-semibold text-blue-700 underline disabled:opacity-50">
          {loading ? 'Загружаем настройки…' : 'Повторить загрузку настроек'}
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-3xl border border-gray-200 bg-white p-6 shadow-sm">
      <div className="mb-6">
        <h4 className="text-xl font-semibold text-gray-900">Журнал задач</h4>
      </div>

      <div className="space-y-3">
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

        <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-gray-700">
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

        <section ref={finalReportSection} id="case-final-report" aria-labelledby="case-final-report-heading" tabIndex={-1}
          className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-sm text-gray-700">
          <h5 id="case-final-report-heading" className="font-semibold text-gray-900">Итоговый отчёт по закрытому делу</h5>
          <p className="mt-1 text-xs text-gray-600">При закрытии судебного дела CRM создаст отдельную задачу «Закрыть дело, сформировать отчёт» со сроком через 10 дней. Она останется открытой, даже когда остальные задачи дела завершатся автоматически.</p>
          <label className="mt-3 block">
            <span className="block text-xs font-medium">Ответственный за итоговые отчёты</span>
            <SystemSelect aria-label="Ответственный за итоговые отчёты" value={settings.caseFinalReportAssigneeUserId ?? ''}
              onChange={(event) => {
                const assignee = finalReportAssignees?.find(item => item.id === Number(event.target.value));
                setSettings(prev => ({
                  ...prev, caseFinalReportAssigneeUserId: assignee?.id ?? null, caseFinalReportAssigneeUserName: assignee?.name ?? '',
                }));
              }}
              disabled={loading || saving || finalReportAssignees === null}
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">Выберите сотрудника</option>
              {finalReportAssigneeId != null && (finalReportAssigneeUnavailable || finalReportAssignees === null) && (
                <option value={finalReportAssigneeId} disabled>
                  {settings.caseFinalReportAssigneeUserName || `Сотрудник №${finalReportAssigneeId}`}
                </option>
              )}
              {finalReportAssignees?.map(assignee => <option key={assignee.id} value={assignee.id}>{assignee.name}</option>)}
            </SystemSelect>
          </label>
          {finalReportAssigneesError ? (
            <p role="alert" className="mt-2 text-xs text-rose-700">
              Не удалось загрузить список сотрудников для итоговых отчётов.{' '}
              <button type="button" onClick={reloadFinalReportAssignees} className="underline">Повторить загрузку</button>
            </p>
          ) : finalReportAssignees === null && <p role="status" className="mt-2 text-xs">Загружаем список сотрудников…</p>}
          {finalReportAssignees?.length === 0 && <p className="mt-2 text-xs">Нет сотрудников, которым можно назначить итоговые отчёты.</p>}
          {finalReportAssigneeUnavailable && (
            <p role="alert" className="mt-2 text-xs text-rose-700">Выбранный сотрудник больше не подходит. Выберите другого или снимите назначение перед сохранением.</p>
          )}
          <p className="mt-2 text-xs text-gray-600">Выбранному сотруднику нужен доступ ко всем делам и к журналу задач. Назначьте его перед закрытием судебного дела.</p>
          {reportAssigneeNeedsCompletionPermission && (
            <p role="status" className="mt-2 text-xs text-amber-900">
              По этим настройкам сотрудник не сможет сам завершить отчёт по делу, которое закрыл другой сотрудник.
              {' '}Если ему нужно завершать отчёты самостоятельно, проверьте{' '}
              <button type="button" disabled={loading || saving} className="font-semibold underline disabled:opacity-50"
                onClick={() => (reportAssigneeCompletionCheckbox.current ?? executorCompletionSection.current)?.focus()}>
                право завершения задач
              </button>.
            </p>
          )}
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

        <section ref={executorCompletionSection} tabIndex={-1} aria-labelledby="task-executor-completion-heading"
          className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-3 text-sm text-gray-700">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h5 id="task-executor-completion-heading" className="font-semibold text-gray-900">Кто может завершать назначенные задачи</h5>
              <p className="mt-1 text-gray-500">
                Все назначенные исполнители могут приложить результат и отправить задачу постановщику или выбранному согласующему. Отмеченные ниже сотрудники дополнительно могут закрывать созданные другим пользователем задачи напрямую, без согласования.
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
                    ref={assignee.id === finalReportAssigneeId ? reportAssigneeCompletionCheckbox : undefined}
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
          </div>
          <div className="mt-2 text-xs font-medium text-emerald-800">
            Выбрано: {settings.executorCompletionAllowedUserIds.length}
          </div>
        </section>

        <label className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
          <SystemCheckbox
            type="checkbox"
            checked={settings.allowExecutorDeadlineChangeRequests}
            onChange={(event) => setSettings((prev) => ({ ...prev, allowExecutorDeadlineChangeRequests: event.target.checked }))}
            disabled={loading || saving || !settings.restrictExecutorEditing}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          />
          <span>
            <span className="block font-semibold text-gray-900">Разрешить запрос переноса срока</span>
            <span className="mt-1 block text-gray-500">Запрос фиксируется в истории задачи для постановщика без прямого изменения срока.</span>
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
            <span className="block font-semibold text-gray-900">Администратор может завершать задачи в любом состоянии</span>
            <span className="mt-1 block text-gray-500">Если включено, администратор может закрыть задачу даже до окончания согласования. Для сотрудников порядок согласования не меняется.</span>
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
          disabled={loading || saving || finalReportAssigneeUnavailable}
          className="ml-auto inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Сохранение...' : 'Сохранить'}
        </button>
      </div>
    </div>
  );
}
