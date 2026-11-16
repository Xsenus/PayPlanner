import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { apiService } from '../../services/api';
import type {
  SalesRequestClientCaseOption,
  SalesRequestClientOption,
  SalesRequestDetail,
  SalesRequestItem,
  SalesRequestSource,
  SalesRequestStatusItem,
} from '../../types';
import { extractDisplayErrorMessage, isUncertainSaveOutcome } from '../../utils/errorUtils';
import { formatDateTimeInTimeZone, parseInstant } from '../../utils/timeZoneDate';
import { SalesRequestFunnelSettings } from './SalesRequestFunnelSettings';
import { SalesRequestInvoice } from './SalesRequestInvoice';
import { SalesRequestJournal } from './SalesRequestJournal';
import { SalesRequestReportPanel } from './SalesRequestReportPanel';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';

const defaultRequestFilters = { statusId: '', source: '', responsibleUserId: '', q: '', closed: false, overdueOnly: false, page: 1 };

export type SalesRequestViewPosition = {
  filters: typeof defaultRequestFilters;
  view: 'list' | 'board';
  stagePages?: Record<number, number>;
};

interface SalesRequestsPageProps {
  allowCreate: boolean;
  allowEdit: boolean;
  allowAnalytics: boolean;
  allowConfigure?: boolean;
  initialRequestId?: number | null;
  initialPosition?: SalesRequestViewPosition;
  currentUserId?: number | null;
  canOpenTasks?: boolean;
  onOpenCaseTasks?: (caseId: number) => void;
  onOpenResultCase?: (caseId: number, requestId: number, position: SalesRequestViewPosition) => void;
}

const SOURCE_LABELS: Record<SalesRequestSource, string> = {
  Call: 'Звонок',
  Max: 'Макс',
  Avito: 'Авито',
  Site: 'Сайт',
  Other: 'Другое',
};

const CONTRACT_MODE_LABELS: Record<string, string> = { Fixed: 'фиксированный', Actual: 'по факту', Mixed: 'разные условия', None: 'нет действующего' };

const TYPE_LABELS: Record<string, string> = { New: 'Новый', Fixed: 'Фиксированный', PerCase: 'По факту' };

const EVENT_LABELS: Record<string, string> = {
  Created: 'Заявка создана',
  StatusChanged: 'Смена статуса',
  FieldsChanged: 'Изменены данные',
  ClientContactRecorded: 'Контакт с клиентом',
  TaskCreated: 'Создана задача',
  TasksForceClosed: 'Задачи закрыты принудительно',
  CaseCreated: 'Создано дело',
  SlaBreached: 'Срок этапа истёк',
};

const isStageOverdue = (dueAt?: string | null) => Boolean(dueAt && parseInstant(dueAt).getTime() <= Date.now());
const money = (value: number) => value.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const listPageSize = 50;
const stagePageSize = 10;
type StageQuery = Parameters<typeof apiService.getSalesRequestStageCounts>[0];

function confirmsStageCounts(data: Awaited<ReturnType<typeof apiService.getSalesRequestStageCounts>>, query: StageQuery) {
  if (!data || !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.stageCounts)) return false;
  const stageIds = new Set<number>();
  let total = 0;
  for (const stage of data.stageCounts) {
    if (!stage || !Number.isSafeInteger(stage.statusId) || stage.statusId <= 0 || stageIds.has(stage.statusId)
      || (query.statusId !== undefined && stage.statusId !== query.statusId)
      || !Number.isSafeInteger(stage.total) || stage.total < 0 || stage.total > data.total - total) return false;
    stageIds.add(stage.statusId);
    total += stage.total;
  }
  return total === data.total;
}

function isCurrentStagePage(data: Awaited<ReturnType<typeof apiService.getSalesRequests>>, statusId: number, page: number, closed: boolean) {
  if (!data || data.page !== page || !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.items)
    || data.items.length > stagePageSize || data.items.length > data.total) return false;

  const ids = new Set<number>();
  for (const item of data.items) {
    if (!item || item.statusId !== statusId || (item.finalKind !== 'None') !== closed
      || !Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

function SalesRequestStage({ title, statusId, total, query, savedPage, onPageChange, onOpen, userName, moveTargets, moveDisabled, onMove }: {
  title: string;
  statusId: number;
  total: number;
  query: StageQuery;
  savedPage: number;
  onPageChange: (statusId: number, page: number) => void;
  onOpen: (id: number) => void;
  userName: (id: number) => string;
  moveTargets: SalesRequestStatusItem[];
  moveDisabled: boolean;
  onMove: (item: SalesRequestItem, target: SalesRequestStatusItem) => void;
}) {
  const page = Math.min(savedPage, Math.max(1, Math.ceil(total / stagePageSize)));
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ page: number; retry: number; items: SalesRequestItem[]; total: number; error?: string }>();
  useEffect(() => {
    if (page !== savedPage) onPageChange(statusId, page);
  }, [onPageChange, page, savedPage, statusId]);
  useEffect(() => {
    if (total === 0) return;
    const controller = new AbortController();
    void apiService.getSalesRequests({ ...query, statusId, page, pageSize: stagePageSize }, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        if (!isCurrentStagePage(data, statusId, page, query.closed === true)) {
          throw new Error('Не удалось подтвердить заявки этого этапа. Повторите загрузку колонки.');
        }
        const lastPage = Math.max(1, Math.ceil(data.total / stagePageSize));
        if (page > lastPage) onPageChange(statusId, lastPage);
        else setResult({ ...data, page, retry });
      })
      .catch(error => {
        if (!controller.signal.aborted) setResult({ page, retry, items: [], total, error: extractDisplayErrorMessage(error, 'Не удалось загрузить этап.') });
      });
    return () => controller.abort();
  }, [onPageChange, page, query, retry, statusId, total]);
  const current = result?.page === page && result.retry === retry ? result : null;
  const currentTotal = current?.total ?? total;
  return (
    <section aria-label={title} className="w-64 shrink-0 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
      <header className="flex items-start justify-between gap-2">
        <h2 className="break-words text-sm font-semibold">{title}</h2>
        <span className="text-sm tabular-nums text-slate-600" aria-label={`Заявок на этапе: ${currentTotal}`}>{currentTotal}</span>
      </header>
      {total === 0 || current?.total === 0 ? <p className="text-xs text-slate-600">Заявок нет.</p>
        : !current ? <p role="status" className="text-xs text-slate-600">Загрузка заявок…</p>
        : current.error ? <div className="text-xs">
          <p role="alert" className="text-rose-700">{current.error}</p>
          <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Повторить загрузку этапа</button>
        </div> : <ul className="space-y-2">
          {current.items.map(item => (
            <li key={item.id} className="rounded border border-slate-200 bg-white">
              <button type="button" onClick={() => onOpen(item.id)}
                className="block w-full space-y-1 rounded p-2 text-left text-sm hover:bg-slate-50">
                <span className="block break-words font-medium">№{item.id} · {item.clientName}</span>
                {item.summary && <span className="line-clamp-2 break-words text-slate-700">{item.summary}</span>}
                <span className="block break-words text-xs text-slate-600">
                  {SOURCE_LABELS[item.source] ?? item.source}{item.responsibleUserId ? ` · ${userName(item.responsibleUserId)}` : ''}
                </span>
                {isStageOverdue(item.slaDueAt)
                  ? <span className="block text-xs text-rose-700">Этап просрочен</span> : null}
              </button>
              {item.finalKind === 'None' && moveTargets.length > 0 && (
                <form className="flex gap-1 px-2 pb-2 text-xs" onSubmit={event => {
                  event.preventDefault();
                  if (moveDisabled) return;
                  const targetId = Number(new FormData(event.currentTarget).get('target'));
                  const target = moveTargets.find(stage => stage.id === targetId);
                  if (target) onMove(item, target);
                }}>
                  <select name="target" aria-label={`Новый этап заявки №${item.id}`} required disabled={moveDisabled}
                    className="min-w-0 flex-1 rounded border border-slate-300 px-1 py-1">
                    <option value="">Выберите этап</option>
                    {moveTargets.map(stage => <option key={stage.id} value={stage.id}>{stage.title}</option>)}
                  </select>
                  <button type="submit" disabled={moveDisabled} aria-label={`Перевести заявку №${item.id}`}
                    className="rounded border px-1 py-1 disabled:opacity-50">Перевести</button>
                </form>
              )}
            </li>
          ))}
        </ul>}
      {(page > 1 || currentTotal > stagePageSize) && <nav aria-label={`Страницы этапа «${title}»`} className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" className="underline disabled:opacity-50" disabled={page <= 1} onClick={() => onPageChange(statusId, page - 1)}>Назад</button>
        <span>Страница {page}</span>
        <button type="button" className="underline disabled:opacity-50" disabled={!current || Boolean(current.error) || page * stagePageSize >= currentTotal}
          onClick={() => onPageChange(statusId, page + 1)}>Далее</button>
      </nav>}
    </section>
  );
}

