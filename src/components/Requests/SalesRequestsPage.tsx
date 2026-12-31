import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { captureAuthSessionIdentity } from '../../services/authService';
import { useUserTimeZone } from '../../hooks/useUserTimeZone';
import { useDialog } from '../../hooks/useDialog';
import { useToast } from '../../hooks/useToast';
import { apiService } from '../../services/api';
import type {
  SalesRequestCreateInput,
  SalesRequestDetail,
  SalesRequestItem,
  SalesRequestStatusItem,
} from '../../types';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { formatDateInTimeZone, formatDateTimeInTimeZone, fromTimeZoneDateTimeInput, toTimeZoneDateTimeInput } from '../../utils/timeZoneDate';
import { SalesRequestCreateForm } from './SalesRequestCreateForm';
import { SalesRequestList } from './SalesRequestList';
import { SalesRequestTasks } from './SalesRequestTasks';
import { SalesRequestAnalytics } from './SalesRequestAnalytics';
import { EVENT_LABELS, SOURCE_LABELS, TYPE_LABELS, money } from './salesRequestLabels';
import { SalesRequestFunnelSettings } from './SalesRequestFunnelSettings';
import { SalesRequestInvoice } from './SalesRequestInvoice';
import type { TaskJournalAssignee } from '../../utils/taskJournalStore';

interface SalesRequestsPageProps {
  allowCreate: boolean;
  allowEdit: boolean;
  allowAnalytics: boolean;
  allowConfigure?: boolean;
  initialRequestId?: number | null;
  currentUserId?: number | null;
  requestAccessKey?: string;
  onDetailClose?: () => void;
  canOpenTasks?: boolean;
  onOpenCaseTasks?: (caseId: number) => void;
}

const emptyTask = { assigneeUserId: '', title: '', dueAt: '' };

/**
 * Раздел «Заявки»: список, создание с поиском клиента и проверкой дел, карточка с переходами по статусам.
 * Доступ задаёт серверный раздел прав «requests»; здесь только отображение и подсказки.
 */
export function SalesRequestsPage(props: SalesRequestsPageProps) {
  const { epoch, actor } = captureAuthSessionIdentity();
  const key = JSON.stringify([epoch, actor, props.currentUserId, props.requestAccessKey,
    props.allowCreate, props.allowEdit, props.allowConfigure]);
  const [deniedKey, setDeniedKey] = useState<string | null>(null);
  const onDenied = useCallback(() => setDeniedKey(key), [key]);
  const { initialRequestId, onDetailClose } = props;
  useEffect(() => {
    if (initialRequestId && deniedKey === key) onDetailClose?.();
  }, [deniedKey, initialRequestId, key, onDetailClose]);
  if (deniedKey === key) {
    return (
      <section className="space-y-2 p-3 lg:p-4">
        <p role="alert">Нет доступа к списку заявок.</p>
        <button type="button" className="text-sm text-blue-700 underline" onClick={() => setDeniedKey(null)}>
          Повторить проверку доступа
        </button>
      </section>
    );
  }
  return <SalesRequestsWorkspace key={key} {...props} onDenied={onDenied} />;
}

function deniedRead(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return [401, 403, 404].some(code => status === code || isHttpErrorStatus(error, code));
}