const emptyForm = () => ({
  source: '' as SalesRequestSource | '',
  query: '',
  clientId: null as number | null,
  newClient: false,
  newName: '',
  newPhone: '',
  newEmail: '',
  caseId: null as number | null,
  summary: '',
  amount: '',
});

/**
 * Раздел «Заявки»: список, создание с поиском клиента и проверкой дел, карточка с переходами по статусам.
 * Доступ задаёт серверный раздел прав «requests»; здесь только отображение и подсказки.
 */
export function SalesRequestsPage({ allowCreate, allowEdit, allowAnalytics, allowConfigure = false, initialRequestId = null, initialPosition, currentUserId = null, canOpenTasks = false, onOpenCaseTasks, onOpenResultCase }: SalesRequestsPageProps) {
  const toast = useToast();
  const dialog = useDialog();
  const timeZone = useUserTimeZone();
  const [statuses, setStatuses] = useState<SalesRequestStatusItem[]>([]);
  const [items, setItems] = useState<SalesRequestItem[]>([]);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState(initialPosition?.filters ?? defaultRequestFilters);
  const [listStatus, setListStatus] = useState<{
    filters: typeof filters; actorId: number | null; revision: number; error?: string;
  } | null>(null);
  const [assignees, setAssignees] = useState<TaskJournalAssignee[]>([]);
  const [detail, setDetail] = useState<SalesRequestDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [options, setOptions] = useState<SalesRequestClientOption[]>([]);
  const [selectedClient, setSelectedClient] = useState<SalesRequestClientOption | null>(null);
  const [clientCases, setClientCases] = useState<{ items: SalesRequestClientCaseOption[]; hasMore: boolean }>({ items: [], hasMore: false });
  const [casesLoading, setCasesLoading] = useState(false);
  const [editing, setEditing] = useState<{ summary: string; type: string; source: string; amount: string; comment: string; responsibleUserId: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taskForm, setTaskForm] = useState({ assigneeUserId: '', title: '' });
  const [contactComment, setContactComment] = useState('');
  const [analyticsPanel, setAnalyticsPanel] = useState<'report' | 'journal' | null>(null);
  const [journalContactPeriod, setJournalContactPeriod] = useState<{ actorId: number | null; from: string; to: string }>();
  const contactPeriod = journalContactPeriod?.actorId === currentUserId && allowAnalytics ? journalContactPeriod : undefined;
  useEffect(() => { setJournalContactPeriod(undefined); }, [currentUserId, allowAnalytics]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [view, setView] = useState<SalesRequestViewPosition['view']>(initialPosition?.view ?? 'list');
  const [revision, setRevision] = useState(0);
  const [boardRetry, setBoardRetry] = useState(0);

  const listSequence = useRef(0);
  const statusesSequence = useRef(0);
  const detailSequence = useRef(0);
  const loadedDetailSequence = useRef(0);
  const loadedDetailActorId = useRef<number | null>(null);
  const caseNavigationPending = useRef<AbortController | null>(null);
  const cancelCaseNavigation = useCallback(() => {
    caseNavigationPending.current?.abort();
    caseNavigationPending.current = null;
  }, []);
  const canEditRequest = useRef(allowEdit);
  canEditRequest.current = allowEdit;

  const statusById = useMemo(() => new Map(statuses.map((item) => [item.id, item])), [statuses]);
  const currentListStatus = listStatus?.filters === filters && listStatus.actorId === currentUserId
    && listStatus.revision === revision ? listStatus : null;
  const stageQuery = useMemo(() => ({
    statusId: filters.statusId ? Number(filters.statusId) : undefined,
    source: filters.source || undefined,
    responsibleUserId: filters.responsibleUserId ? Number(filters.responsibleUserId) : undefined,
    q: filters.q.trim() || undefined,
    closed: filters.closed,
    overdueOnly: filters.overdueOnly || undefined,
  }), [filters.statusId, filters.source, filters.responsibleUserId, filters.q, filters.closed, filters.overdueOnly]);
  const stagePageScope = useMemo(() => ({ stageQuery, currentUserId }), [stageQuery, currentUserId]);
  const [stagePages, setStagePages] = useState<{ scope: typeof stagePageScope; pages: Record<number, number> }>(() =>
    initialPosition?.stagePages ? { scope: stagePageScope, pages: initialPosition.stagePages } : undefined);
  const position: SalesRequestViewPosition = {
    filters, view, stagePages: stagePages?.scope === stagePageScope ? stagePages.pages : undefined,
  };
  const caseNavigationContext = useRef({ currentUserId, onOpenCaseTasks, onOpenResultCase, busy, request: detail?.request, position });
  caseNavigationContext.current = { currentUserId, onOpenCaseTasks, onOpenResultCase, busy, request: detail?.request, position };
  const changeStagePage = useCallback((statusId: number, page: number) => {
    setStagePages(previous => ({
      scope: stagePageScope,
      pages: { ...(previous?.scope === stagePageScope ? previous.pages : {}), [statusId]: page },
    }));
  }, [stagePageScope]);
  const boardKey = useMemo(() => ({ stageQuery, currentUserId, revision, boardRetry }), [stageQuery, currentUserId, revision, boardRetry]);
  const [boardResult, setBoardResult] = useState<{
    key: typeof boardKey; data?: Awaited<ReturnType<typeof apiService.getSalesRequestStageCounts>>; error?: string;
  }>();
  const currentBoard = boardResult?.key === boardKey ? boardResult : null;
  const boardColumns = useMemo(() => {
    if (!currentBoard?.data) return [];
    const counts = new Map(currentBoard.data.stageCounts.map(stage => [stage.statusId, stage.total]));
    const columns = new Map<number, { id: number; title: string; total: number }>();
    for (const status of [...statuses].sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)) {
      if ((status.isActive !== false || counts.has(status.id)) && (!filters.statusId || status.id === Number(filters.statusId))
        && (filters.closed ? status.finalKind !== 'None' : status.finalKind === 'None')) {
        columns.set(status.id, { id: status.id, title: status.title, total: counts.get(status.id) ?? 0 });
      }
    }
    for (const [id, total] of counts) {
      if (!columns.has(id)) columns.set(id, { id, title: statusById.get(id)?.title ?? `Этап №${id}`, total });
    }
    return [...columns.values()];
  }, [currentBoard, statuses, statusById, filters.statusId, filters.closed]);
  const userName = useCallback((id?: number | null) => assignees.find((item) => item.id === id)?.name ?? (id ? `№${id}` : ''), [assignees]);

  const loadList = useCallback(async () => {
    const sequence = ++listSequence.current;
    try {
      const page = await apiService.getSalesRequests({
        ...stageQuery,
        pageSize: listPageSize,
        page: filters.page,
      });
      if (sequence !== listSequence.current) return;
      const lastPage = Math.max(1, Math.ceil(page.total / listPageSize));
      if (filters.page > lastPage) {
        setFilters(current => current === filters ? { ...current, page: lastPage } : current);
        return;
      }
      setItems(page.items);
      setTotal(page.total);
      setListStatus({ filters, actorId: currentUserId, revision });
    } catch (error) {
      if (sequence === listSequence.current) {
        const message = extractDisplayErrorMessage(error, 'Не удалось загрузить заявки.');
        setListStatus({ filters, actorId: currentUserId, revision, error: message });
        toast.error(message, 'Заявки');
      }
    }
  }, [currentUserId, filters, revision, stageQuery, toast]);

  useEffect(() => {
    const sequence = detailSequence;
    sequence.current++;
    setDetail(null);
    setEditing(null);
    setConflict(false);
    setTaskForm({ assigneeUserId: '', title: '' });
    setContactComment('');
    return () => {
      sequence.current++;
      cancelCaseNavigation();
    };
  }, [cancelCaseNavigation, currentUserId]);

  useEffect(() => {
    if (initialRequestId) {
      void openDetail(initialRequestId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRequestId, currentUserId]);

  const loadStatuses = useCallback(() => {
    const sequence = ++statusesSequence.current;
    void apiService.getSalesRequestStatuses(true).then(items => {
      if (sequence === statusesSequence.current) setStatuses(items);
    }).catch(() => {
      if (sequence === statusesSequence.current) toast.error('Не удалось загрузить этапы воронки.', 'Заявки');
    });
  }, [toast]);

  useEffect(() => {
    loadStatuses();
    void apiService.getTaskJournalAssignees().then(setAssignees).catch(() => setAssignees([]));
  }, [loadStatuses]);

  useEffect(() => {
    if (view === 'list') void loadList();
    const sequence = listSequence;
    return () => { sequence.current++; };
  }, [loadList, view]);

  useEffect(() => {
    if (view !== 'board') return;
    const controller = new AbortController();
    void apiService.getSalesRequestStageCounts(boardKey.stageQuery, controller.signal)
      .then(data => {
        if (!confirmsStageCounts(data, boardKey.stageQuery)) throw new Error('Не удалось подтвердить количество заявок по этапам.');
        if (!controller.signal.aborted) setBoardResult({ key: boardKey, data });
      })
      .catch(error => {
        if (!controller.signal.aborted) setBoardResult({ key: boardKey, error: extractDisplayErrorMessage(error, 'Не удалось загрузить доску.') });
      });
    return () => controller.abort();
  }, [boardKey, view]);

  useEffect(() => {
    const text = form.query.trim();
    if (!creating || form.clientId || form.newClient || text.length < 2) {
      setOptions([]);
      return;
    }
    let active = true;
    const handle = window.setTimeout(() => {
      void apiService.searchSalesRequestClients(text).then((items) => { if (active) setOptions(items); }).catch(() => { if (active) setOptions([]); });
    }, 250);
    return () => { active = false; window.clearTimeout(handle); };
  }, [creating, form.clientId, form.newClient, form.query]);

  const openDetail = async (id: number) => {
    cancelCaseNavigation();
    const sequence = ++detailSequence.current;
    const actorId = currentUserId;
    try {
      const loaded = await apiService.getSalesRequest(id);
      if (sequence !== detailSequence.current || actorId !== caseNavigationContext.current.currentUserId) return;
      if (loaded?.request?.id !== id) throw new Error('Не удалось подтвердить номер открываемой заявки.');
      loadedDetailSequence.current = sequence;
      loadedDetailActorId.current = actorId;
      setDetail(loaded);
      setEditing(null);
      setConflict(false);
      setTaskForm({ assigneeUserId: '', title: '' });
      setContactComment('');
    } catch (error) {
      if (sequence === detailSequence.current && actorId === caseNavigationContext.current.currentUserId) toast.error(extractDisplayErrorMessage(error, 'Не удалось открыть заявку.'), 'Заявки');
    }
  };

  const closeDetail = () => {
    cancelCaseNavigation();
    // Ответ запроса, отправленного до закрытия карточки, не должен её снова открыть.
    detailSequence.current++;
    setDetail(null);
    setEditing(null);
    setConflict(false);
  };

  const openRequestCase = async (destination: 'tasks' | 'result') => {
    const openedRequest = detail?.request;
    if (!openedRequest) return;
    const openingResult = destination === 'result';
    const resolveCaseId = (request: SalesRequestItem) => openingResult
      ? (request.finalKind === 'Success' ? request.resultClientCaseId : null)
      : request.clientCaseId;
    const caseId = resolveCaseId(openedRequest);
    const sequence = detailSequence.current;
    const actorId = currentUserId;
    if (currentUserId === null || loadedDetailActorId.current !== currentUserId
      || busy || caseNavigationPending.current || loadedDetailSequence.current !== sequence
      || typeof caseId !== 'number' || !Number.isSafeInteger(caseId) || caseId <= 0) return;

    const controller = new AbortController();
    const currentNavigation = () => {
      const current = caseNavigationContext.current;
      const canNavigate = openingResult ? current.onOpenResultCase : current.onOpenCaseTasks;
      return canNavigate && !controller.signal.aborted && sequence === detailSequence.current && actorId === current.currentUserId && !current.busy
        && current.request?.id === openedRequest.id && resolveCaseId(current.request) === caseId ? current : null;
    };
    if (!currentNavigation()) return;
    caseNavigationPending.current = controller;
    try {
      if (editing || creating || taskForm.title.trim() || taskForm.assigneeUserId || contactComment.trim()) {
        const confirmed = await dialog.confirm({
          signal: controller.signal,
          title: openingResult ? 'Перейти к созданному делу?' : 'Перейти к задачам дела?',
          description: 'Открытые формы заявки и незавершённое поручение будут закрыты. Введённые данные не сохранятся.',
          confirmLabel: 'Перейти',
          cancelLabel: 'Остаться',
        });
        if (!confirmed) return;
      }
      if (!currentNavigation()) return;
      const latest = await apiService.getSalesRequest(openedRequest.id, controller.signal);
      const current = currentNavigation();
      if (!current) return;
      if (latest?.request?.id !== openedRequest.id) throw new Error('Не удалось подтвердить номер открытой заявки.');
      if (resolveCaseId(latest.request) !== caseId) {
        setDetail(latest);
        setRevision(value => value + 1);
        toast.info('Связь заявки с делом изменилась. Проверьте обновлённую карточку.', 'Заявки');
        return;
      }
      if (openingResult) current.onOpenResultCase?.(caseId, openedRequest.id, current.position);
      else current.onOpenCaseTasks?.(caseId);
    } catch (error) {
      if (currentNavigation()) toast.error(extractDisplayErrorMessage(error, 'Не удалось проверить связь заявки с делом.'), 'Заявки');
    } finally {
      if (caseNavigationPending.current === controller) caseNavigationPending.current = null;
    }
  };

  const caseSequence = useRef(0);
  const loadClientCases = async (clientId: number, skip: number) => {
    const sequence = ++caseSequence.current;
    setCasesLoading(true);
    try {
      const page = await apiService.getSalesRequestClientCases(clientId, skip, 20);
      if (sequence !== caseSequence.current) return;
      setClientCases((prev) => ({ items: skip === 0 ? page.items : [...prev.items, ...page.items], hasMore: page.hasMore }));
    } catch (error) {
      if (sequence === caseSequence.current) toast.error(extractDisplayErrorMessage(error, 'Не удалось загрузить дела клиента.'), 'Заявки');
    } finally {
      if (sequence === caseSequence.current) setCasesLoading(false);
    }
  };

  const closeEditAfterReload = () => {
    setEditing(null);
    setConflict(false);
  };

  const startEdit = (request: SalesRequestItem) => {
    setConflict(false);
    setEditing({
      summary: request.summary,
      type: request.type,
      source: request.source,
      amount: request.amount ? String(request.amount) : '',
      comment: request.comment ?? '',
      responsibleUserId: String(request.responsibleUserId),
    });
  };

  const saveEdit = () =>
    run(async () => {
      if (!detail || !editing) return;
      const amount = editing.amount.trim() === '' ? undefined : Number(editing.amount.replace(',', '.'));
      if (amount !== undefined && (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000_000_000)) {
        toast.error('Укажите сумму от 0 до 1 000 000 000 000.', 'Заявки');
        return;
      }
      const sequence = detailSequence.current;
      try {
        await apiService.updateSalesRequest(detail.request.id, {
          version: detail.request.version,
          summary: editing.summary.trim(),
          type: editing.type,
          source: editing.source,
          amount,
          comment: editing.comment,
          responsibleUserId: Number(editing.responsibleUserId),
        });
      } catch (error) {
        // Версия устарела: данные никто не затирает, сотрудник сначала перечитывает актуальную карточку.
        if (error instanceof Error && error.message.includes('уже изменили')) {
          if (sequence === detailSequence.current) setConflict(true);
          return;
        }
        throw error;
      }
      if (sequence === detailSequence.current) setEditing(null);
      setRevision(value => value + 1);
      if (sequence === detailSequence.current) await openDetail(detail.request.id);
    }, 'Не удалось сохранить заявку.');

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(extractDisplayErrorMessage(error, failure), 'Заявки');
    } finally {
      setBusy(false);
    }
  };

  const amountValue = Number(form.amount.replace(',', '.'));
  const canSubmit =
    !busy &&
    form.source !== '' &&
    form.summary.trim() !== '' &&
    (form.clientId !== null || (form.newClient && form.newName.trim() !== '' && form.newPhone.trim() !== ''));

  const submitCreate = () =>
    run(async () => {
      if (form.amount.trim() !== '' && (!Number.isFinite(amountValue) || amountValue < 0 || amountValue > 1_000_000_000_000)) {
        toast.error('Укажите сумму от 0 до 1 000 000 000 000.', 'Заявки');
        return;
      }
      const created = await apiService.createSalesRequest({
        source: form.source as SalesRequestSource,
        ...(form.clientId ? { clientId: form.clientId } : { newClientName: form.newName.trim(), newClientPhone: form.newPhone.trim(), newClientEmail: form.newEmail.trim() || undefined }),
        clientCaseId: form.caseId ?? undefined,
        summary: form.summary.trim(),
        amount: form.amount.trim() === '' ? undefined : amountValue,
      });
      setCreating(false);
      setForm(emptyForm());
      setSelectedClient(null);
      setClientCases({ items: [], hasMore: false });
      caseSequence.current++;
      setRevision(value => value + 1);
      await openDetail(created.id);
    }, 'Не удалось создать заявку.');

  const transition = (request: SalesRequestItem, target: SalesRequestStatusItem) =>
    run(async () => {
      if (!allowEdit || busy || request.finalKind !== 'None' || target.isActive === false || request.statusId === target.id) return;
      const sequence = detailSequence.current;
      const actorId = currentUserId;
      const isCurrentActor = () => actorId === caseNavigationContext.current.currentUserId;
      const isOpenRequest = () => isCurrentActor() && sequence === detailSequence.current && detail?.request.id === request.id;
      const refreshTransition = async () => {
        if (!isCurrentActor()) return;
        setRevision(value => value + 1);
        if (isOpenRequest()) await openDetail(request.id);
      };
      const handleTransitionError = async (error: unknown) => {
        if (!isCurrentActor()) return;
        if (error instanceof Error && error.message.includes('уже изменили')) {
          setRevision(value => value + 1);
          if (isOpenRequest()) setConflict(true);
        } else if (isUncertainSaveOutcome(error)) await refreshTransition();
        if (isCurrentActor()) throw error;
      };
      const applyTransition = async (forceCloseTasks?: true) => {
        const updated = await apiService.transitionSalesRequest(request.id, {
          toStatusId: target.id, version: request.version, forceCloseTasks,
        });
        if (!isCurrentActor()) return;
        await refreshTransition();
        if (isCurrentActor() && (updated?.id !== request.id || updated.statusId !== target.id || updated.finalKind !== target.finalKind
          || !Number.isSafeInteger(updated.version) || updated.version <= request.version)) {
          toast.info('Проверьте актуальный этап заявки после обновления.', 'Результат перехода требует проверки');
        }
      };
      try {
        await applyTransition();
      } catch (error) {
        if (!isCurrentActor()) return;
        const message = error instanceof Error ? error.message : '';
        if (target.finalKind === 'Failure' && message.includes('незакрытые задачи')) {
          const confirmed = await dialog.confirm({
            title: 'По заявке есть незакрытые задачи',
            description: 'Принудительно закрытые задачи будут отмечены как отменённые, а не выполненные. Закрыть заявку?',
            confirmLabel: 'Закрыть принудительно',
            cancelLabel: 'Отмена',
            variant: 'danger',
          });
          if (confirmed && isOpenRequest() && canEditRequest.current) {
            try { await applyTransition(true); }
            catch (forcedError) { await handleTransitionError(forcedError); }
          }
          return;
        }
        await handleTransitionError(error);
      }
    }, 'Не удалось сменить статус.');

  const openStatuses = detail ? statuses.filter((item) => item.id !== detail.request.statusId && item.isActive !== false) : [];
  const finalClosed = detail ? detail.request.finalKind !== 'None' : false;
  const resultCaseId = detail?.request.finalKind === 'Success' ? detail.request.resultClientCaseId : null;
  const hasResultCase = typeof resultCaseId === 'number' && Number.isSafeInteger(resultCaseId) && resultCaseId > 0;
  const stageEnteredAt = detail ? formatDateTimeInTimeZone(detail.request.statusEnteredAt, timeZone) : '';
  const stageDueAt = detail?.request.slaDueAt ? formatDateTimeInTimeZone(detail.request.slaDueAt, timeZone) : '';
  const stageOverdue = isStageOverdue(detail?.request.slaDueAt);

  return (
    <section className="space-y-3 p-3 lg:p-4" data-testid="sales-requests-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Заявки</h1>
        <div className="flex flex-wrap gap-2">
          {allowConfigure ? (
            <button type="button" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50" onClick={() => setSettingsOpen((value) => !value)}>
              Настройка воронки
            </button>
          ) : null}
          {allowAnalytics && <>
            <button
              type="button"
              aria-expanded={analyticsPanel === 'report'}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50"
              onClick={() => setAnalyticsPanel(value => value === 'report' ? null : 'report')}
            >
              Отчёт
            </button>
            <button type="button" aria-expanded={analyticsPanel === 'journal'}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50"
              onClick={() => {
                setJournalContactPeriod(undefined);
                setAnalyticsPanel(value => value === 'journal' ? null : 'journal');
              }}>
              Журнал
            </button>
          </>}
          {allowCreate ? (
            <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700" onClick={() => setCreating(true)}>
              Новая заявка
            </button>
          ) : null}
        </div>
      </div>
      {settingsOpen && allowConfigure ? <SalesRequestFunnelSettings statuses={statuses} assignees={assignees} onChanged={loadStatuses}
        onStageSaved={saved => {
          statusesSequence.current++;
          setStatuses(previous => {
            const existing = previous.find(status => status.id === saved.id);
            const updated = existing ? { ...existing, title: saved.title, sortOrder: saved.sortOrder, isActive: saved.isActive ?? existing.isActive } : saved;
            return [...previous.filter(status => status.id !== saved.id), updated]
              .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id);
          });
        }} /> : null}
      {analyticsPanel === 'report' && allowAnalytics && <SalesRequestReportPanel key={currentUserId ?? 'anonymous'}
        sourceLabels={SOURCE_LABELS} initialPeriod={contactPeriod} onShowContacts={period => {
          setJournalContactPeriod({ actorId: currentUserId, ...period });
          setAnalyticsPanel('journal');
        }} />}
      {analyticsPanel === 'journal' && allowAnalytics && <SalesRequestJournal
        key={`${currentUserId}:${contactPeriod?.from ?? ''}:${contactPeriod?.to ?? ''}`}
        contactReport={contactPeriod && {
          from: contactPeriod.from,
          to: contactPeriod.to,
          onReturn: () => setAnalyticsPanel('report'),
          onClear: () => setJournalContactPeriod(undefined),
        }}
        labels={EVENT_LABELS} statusName={id => statusById.get(id)?.title ?? `№${id}`}
        userName={userName} onOpenRequest={id => void openDetail(id)} />}

      <div className="flex flex-wrap items-end gap-2 text-sm">
        <select aria-label="Статус" value={filters.statusId} onChange={(event) => setFilters((prev) => ({ ...prev, statusId: event.target.value, page: 1 }))} className="rounded-lg border border-slate-300 px-2 py-1">
          <option value="">Все статусы</option>
          {statuses.map((item) => (
            <option key={item.id} value={item.id}>{item.title}</option>
          ))}
        </select>
        <select aria-label="Источник" value={filters.source} onChange={(event) => setFilters((prev) => ({ ...prev, source: event.target.value, page: 1 }))} className="rounded-lg border border-slate-300 px-2 py-1">
          <option value="">Все источники</option>
          {Object.entries(SOURCE_LABELS).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </select>
        <select aria-label="Ответственный" value={filters.responsibleUserId} onChange={(event) => setFilters((prev) => ({ ...prev, responsibleUserId: event.target.value, page: 1 }))} className="rounded-lg border border-slate-300 px-2 py-1">
          <option value="">Все ответственные</option>
          {assignees.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))}
        </select>
        <input aria-label="Поиск" placeholder="Клиент, телефон, суть" value={filters.q} onChange={(event) => setFilters((prev) => ({ ...prev, q: event.target.value, page: 1 }))} className="w-56 rounded-lg border border-slate-300 px-2 py-1" />
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={filters.closed} onChange={event => {
            const closed = event.target.checked;
            setFilters(prev => ({ ...prev, closed, overdueOnly: false, page: 1 }));
          }} />
          Закрытые
        </label>
        {!filters.closed && <label className="flex items-center gap-1">
          <input type="checkbox" checked={filters.overdueOnly} onChange={event => {
            const overdueOnly = event.target.checked;
            setFilters(prev => ({ ...prev, overdueOnly, page: 1 }));
          }} />
          Только просроченные
        </label>}
        {view === 'board' ? currentBoard?.data && <span className="text-slate-500">Всего: {currentBoard.data.total}</span>
          : currentListStatus && !currentListStatus.error && <span className="text-slate-500">Всего: {total}</span>}
        <div role="group" aria-label="Вид заявок" className="flex gap-1">
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}
            className="rounded border px-2 py-1 aria-pressed:bg-slate-100">Список</button>
          <button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')}
            className="rounded border px-2 py-1 aria-pressed:bg-slate-100">Доска</button>
        </div>
        <button type="button" disabled={busy || !(view === 'board' ? currentBoard : currentListStatus)}
          onClick={() => setRevision(value => value + 1)} className="rounded border px-2 py-1 disabled:opacity-50">
          Обновить заявки
        </button>
      </div>

      {view === 'board' ? (
        <section aria-label="Доска заявок">
          {!currentBoard ? <p role="status" className="text-sm text-slate-500">Загрузка доски…</p>
            : currentBoard.error ? <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="text-rose-700">{currentBoard.error}</p>
              <button type="button" className="underline" onClick={() => setBoardRetry(value => value + 1)}>Повторить загрузку доски</button>
            </div> : boardColumns.length ? <div className="flex gap-2 overflow-x-auto pb-2">
              {boardColumns.map(column => <SalesRequestStage key={column.id} title={column.title} statusId={column.id}
                total={column.total} query={stageQuery}
                savedPage={stagePages?.scope === stagePageScope ? stagePages.pages[column.id] ?? 1 : 1}
                onPageChange={changeStagePage} onOpen={id => void openDetail(id)} userName={userName}
                moveTargets={allowEdit ? statuses.filter(stage => stage.isActive !== false && stage.finalKind === 'None' && stage.id !== column.id) : []}
                moveDisabled={busy || Boolean(editing) || creating}
                onMove={(item, target) => void transition(item, target)} />)}
            </div> : <p className="py-3 text-sm text-slate-500">Заявок нет.</p>}
        </section>
      ) : !currentListStatus ? <p role="status" className="text-sm text-slate-500">Загрузка заявок…</p>
        : currentListStatus.error ? <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="text-rose-700">{currentListStatus.error}</p>
          <button type="button" className="underline" onClick={() => { setListStatus(null); void loadList(); }}>Повторить загрузку заявок</button>
        </div> : (
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-2 py-1 font-semibold">№</th>
              <th className="px-2 py-1 font-semibold">Дата</th>
              <th className="px-2 py-1 font-semibold">Клиент</th>
              <th className="px-2 py-1 font-semibold">Источник</th>
              <th className="px-2 py-1 font-semibold">Статус</th>
              <th className="px-2 py-1 font-semibold">Ответственный</th>
              <th className="px-2 py-1 text-right font-semibold">Сумма</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr key={item.id} className="cursor-pointer hover:bg-slate-50" onClick={() => void openDetail(item.id)}>
                <td className="px-2 py-1">{item.id}</td>
                <td className="px-2 py-1">{item.createdAt.slice(0, 10)}</td>
                <td className="px-2 py-1">{item.clientName}<span className="ml-1 text-xs text-slate-500">{item.clientPhone}</span></td>
                <td className="px-2 py-1">{SOURCE_LABELS[item.source] ?? item.source}</td>
                <td className="px-2 py-1">
                  {statusById.get(item.statusId)?.title ?? item.statusId}
                  {isStageOverdue(item.slaDueAt) ? <span className="ml-1 text-xs text-rose-600" title="Срок этапа истёк">просрочено</span> : null}
                </td>
                <td className="px-2 py-1">{userName(item.responsibleUserId)}</td>
                <td className="px-2 py-1 text-right">{item.amount ? money(item.amount) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {items.length === 0 ? <p className="py-3 text-sm text-slate-500">Заявок нет.</p> : null}
      </div>
      )}

      {view === 'list' && currentListStatus && !currentListStatus.error && total > listPageSize ? (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" disabled={filters.page === 1} onClick={() => setFilters((prev) => ({ ...prev, page: prev.page - 1 }))}>Предыдущие заявки</button>
          <span>Страница {filters.page} из {Math.ceil(total / listPageSize)}</span>
          <button type="button" disabled={filters.page * listPageSize >= total} onClick={() => setFilters((prev) => ({ ...prev, page: prev.page + 1 }))}>Следующие заявки</button>
        </div>
      ) : null}

      {creating ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-3" data-testid="sales-request-create">
          <h2 className="font-semibold text-slate-900">Новая заявка</h2>
          <div className="mt-2 grid gap-2 text-sm md:grid-cols-2">
            <label className="flex flex-col gap-1">
              Источник
              <select aria-label="Источник заявки" value={form.source} onChange={(event) => setForm((prev) => ({ ...prev, source: event.target.value as SalesRequestSource, page: 1 }))} className="rounded-lg border border-slate-300 px-2 py-1">
                <option value="">Выберите</option>
                {Object.entries(SOURCE_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Сумма (если уже известна)
              <input aria-label="Сумма заявки" inputMode="decimal" value={form.amount} onChange={(event) => setForm((prev) => ({ ...prev, amount: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1" />
            </label>
          </div>

          {form.clientId ? (
            <p className="mt-2 text-sm">
              Клиент: <b>{selectedClient?.name ?? form.query}</b>{' '}
              <button type="button" className="text-blue-600 underline" onClick={() => {
                  setSelectedClient(null);
                  caseSequence.current++;
                  setClientCases({ items: [], hasMore: false });
                  setCasesLoading(false);
                  setForm((prev) => ({ ...prev, clientId: null, caseId: null }));
                }}>изменить</button>
            </p>
          ) : form.newClient ? (
            <div className="mt-2 grid gap-2 text-sm md:grid-cols-3">
              <input aria-label="ФИО нового клиента" placeholder="ФИО" value={form.newName} onChange={(event) => setForm((prev) => ({ ...prev, newName: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1" />
              <input aria-label="Телефон нового клиента" placeholder="Телефон" value={form.newPhone} onChange={(event) => setForm((prev) => ({ ...prev, newPhone: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1" />
              <input aria-label="Email нового клиента" placeholder="Email (необязательно)" value={form.newEmail} onChange={(event) => setForm((prev) => ({ ...prev, newEmail: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1" />
            </div>
          ) : (
            <div className="mt-2 text-sm">
              <input aria-label="Поиск клиента" placeholder="Клиент: ФИО, телефон или email" value={form.query} onChange={(event) => setForm((prev) => ({ ...prev, query: event.target.value }))} className="w-full rounded-lg border border-slate-300 px-2 py-1" />
              <ul className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-100">
                {options.map((option) => (
                  <li key={option.id}>
                    <button type="button" className="w-full px-2 py-1 text-left hover:bg-slate-50" onClick={() => {
                        setSelectedClient(option);
                        setClientCases({ items: [], hasMore: false });
                        void loadClientCases(option.id, 0);
                        setForm((prev) => ({ ...prev, clientId: option.id }));
                      }}>
                      {option.name} <span className="text-xs text-slate-500">{option.phone}</span>
                      <span className="ml-2 text-xs text-slate-500">дел: {option.casesCount}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className="mt-1 text-blue-600 underline" onClick={() => setForm((prev) => ({ ...prev, newClient: true, newName: prev.query }))}>+ Добавить нового</button>
            </div>
          )}

          {selectedClient && selectedClient.casesCount > 0 ? (
            <fieldset className="mt-2 text-sm" data-testid="sales-request-cases">
              <legend className="font-medium">У клиента дел: {selectedClient.casesCount} — по какому обращение?</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="request-case" checked={form.caseId === null} onChange={() => setForm((prev) => ({ ...prev, caseId: null }))} />
                Новое обращение
              </label>
              {clientCases.items.map((item) => (
                <label key={item.id} className="flex flex-wrap items-center gap-2">
                  <input type="radio" name="request-case" checked={form.caseId === item.id} onChange={() => setForm((prev) => ({ ...prev, caseId: item.id }))} />
                  №{item.caseNumber} {item.title}
                  <span className="text-xs text-slate-500">
                    {item.status}{item.lawyerName ? ` · юрист ${item.lawyerName}` : ''} · договор: {CONTRACT_MODE_LABELS[item.contractMode]}
                    {item.lastActivityAt ? ` · последнее действие ${item.lastActivityAt.slice(0, 10)}` : ''}
                  </span>
                </label>
              ))}
              {clientCases.hasMore ? (
                <button type="button" disabled={casesLoading} className="mt-1 text-blue-600 underline" onClick={() => void loadClientCases(selectedClient.id, clientCases.items.length)}>
                  Показать ещё дела
                </button>
              ) : null}
            </fieldset>
          ) : null}

          <label className="mt-2 flex flex-col gap-1 text-sm">
            Суть запроса
            <textarea aria-label="Суть запроса" rows={3} value={form.summary} onChange={(event) => setForm((prev) => ({ ...prev, summary: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1" />
          </label>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={!canSubmit} onClick={() => void submitCreate()} className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700 disabled:opacity-50">Сохранить</button>
            <button type="button" disabled={busy} onClick={() => {
              setCreating(false);
              setForm(emptyForm());
              setSelectedClient(null);
              caseSequence.current++;
              setClientCases({ items: [], hasMore: false });
              setCasesLoading(false);
            }} className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm">Отмена</button>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-3" data-testid="sales-request-detail">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold text-slate-900">Заявка №{detail.request.id} · {detail.request.clientName}</h2>
              <p className="text-sm text-slate-600">
                {statusById.get(detail.request.statusId)?.title} · {SOURCE_LABELS[detail.request.source]} · {TYPE_LABELS[detail.request.type]}
                {detail.request.linkedCaseWasClosed ? ' · по закрытому делу' : ''}
              </p>
            </div>
            <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={closeDetail}>Закрыть</button>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-sm">{detail.request.summary}</p>
          {!finalClosed && (stageEnteredAt || stageDueAt) && <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {stageEnteredAt && <div>
              <dt className="text-slate-600">На этапе с</dt>
              <dd><time dateTime={parseInstant(detail.request.statusEnteredAt).toISOString()}>{stageEnteredAt}</time></dd>
            </div>}
            {stageDueAt && detail.request.slaDueAt && <div>
              <dt className="text-slate-600">Срок этапа</dt>
              <dd className={stageOverdue ? 'text-rose-700' : undefined}>
                <time dateTime={parseInstant(detail.request.slaDueAt).toISOString()}>{stageDueAt}</time>
                {stageOverdue && ' · просрочен'}
              </dd>
            </div>}
          </dl>}
          {detail.request.comment ? <p className="mt-1 text-xs text-slate-500">{detail.request.comment}</p> : null}
          <SalesRequestInvoice key={`${detail.request.id}:${currentUserId}`} requestId={detail.request.id} version={detail.request.version}
            canEdit={allowEdit && !finalClosed && !editing && !busy}
            onSaved={(item, previousVersion) => setDetail((current) => current?.request.id === item.id && current.request.version === previousVersion
              ? { ...current, request: { ...item, slaDueAt: item.statusId === current.request.statusId
                && parseInstant(item.statusEnteredAt).getTime() === parseInstant(current.request.statusEnteredAt).getTime()
                && item.finalKind === 'None'
                ? item.slaDueAt ?? current.request.slaDueAt : item.slaDueAt } } : current)} />
          {onOpenCaseTasks && typeof detail.request.clientCaseId === 'number'
            && Number.isSafeInteger(detail.request.clientCaseId) && detail.request.clientCaseId > 0 ? (
              <div className="mt-2 text-sm">
                <button type="button" disabled={busy} onClick={() => void openRequestCase('tasks')} className="text-blue-700 underline disabled:opacity-50">
                  Открыть задачи дела
                </button>
                <p className="mt-1 text-xs text-slate-500">Рабочая задача создаётся в деле и не открывает заявку юристу. Данные заявки не переносятся.</p>
              </div>
            ) : null}
          {allowEdit && !finalClosed ? (
            editing ? (
              <div className="mt-2 grid gap-2 rounded-lg border border-slate-200 p-2 text-sm" data-testid="sales-request-edit">
                {conflict ? (
                  <p role="alert" className="text-rose-700">
                    Заявку уже изменил другой сотрудник. Ваши правки не сохранены.{' '}
                    <button type="button" className="underline" onClick={() => void openDetail(detail.request.id).then(closeEditAfterReload)}>Загрузить актуальную карточку</button>
                  </p>
                ) : null}
                <textarea aria-label="Суть запроса (правка)" rows={3} value={editing.summary} onChange={(event) => setEditing((prev) => (prev ? { ...prev, summary: event.target.value } : prev))} className="rounded-lg border border-slate-300 px-2 py-1" />
                <div className="flex flex-wrap gap-2">
                  <select aria-label="Источник (правка)" value={editing.source} onChange={(event) => setEditing((prev) => (prev ? { ...prev, source: event.target.value } : prev))} className="rounded-lg border border-slate-300 px-2 py-1">
                    {Object.entries(SOURCE_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                  <select aria-label="Тип (правка)" value={editing.type} onChange={(event) => setEditing((prev) => (prev ? { ...prev, type: event.target.value } : prev))} className="rounded-lg border border-slate-300 px-2 py-1">
                    {Object.entries(TYPE_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                  <select aria-label="Ответственный (правка)" value={editing.responsibleUserId} onChange={(event) => setEditing((prev) => (prev ? { ...prev, responsibleUserId: event.target.value } : prev))} className="rounded-lg border border-slate-300 px-2 py-1">
                    {assignees.map((item) => (
                      <option key={item.id} value={item.id}>{item.name}</option>
                    ))}
                  </select>
                  <input aria-label="Сумма (правка)" inputMode="decimal" value={editing.amount} onChange={(event) => setEditing((prev) => (prev ? { ...prev, amount: event.target.value } : prev))} className="w-32 rounded-lg border border-slate-300 px-2 py-1" />
                </div>
                <textarea aria-label="Комментарий (правка)" rows={2} value={editing.comment} onChange={(event) => setEditing((prev) => (prev ? { ...prev, comment: event.target.value } : prev))} className="rounded-lg border border-slate-300 px-2 py-1" />
                <div className="flex gap-2">
                  <button type="button" disabled={busy || editing.summary.trim() === ''} onClick={() => void saveEdit()} className="rounded-lg bg-blue-600 px-3 py-1 text-white disabled:opacity-50">Сохранить правки</button>
                  <button type="button" onClick={() => { setEditing(null); setConflict(false); }} className="rounded-lg border border-slate-200 px-3 py-1">Отмена</button>
                </div>
              </div>
            ) : (
              <button type="button" className="mt-2 text-sm text-blue-600 underline" onClick={() => startEdit(detail.request)}>Изменить данные заявки</button>
            )
          ) : null}

          {allowEdit && !finalClosed ? (
            <div className="mt-3 flex flex-wrap items-end gap-2 text-sm">
              {openStatuses.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void transition(detail.request, item)}
                  className={`rounded-lg border px-2 py-1 disabled:opacity-50 ${item.finalKind === 'Failure' ? 'border-rose-300 text-rose-700' : item.finalKind === 'Success' ? 'border-emerald-300 text-emerald-700' : 'border-slate-200 text-slate-700'}`}
                >
                  {item.title}
                </button>
              ))}
            </div>
          ) : null}
          {finalClosed ? (
            <div className="mt-2 text-sm text-slate-600">
              <p>
                Заявка закрыта{detail.request.closedAt ? ` ${detail.request.closedAt.slice(0, 10)}` : ''}.
                {hasResultCase ? ` Создано дело №${resultCaseId}.` : ''}
              </p>
              {hasResultCase && onOpenResultCase ? (
                <button type="button" disabled={busy} onClick={() => void openRequestCase('result')}
                  className="mt-1 text-blue-700 underline disabled:opacity-50">Открыть созданное дело</button>
              ) : null}
            </div>
          ) : null}

          <h3 className="mt-3 text-sm font-semibold text-slate-700">Задачи по заявке</h3>
          <ul className="mt-1 space-y-0.5 text-sm" data-testid="sales-request-tasks">
            {detail.tasks.map((task) => (
              <li key={task.id}>
                {task.status === 'done' ? '✅' : task.status === 'cancelled' ? '⛔' : '•'}{' '}
                {canOpenTasks && Number.isSafeInteger(task.id) && task.id > 0 ? (
                  <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline hover:text-blue-900">{task.title}</a>
                ) : task.title} · {task.assigneeName} · до {task.dueAt.slice(0, 10)}
              </li>
            ))}
            {detail.tasks.length === 0 ? <li className="text-slate-500">Задач нет.</li> : null}
          </ul>
          {allowEdit && !finalClosed ? (
            <div className="mt-2 flex flex-wrap items-end gap-2 text-sm">
              <select aria-label="Исполнитель задачи" value={taskForm.assigneeUserId} onChange={(event) => setTaskForm((prev) => ({ ...prev, assigneeUserId: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1">
                <option value="">Исполнитель</option>
                {assignees.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
              <input aria-label="Текст задачи" placeholder="Поставить задачу" value={taskForm.title} onChange={(event) => setTaskForm((prev) => ({ ...prev, title: event.target.value }))} className="w-64 rounded-lg border border-slate-300 px-2 py-1" />
              <button
                type="button"
                disabled={busy || !taskForm.assigneeUserId || !taskForm.title.trim()}
                onClick={() =>
                  void run(async () => {
                    const sequence = detailSequence.current;
                    await apiService.createSalesRequestTask(detail.request.id, { assigneeUserId: Number(taskForm.assigneeUserId), title: taskForm.title.trim() });
                    if (sequence === detailSequence.current) await openDetail(detail.request.id);
                  }, 'Не удалось поставить задачу.')
                }
                className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50"
              >
                Поставить задачу
              </button>
            </div>
          ) : null}

          {allowEdit && !finalClosed && !editing && <form className="mt-3 flex flex-wrap items-end gap-2 text-sm" onSubmit={event => {
            event.preventDefault();
            const comment = contactComment.trim();
            if (busy || !comment) return;
            void run(async () => {
              const sequence = detailSequence.current;
              const result = await apiService.recordSalesRequestContact(detail.request.id, { version: detail.request.version, comment });
              if (sequence !== detailSequence.current) return;
              setDetail(current => current && current.request.id === detail.request.id && current.request.version === detail.request.version
                ? { ...current, request: { ...current.request, version: result.version }, events: [...current.events, result.event] }
                : current);
              setContactComment('');
            }, 'Не удалось записать контакт.');
          }}>
            <label className="grid w-full max-w-md gap-1">Итог контакта с клиентом
              <textarea rows={2} maxLength={1000} value={contactComment} disabled={busy}
                onChange={event => setContactComment(event.target.value)} className="rounded-lg border border-slate-300 px-2 py-1" />
            </label>
            <button type="submit" disabled={busy || !contactComment.trim()}
              className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50">Записать контакт</button>
          </form>}
          <h3 className="mt-3 text-sm font-semibold text-slate-700">История</h3>
          <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
            {detail.events.map((event) => (
              <li key={event.id}>
                {formatDateTimeInTimeZone(event.createdAt, timeZone)} · {EVENT_LABELS[event.kind] ?? event.kind}
                {event.toStatusId ? ` → ${statusById.get(event.toStatusId)?.title ?? ''}` : ''}
                {event.comment ? ` · ${event.comment}` : ''}
                {event.userId ? ` · ${userName(event.userId)}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