function SalesRequestsWorkspace({ allowCreate, allowEdit, allowAnalytics, allowConfigure = false, initialRequestId = null,
  currentUserId = null, canOpenTasks = false, onOpenCaseTasks, onDetailClose, onDenied }: SalesRequestsPageProps & { onDenied: () => void }) {
  const toast = useToast();
  const dialog = useDialog();
  const [statuses, setStatuses] = useState<SalesRequestStatusItem[]>([]);
  const timeZoneId = useUserTimeZone();
  const [now, setNow] = useState(Date.now);
  const [reload, setReload] = useState(0);
  const refreshList = () => setReload((value) => value + 1);
  const { capture: captureAccess, begin: beginCreate } = useDocumentDeliveryOwner('requests');
  const [excluded, setExcluded] = useState<number[]>([]);
  const [assignees, setAssignees] = useState<TaskJournalAssignee[]>([]);
  const [detail, setDetail] = useState<SalesRequestDetail | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<{ summary: string; type: string; source: string; amount: string; comment: string; responsibleUserId: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [taskForm, setTaskForm] = useState(emptyTask);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const detailSequence = useRef(0);
  const loadedDetailSequence = useRef(0);
  const loadedDetailActorId = useRef<number | null>(null);
  const caseNavigation = useDocumentDeliveryOwner(JSON.stringify([Boolean(onOpenCaseTasks), detail?.request.id,
    detail?.request.version, detail?.request.clientCaseId, busy]));
  const caseNavigationContext = useRef({ currentUserId, onOpenCaseTasks, busy });
  caseNavigationContext.current = { currentUserId, onOpenCaseTasks, busy };

  const statusById = useMemo(() => new Map(statuses.map((item) => [item.id, item])), [statuses]);
  const userName = useCallback((id?: number | null) => assignees.find((item) => item.id === id)?.name ?? (id ? `№${id}` : ''), [assignees]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    const sequence = detailSequence;
    return () => { window.clearInterval(timer); sequence.current++; };
  }, []);

  useEffect(() => {
    if (!allowCreate) setCreating(false);
    if (!allowEdit) {
      setEditing(null);
      setConflict(false);
      setTaskForm(emptyTask);
    }
  }, [allowCreate, allowEdit]);

  useEffect(() => {
    if (initialRequestId) {
      void openDetail(initialRequestId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRequestId, currentUserId, captureAccess]);

  const loadStatuses = useCallback(() => {
    void apiService.getSalesRequestStatuses().then(setStatuses).catch(() => setStatuses([]));
  }, []);

  useEffect(() => {
    loadStatuses();
    void apiService.getTaskJournalAssignees().then(setAssignees).catch(() => setAssignees([]));
  }, [loadStatuses]);

  const openDetail = async (id: number) => {
    const owner = captureAccess();
    if (!owner || !Number.isSafeInteger(id) || id <= 0) return;
    const sequence = ++detailSequence.current;
    if (initialRequestId && initialRequestId !== id) onDetailClose?.();
    const actorId = currentUserId;
    if (detail && detail.request.id !== id) {
      setDetail(null);
      setEditing(null);
      setConflict(false);
    }
    try {
      const loaded = await apiService.getSalesRequest(id);
      if (!owner.isCurrent() || sequence !== detailSequence.current || actorId !== caseNavigationContext.current.currentUserId) return;
      if (loaded.request.id !== id) throw new Error('Получена другая заявка. Откройте карточку повторно.');
      loadedDetailSequence.current = sequence;
      loadedDetailActorId.current = actorId;
      setExcluded(previous => previous.filter(key => key !== id));
      setDetail(loaded);
      setEditing(null);
      setConflict(false);
      setTaskForm(emptyTask);
    } catch (error) {
      if (!owner.isCurrent() || sequence !== detailSequence.current || actorId !== caseNavigationContext.current.currentUserId) return;
      if (deniedRead(error)) {
        closeDetail();
        setExcluded(previous => previous.includes(id) ? previous : [...previous, id]);
      } else if (detail?.request.id === id) loadedDetailSequence.current = sequence;
      toast.error(extractDisplayErrorMessage(error, 'Не удалось открыть заявку.'), 'Заявки');
    }
  };

  const closeDetail = () => {
    // Ответ запроса, отправленного до закрытия карточки, не должен её снова открыть.
    detailSequence.current++;
    onDetailClose?.();
    setTaskForm(emptyTask);
    setDetail(null);
    setEditing(null);
    setConflict(false);
  };

  const openLinkedCaseTasks = async () => {
    const caseId = detail?.request.clientCaseId;
    const sequence = detailSequence.current;
    const actorId = currentUserId;
    if (!onOpenCaseTasks || currentUserId === null || loadedDetailActorId.current !== currentUserId
      || busy || loadedDetailSequence.current !== sequence
      || typeof caseId !== 'number' || !Number.isSafeInteger(caseId) || caseId <= 0) return;

    const operation = caseNavigation.begin();
    if (!operation) return;
    try {
      if (editing || creating || taskForm.title.trim() || taskForm.assigneeUserId || taskForm.dueAt) {
        const confirmed = await dialog.confirm({
          title: 'Перейти к задачам дела?',
          description: 'Открытые формы заявки и незавершённое поручение будут закрыты. Введённые данные не сохранятся.',
          confirmLabel: 'Перейти',
          cancelLabel: 'Остаться',
        });
        if (!confirmed) return;
      }
      const current = caseNavigationContext.current;
      if (!operation.isCurrent() || sequence !== detailSequence.current || actorId !== current.currentUserId || current.busy || !current.onOpenCaseTasks) return;
      current.onOpenCaseTasks(caseId);
    } finally {
      operation.finish();
    }
  };

  const startEdit = (request: SalesRequestItem) => {
    setConflict(false);
    setEditing({
      summary: request.summary,
      type: request.type,
      source: request.source,
      amount: request.amount == null ? '' : String(request.amount),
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
      refreshList();
      if (sequence === detailSequence.current) await openDetail(detail.request.id);
    }, 'Не удалось сохранить заявку.');

  const run = async (action: () => Promise<void>, failure: string) => {
    const owner = captureAccess();
    if (!owner) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (owner.isCurrent()) toast.error(extractDisplayErrorMessage(error, failure), 'Заявки');
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = (input: SalesRequestCreateInput) => {
    const operation = beginCreate();
    if (!operation) return;
    return run(async () => {
      const sequence = detailSequence.current;
      const created = await apiService.createSalesRequest(input);
      if (!operation.isCurrent()) return;
      setCreating(false);
      refreshList();
      if (sequence === detailSequence.current) await openDetail(created.id);
    }, 'Не удалось создать заявку.').finally(operation.finish);
  };

  const createTask = () => run(async () => {
    if (!detail || !allowEdit) return;
    const sequence = detailSequence.current;
    const dueAt = taskForm.dueAt ? fromTimeZoneDateTimeInput(taskForm.dueAt, timeZoneId) : undefined;
    if (dueAt && toTimeZoneDateTimeInput(dueAt, timeZoneId) !== taskForm.dueAt) {
      toast.error('Проверьте дату и время в часовом поясе профиля.', 'Заявки');
      return;
    }
    const created = await apiService.createSalesRequestTask(detail.request.id, {
      assigneeUserId: Number(taskForm.assigneeUserId), title: taskForm.title.trim(), dueAt,
    });
    if (sequence !== detailSequence.current) return;
    setTaskForm(emptyTask);
    setDetail((current) => current && { ...current, tasks: [...current.tasks, created] });
    await openDetail(detail.request.id);
  }, 'Не удалось поставить задачу.');

  const transition = (target: SalesRequestStatusItem, force = false) =>
    run(async () => {
      if (!detail || !allowEdit) return;
      const owner = captureAccess();
      if (!owner) return;
      const sequence = detailSequence.current;
      try {
        const updated = await apiService.transitionSalesRequest(detail.request.id, {
          toStatusId: target.id,
          version: detail.request.version,
          forceCloseTasks: force || undefined,
        });
        refreshList();
        if (sequence === detailSequence.current) await openDetail(updated.id);
      } catch (error) {
        if (sequence !== detailSequence.current || !owner.isCurrent()) return;
        const message = error instanceof Error ? error.message : '';
        if (target.finalKind !== 'Success' && !force && message.includes('незакрытые задачи')) {
          const confirmed = await dialog.confirm({
            title: 'По заявке есть незакрытые задачи',
            description: 'Принудительно закрытые задачи будут отмечены как отменённые, а не выполненные. Закрыть заявку?',
            confirmLabel: 'Закрыть принудительно',
            cancelLabel: 'Отмена',
            variant: 'danger',
          });
          if (confirmed && sequence === detailSequence.current && owner.isCurrent()) {
            await transition(target, true);
          }
          return;
        }
        throw error;
      }
    }, 'Не удалось сменить статус.');

  const openStatuses = detail ? statuses.filter((item) => item.id !== detail.request.statusId) : [];
  const finalClosed = detail ? detail.request.finalKind !== 'None' : false;

  return (
    <section className="space-y-3 p-3 lg:p-4" data-testid="sales-requests-page"
      data-unsaved={Boolean(creating || editing || (detail && (taskForm.title.trim() || taskForm.assigneeUserId || taskForm.dueAt)))}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">Заявки</h1>
        <div className="flex flex-wrap gap-2">
          {allowConfigure ? (
            <button type="button" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50" onClick={() => setSettingsOpen((value) => !value)}>
              Настройка воронки
            </button>
          ) : null}
          {allowCreate ? (
            <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700" onClick={() => setCreating(true)}>
              Новая заявка
            </button>
          ) : null}
        </div>
      </div>
      {settingsOpen && allowConfigure ? <SalesRequestFunnelSettings statuses={statuses} assignees={assignees} onChanged={loadStatuses} /> : null}
      {allowAnalytics ? (
        <SalesRequestAnalytics statusById={statusById} userName={userName} onOpen={openDetail} timeZoneId={timeZoneId} />
      ) : null}
      {creating && allowCreate ? (
        <SalesRequestCreateForm currentUserId={currentUserId} assignees={assignees} busy={busy} timeZoneId={timeZoneId} onSubmit={submitCreate} onCancel={() => setCreating(false)} />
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
          <p className="mt-1 text-sm text-slate-600">
            {detail.request.clientPhone} · Ответственный: {userName(detail.request.responsibleUserId)}
            {detail.request.amount != null ? ` · Сумма заявки: ${money(detail.request.amount)} ₽` : ''}
          </p>
          <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{detail.request.summary}</p>
          {detail.request.comment ? <p className="mt-1 text-xs text-slate-500">{detail.request.comment}</p> : null}
          <SalesRequestInvoice key={`${detail.request.id}:${currentUserId}`} requestId={detail.request.id} version={detail.request.version}
            canEdit={allowEdit && !finalClosed && !editing && !busy}
            onSaved={(item, previousVersion) => setDetail((current) => current?.request.id === item.id && current.request.version === previousVersion
              ? { ...current, request: item } : current)} />
          {onOpenCaseTasks && typeof detail.request.clientCaseId === 'number'
            && Number.isSafeInteger(detail.request.clientCaseId) && detail.request.clientCaseId > 0 ? (
              <div className="mt-2 text-sm">
                <button type="button" disabled={busy} onClick={() => void openLinkedCaseTasks()} className="text-blue-700 underline disabled:opacity-50">
                  Открыть задачи дела
                </button>
                <p className="mt-1 text-xs text-slate-500">Рабочая задача создаётся в деле и не открывает заявку юристу. Данные заявки не переносятся.</p>
              </div>
            ) : null}
          {allowEdit && !finalClosed ? (
            editing ? (
              <fieldset disabled={busy} className="mt-2 grid gap-2 rounded-lg border border-slate-200 p-2 text-sm" data-testid="sales-request-edit">
                {conflict ? (
                  <p role="alert" className="text-rose-700">
                    Заявку уже изменил другой сотрудник. Ваши правки не сохранены.{' '}
                    <button type="button" className="underline" onClick={() => void openDetail(detail.request.id)}>Загрузить актуальную карточку</button>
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
                  <button type="button" disabled={busy || conflict || editing.summary.trim() === ''} onClick={() => void saveEdit()} className="rounded-lg bg-blue-600 px-3 py-1 text-white disabled:opacity-50">Сохранить правки</button>
                  <button type="button" onClick={() => { setEditing(null); setConflict(false); }} className="rounded-lg border border-slate-200 px-3 py-1">Отмена</button>
                </div>
              </fieldset>
            ) : (
              <button type="button" disabled={busy} className="mt-2 text-sm text-blue-600 underline" onClick={() => startEdit(detail.request)}>Изменить данные заявки</button>
            )
          ) : null}

          {allowEdit && !finalClosed ? (
            <div className="mt-3 flex flex-wrap items-end gap-2 text-sm">
              {openStatuses.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy || Boolean(editing)}
                  onClick={() => void transition(item)}
                  className={`rounded-lg border px-2 py-1 disabled:opacity-50 ${item.finalKind === 'Failure' ? 'border-rose-300 text-rose-700' : item.finalKind === 'Success' ? 'border-emerald-300 text-emerald-700' : 'border-slate-200 text-slate-700'}`}
                >
                  {item.title}
                </button>
              ))}
            </div>
          ) : null}
          {finalClosed ? (
            <p className="mt-2 text-sm text-slate-600">
              Заявка закрыта{detail.request.closedAt ? ` ${formatDateInTimeZone(detail.request.closedAt, timeZoneId)}` : ''}.
              {detail.request.resultClientCaseId ? ` Создано дело №${detail.request.resultClientCaseId}.` : ''}
            </p>
          ) : null}

          <SalesRequestTasks key={detail.request.id} tasks={detail.tasks} currentUserId={currentUserId}
            canOpenTasks={canOpenTasks} timeZoneId={timeZoneId} now={now}
            showSuccessHint={allowEdit && !finalClosed && openStatuses.some((item) => item.finalKind === 'Success')} />
          {allowEdit && !finalClosed ? (
            <fieldset disabled={busy || Boolean(editing)} className="mt-2 flex min-w-0 flex-wrap items-end gap-2 text-sm">
              <select aria-label="Исполнитель задачи" value={taskForm.assigneeUserId} onChange={(event) => setTaskForm((prev) => ({ ...prev, assigneeUserId: event.target.value }))} className="rounded-lg border border-slate-300 px-2 py-1">
                <option value="">Исполнитель</option>
                {assignees.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
              <input aria-label="Текст задачи" placeholder="Поставить задачу" value={taskForm.title} onChange={(event) => setTaskForm((prev) => ({ ...prev, title: event.target.value }))} className="w-64 rounded-lg border border-slate-300 px-2 py-1" />
              <label className="flex flex-col gap-1 text-xs text-slate-600">
                Срок ({timeZoneId}), по умолчанию через сутки
                <input type="datetime-local" aria-label="Срок задачи" value={taskForm.dueAt}
                  onChange={(event) => setTaskForm({ ...taskForm, dueAt: event.target.value })}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-sm" />
              </label>
              <button
                type="button"
                disabled={busy || !taskForm.assigneeUserId || !taskForm.title.trim()}
                onClick={() => void createTask()}
                className="rounded-lg border border-slate-200 px-2 py-1 disabled:opacity-50"
              >
                Поставить задачу
              </button>
            </fieldset>
          ) : null}

          <h3 className="mt-3 text-sm font-semibold text-slate-700">История</h3>
          <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
            {detail.events.map((event) => (
              <li key={event.id}>
                {formatDateTimeInTimeZone(event.createdAt, timeZoneId)} · {EVENT_LABELS[event.kind] ?? event.kind}
                {event.toStatusId ? ` → ${statusById.get(event.toStatusId)?.title ?? ''}` : ''}
                {event.comment ? ` · ${event.comment}` : ''}
                {event.userId ? ` · ${userName(event.userId)}` : ''}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <SalesRequestList reload={reload} onDenied={onDenied} excluded={excluded} statusById={statusById} assignees={assignees} userName={userName}
        currentUserId={currentUserId} onOpen={openDetail} timeZoneId={timeZoneId} now={now} />
    </section>
  );
}
