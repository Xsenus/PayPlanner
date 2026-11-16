import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiHttpFailure, apiService, type TaskJournalListParams } from '../../services/api';
import type { Invoice, InvoiceLineItem, PaymentStatus } from '../../types';
import type { TaskBillingBulkReason, TaskJournalItem } from '../../utils/taskJournalStore';
import { extractDisplayErrorMessage } from '../../utils/errorUtils';
import { toRuDate } from '../../utils/dateUtils';
import { useDialog } from '../../hooks/useDialog';
import { useDocumentDeliveryOwner } from '../../hooks/useDocumentDeliveryOwner';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import { SystemSelect } from '../ui/SystemSelect';
import { LookupSelect, type LookupSelectOption } from '../ui/LookupSelect';
import { useTaskBulkBilling } from './useTaskBulkBilling';
import { BILLING_REASONS, TASK_BULK_BILLING_LIMIT } from './taskBulkBilling';

const taskPageSize = 100;
const invoicePageSize = 25;
const invoiceLinkTaskLimit = 100;
const taskRefreshBatchSize = 75;
const workMatchPageSize = 200;
const workMatchMaxPages = 3;
const dateFormatter = new Intl.DateTimeFormat('ru-RU');
const amountFormatter = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
const quantityFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const changedBillingLabels = {
  internal: 'Внутренняя задача',
  fixed: 'Учтена в фиксированной стоимости договора',
  legacy: 'Тип оплаты не определён',
  cancelled: 'Задача отменена',
} as const;
type ChangedBillingStatus = keyof typeof changedBillingLabels;

function getChangedBillingStatus(task: TaskJournalItem): ChangedBillingStatus | null {
  if (task.status === 'cancelled') return 'cancelled';
  if (task.billingStatus === 'internal' || task.clientBillingClassification === 'internal') return 'internal';
  if (task.billingStatus === 'legacy' || task.clientBillingClassification === 'legacy') return 'legacy';
  if (task.billingStatus === 'fixed' || task.billingMode === 'Fixed') return 'fixed';
  return null;
}

type InvoiceLinkAttempt = { invoiceId: number; invoiceNumber: string; taskIds: number[] };

type LinkCheckResult = {
  attempt?: InvoiceLinkAttempt;
  invoiceId: number;
  invoiceNumber: string;
  linkedIds: number[];
  confirmedAtSave?: boolean;
  remainingIds: number[];
  otherInvoiceTasks: Map<number, number[]>;
  outsideSelectionIds: number[];
  changedBilling: { id: number; status: ChangedBillingStatus }[];
  unavailableIds: number[];
  unconfirmedIds: number[];
};

type SelectionReviewRow = {
  id: number;
  title?: string;
  removed: boolean;
  reason: string;
  invoiceId?: number;
};

function RemovedWorkDetails({ rows, clientId, legalEntityId, title = 'Какие задачи изменились' }: {
  rows: SelectionReviewRow[]; clientId?: number | null; legalEntityId?: number | null; title?: string;
}) {
  return (
    <details className="mt-1 rounded border px-2 py-1">
      <summary className="cursor-pointer font-medium">{title} ({rows.length})</summary>
      <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
        {rows.map(task => <li key={task.id} className="break-words">
          {task.title !== undefined ? <><CheckedTaskLinks ids={[task.id]} /> {task.title}</> : `№${task.id}`}
          {'. '}{task.reason}{task.removed && ' Отметка снята.'}
          {task.invoiceId !== undefined && <> <OtherInvoiceLink key={task.invoiceId} invoiceId={task.invoiceId}
            clientId={clientId} legalEntityId={legalEntityId} /></>}
        </li>)}
      </ul>
    </details>
  );
}

export type ReconciliationReceipt = {
  ownerName: string;
  result: Pick<LinkCheckResult, 'invoiceId' | 'invoiceNumber' | 'linkedIds'>;
};

function ReconciliationInvoiceLink({ invoiceId, children }: { invoiceId: number; children: string }) {
  return (
    <a href={`/invoices/${invoiceId}`} target="_blank" rel="noopener noreferrer"
      className="font-medium text-indigo-700 underline hover:text-indigo-900">
      {children}
    </a>
  );
}

function CheckedTaskLinks({ ids }: { ids: number[] }) {
  return ids.map((id, index) => (
    <span key={id}>
      {index > 0 && ', '}
      <a href={`/tasks/${id}`} target="_blank" rel="noopener noreferrer"
        aria-label={`Открыть задачу №${id} в новой вкладке`} className="font-medium text-blue-700 underline">№{id}</a>
    </span>
  ));
}

function OtherInvoiceLink({ invoiceId, clientId, legalEntityId }: {
  invoiceId: number; clientId?: number | null; legalEntityId?: number | null;
}) {
  const [invoiceNumber, setInvoiceNumber] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const checkInvoice = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const invoice = await apiService.getInvoice(invoiceId, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (invoice.id !== invoiceId || invoice.type !== 'Income' || (invoice.clientId ?? null) !== (clientId ?? null)
        || (invoice.legalEntityId ?? null) !== (legalEntityId ?? null)) {
        setFailed(true);
        return;
      }
      setInvoiceNumber(invoice.number?.trim() || String(invoice.id));
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };
  return invoiceNumber ? (
    <ReconciliationInvoiceLink invoiceId={invoiceId}>{`Открыть счёт №${invoiceNumber}`}</ReconciliationInvoiceLink>
  ) : (
    <>
      {failed && <span>Не удалось подтвердить доступ к счёту. </span>}
      <button type="button" className="font-medium text-indigo-700 underline disabled:opacity-50"
        disabled={loading} onClick={() => void checkInvoice()}>
        {loading ? 'Проверяем доступ к счёту…' : failed ? 'Повторить проверку счёта' : 'Проверить доступ к счёту'}
      </button>
    </>
  );
}

async function readBillingInvoiceReview(
  ids: number[],
  readVisibleTasks: (ids: number[], signal: AbortSignal) => Promise<TaskJournalItem[]>,
  signal: AbortSignal,
) {
  const byInvoice = new Map<number, number[]>();
  const withoutConfirmedLink = new Set(ids);
  for (let offset = 0; offset < ids.length; offset += taskRefreshBatchSize) {
    signal.throwIfAborted();
    const batch = await readVisibleTasks(ids.slice(offset, offset + taskRefreshBatchSize), signal);
    for (const task of batch) {
      if (task.billingInvoiceId == null) continue;
      const linked = byInvoice.get(task.billingInvoiceId) ?? [];
      linked.push(task.id);
      byInvoice.set(task.billingInvoiceId, linked);
      withoutConfirmedLink.delete(task.id);
    }
  }
  return { byInvoice, withoutConfirmedLink: [...withoutConfirmedLink] };
}

function BillingInvoiceReview({ ids, readVisibleTasks, clientId, legalEntityId }: {
  ids: number[];
  readVisibleTasks: (ids: number[], signal: AbortSignal) => Promise<TaskJournalItem[]>;
  clientId?: number | null;
  legalEntityId?: number | null;
}) {
  const request = useRef<AbortController | null>(null);
  const [review, setReview] = useState<Awaited<ReturnType<typeof readBillingInvoiceReview>> | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  useEffect(() => () => request.current?.abort(), []);

  const check = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReview(null);
    setStatus('loading');
    try {
      const current = await readBillingInvoiceReview(ids, readVisibleTasks, controller.signal);
      controller.signal.throwIfAborted();
      setReview(current);
      setStatus('idle');
    } catch {
      if (!controller.signal.aborted) setStatus('failed');
    } finally {
      request.current = null;
    }
  };
  return (
    <div className="mt-2 space-y-1">
      <button type="button" className="font-medium text-indigo-700 underline disabled:opacity-50"
        disabled={status === 'loading'} onClick={() => void check()}>
        {review ? 'Проверить связанные счета ещё раз' : 'Проверить связанные счета'}
      </button>
      {status === 'loading' && <p role="status">Проверяем связи задач со счетами…</p>}
      {status === 'failed' && <p role="alert">Не удалось проверить связи задач со счетами. Повторите проверку.</p>}
      {review && (
        <div role="status" className="space-y-1">
          {[...review.byInvoice].map(([invoiceId, taskIds]) => (
            <p key={invoiceId}>
              Задачи <CheckedTaskLinks ids={taskIds} /> связаны с одним счётом.{' '}
              <OtherInvoiceLink invoiceId={invoiceId} clientId={clientId} legalEntityId={legalEntityId} />
            </p>
          ))}
          {review.withoutConfirmedLink.length > 0 && (
            <p>Не удалось подтвердить связь со счётом для задач {review.withoutConfirmedLink.map(id => `№${id}`).join(', ')}.</p>
          )}
        </div>
      )}
    </div>
  );
}

const paymentStatusLabels: Record<PaymentStatus, string> = {
  Pending: 'Ожидает оплаты',
  Processing: 'Частично оплачен',
  Completed: 'Оплачен',
  Overdue: 'Просрочен',
  Cancelled: 'Аннулирован',
};

function getInvoiceCaseNames(invoice: Invoice) {
  return [...new Set([
    ...(invoice.clientCases ?? []).map(item => item.title || `Дело №${item.id}`),
    ...(invoice.clientCaseTitle ? [invoice.clientCaseTitle] : []),
  ])];
}

function formatReconciliationInvoiceOption(invoice: Invoice, showRecordId: boolean) {
  const parts = [
    `№${invoice.number} от ${toRuDate(invoice.date)}`,
    amountFormatter.format(invoice.amount),
    paymentStatusLabels[invoice.status],
  ];
  if (typeof invoice.outstandingAmount === 'number' && invoice.outstandingAmount > 0) {
    parts.push(`Остаток ${amountFormatter.format(invoice.outstandingAmount)}`);
  }
  const [firstCase, ...otherCases] = getInvoiceCaseNames(invoice);
  if (firstCase) parts.push(otherCases.length ? `${firstCase} +${otherCases.length}` : firstCase);
  if (showRecordId) parts.push(`ID ${invoice.id}`);
  return parts.join(' · ');
}

function getInvoiceWorkPreview(invoice: Invoice) {
  const firstLine = invoice.lineItems?.find(item => item.name.trim());
  const text = (firstLine?.name || invoice.description || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const limit = 90;
  const preview = text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
  const otherLines = (invoice.lineItems?.length ?? 0) - 1;
  return firstLine && otherLines > 0 ? `${preview} (+${otherLines})` : preview;
}

const normalizeWorkName = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru-RU');

function quickMatchPosition(invoiceId: number, positions?: { item: InvoiceLineItem; position: number }[]) {
  if (positions?.length !== 1) return undefined;
  const [{ item, position }] = positions;
  return JSON.stringify([invoiceId, position, item.id ?? null, normalizeWorkName(item.name), item.quantity,
    item.unit, item.price, item.vatRate ?? null]);
}

function invoiceQuickMatchIssue(
  invoiceId: number,
  positions: { item: InvoiceLineItem; position: number }[] | undefined,
  expectedPosition: string | undefined,
) {
  if (!positions?.length) return 'В счёте больше нет позиции с таким названием.';
  if (positions.length > 1) return 'В счёте несколько позиций с таким названием.';
  if (quickMatchPosition(invoiceId, positions) !== expectedPosition) return 'Изменился счёт или его позиция.';
  return null;
}

function indexInvoiceWork(invoice: Invoice | null) {
  const index = new Map<string, { item: InvoiceLineItem; position: number }[]>();
  invoice?.lineItems?.forEach((item, offset) => {
    const name = normalizeWorkName(item.name);
    if (!name) return;
    const entry = { item, position: offset + 1 };
    const positions = index.get(name);
    if (positions) positions.push(entry);
    else index.set(name, [entry]);
  });
  return index;
}

function isCompleteRequestedTaskPage(
  response: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>,
  taskIds: number[],
  matchesScope: (task: TaskJournalItem) => boolean,
) {
  const requested = new Set(taskIds);
  return response.page === 1 && response.pageSize === taskIds.length
    && response.total === response.items.length
    && response.items.every(task => requested.delete(task.id) && matchesScope(task));
}

function isUnbilledWork(task: TaskJournalItem) {
  return task.billingStatus === 'unbilled' && task.status !== 'cancelled'
    && task.billingInvoiceId == null && task.billingMode?.toLowerCase() !== 'fixed'
    && (task.clientBillingClassification ?? 'billable') === 'billable';
}

export async function readSelectedUnbilledTasks(
  selected: TaskJournalItem[],
  filters: TaskJournalListParams,
  signal: AbortSignal,
) {
  const refreshed = new Map<number, TaskJournalItem>();
  for (let index = 0; index < selected.length; index += taskRefreshBatchSize) {
    signal.throwIfAborted();
    const batch = selected.slice(index, index + taskRefreshBatchSize);
    const taskIds = batch.map(task => task.id);
    const original = new Map(batch.map(task => [task.id, task]));
    const page = await apiService.getTaskJournalItems({
      ...filters, billingStatus: 'unbilled', status: 'all', taskIds, page: 1, pageSize: taskIds.length,
    }, { signal });
    signal.throwIfAborted();
    if (!isCompleteRequestedTaskPage(page, taskIds, task =>
      isUnbilledWork(task)
      && (task.clientId ?? null) === (original.get(task.id)?.clientId ?? null)
      && (task.legalEntityId ?? null) === (original.get(task.id)?.legalEntityId ?? null)
      && (filters.billingContractId === undefined || task.billingContractId === filters.billingContractId)
      && (filters.clientCaseId === undefined || task.clientCaseId === filters.clientCaseId))) {
      throw new Error('Получен неполный или неожиданный список выбранных задач.');
    }
    for (const task of page.items) {
      if (task.clientCaseId) refreshed.set(task.id, task);
    }
  }
  return selected.flatMap(task => {
    const fresh = refreshed.get(task.id);
    return fresh ? [fresh] : [];
  });
}

function confirmTaskJournalPage(
  response: Awaited<ReturnType<typeof apiService.getTaskJournalItems>>,
  page: number,
  pageSize: number,
  matchesScope: (task: TaskJournalItem) => boolean,
) {
  if (!Number.isSafeInteger(response.total) || response.total < 0 || response.page !== page || response.pageSize !== pageSize) {
    throw new Error('Не удалось подтвердить количество и страницу задач.');
  }
  const expectedCount = Math.min(pageSize, Math.max(0, response.total - (page - 1) * pageSize));
  if (response.items.length !== expectedCount || new Set(response.items.map(task => task.id)).size !== response.items.length) {
    throw new Error('Список задач изменился при загрузке. Повторите запрос.');
  }
  if (!response.items.every(task => Number.isSafeInteger(task.id) && task.id > 0 && matchesScope(task))) {
    throw new Error('Полученный список задач не соответствует выбранному отбору. Обновите задачи и повторите запрос.');
  }
}

async function readWorkMatchPages(
  filters: TaskJournalListParams,
  matchesScope: (task: TaskJournalItem) => boolean,
  signal: AbortSignal,
  maxRows = workMatchMaxPages * workMatchPageSize,
) {
  const items = new Map<number, TaskJournalItem>();
  let total: number | undefined;
  for (let page = 1; page <= workMatchMaxPages; page++) {
    signal.throwIfAborted();
    const response = await apiService.getTaskJournalItems({
      ...filters, status: 'all', page, pageSize: workMatchPageSize,
    }, { signal, cache: 'no-store' });
    signal.throwIfAborted();
    confirmTaskJournalPage(response, page, workMatchPageSize, matchesScope);
    total ??= response.total;
    if (response.total !== total) throw new Error('Список задач изменился при загрузке.');
    if (total > maxRows) return null;
    for (const task of response.items) {
      if (items.has(task.id)) throw new Error('Задача повторилась на нескольких страницах.');
      items.set(task.id, task);
    }
    if (items.size === total) break;
  }
  return [...items.values()];
}

async function readLinkedWorkNames(invoiceId: number, positionNames: ReadonlySet<string>, signal: AbortSignal) {
  const tasks = await readWorkMatchPages({ billingInvoiceId: invoiceId }, task => task.billingInvoiceId === invoiceId, signal);
  return tasks && new Set(tasks.map(task => normalizeWorkName(task.title)).filter(name => positionNames.has(name)));
}

function findCandidateWorkIssue(task: TaskJournalItem, candidates: ReadonlyMap<string, TaskJournalItem | null>) {
  const candidate = candidates.get(normalizeWorkName(task.title));
  if (candidate === null) return 'У клиента есть несколько задач с таким названием.';
  if (!candidate || candidate.id !== task.id || taskChangedSinceSelection(task, candidate)) {
    return 'Задача изменилась или больше не подходит для сверки.';
  }
  return null;
}

function InvoiceLineQuantity({ item }: { item: InvoiceLineItem }) {
  return <span className="text-xs text-slate-600">
    {quantityFormatter.format(item.quantity)} {item.unit}
    {Number.isFinite(item.price) ? ` · Цена за единицу ${amountFormatter.format(item.price)}` : ''}
  </span>;
}

export function taskChangedSinceSelection(previous: TaskJournalItem, current: TaskJournalItem) {
  return previous.updatedAt !== current.updatedAt || previous.clientCaseId !== current.clientCaseId
    || previous.billingContractId !== current.billingContractId || previous.billingContractNumber !== current.billingContractNumber
    || previous.title !== current.title || previous.description !== current.description
    || previous.result !== current.result || previous.status !== current.status
    || previous.createdAt !== current.createdAt || previous.clientCaseTitle !== current.clientCaseTitle
    || previous.objectName !== current.objectName || previous.billingMode !== current.billingMode
    || previous.clientBillingClassification !== current.clientBillingClassification;
}

type QuickWorkSelection = { position: string; task: TaskJournalItem };

function removeChangedQuickSelections(refreshed: Map<number, TaskJournalItem>, quickSelections: Map<number, QuickWorkSelection>) {
  const rows: SelectionReviewRow[] = [];
  for (const [id, task] of refreshed) {
    const quick = quickSelections.get(id);
    if (!quick || !taskChangedSinceSelection(quick.task, task)) continue;
    quickSelections.delete(id);
    refreshed.delete(id);
    rows.push({
      id, title: task.title, removed: true,
      reason: 'Данные изменились. Проверьте совпадение с позицией счёта вручную.',
    });
  }
  return rows;
}

export type BillingReconciliationOwner = {
  clientId?: number | null;
  legalEntityId?: number | null;
  name: string;
};

export type ReconciliationQueueFilters = Pick<TaskJournalListParams, 'search' | 'type' | 'priority' | 'underControl'
  | 'assigneeUserId' | 'authorUserId' | 'participantRole' | 'approvalScope' | 'from' | 'to' | 'clientCaseId'>;

type Props = {
  owner: BillingReconciliationOwner;
  initialCase?: ReconciliationCase;
  initialContract?: ReconciliationContract;
  initialQueueFilters?: ReconciliationQueueFilters;
  ownerOptions: LookupSelectOption[];
  nextUnbilledOwner?: LookupSelectOption;
  queueOwnerCompleted: boolean;
  previousReceipt?: ReconciliationReceipt;
  onOwnerChange: (value: string, receipt?: ReconciliationReceipt) => void;
  initialIds: number[];
  identityKey: string;
  canLink: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canEditTask: (task: TaskJournalItem) => boolean;
  onChanged: (ids: number[]) => void;
  onCreate: (tasks: TaskJournalItem[]) => void;
  onClose: () => void;
};

const isActiveIncomeInvoice = (invoice: Invoice) =>
  invoice.type === 'Income' && invoice.status !== 'Cancelled'
  && invoice.workflowStatus !== 'Cancelled' && !invoice.auditIsDeleted;

function confirmReconciliationInvoicePage(
  response: Awaited<ReturnType<typeof apiService.getInvoices>>,
  requestedPage: number,
  matchesScope: (invoice: Invoice) => boolean,
) {
  if (!Number.isSafeInteger(response.total) || response.total < 0 || response.pageSize !== invoicePageSize) {
    throw new Error('Не удалось подтвердить количество и страницу счетов.');
  }
  // The active invoice endpoint returns the last page when the list has shrunk.
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(response.total / invoicePageSize)));
  if (response.page !== page) {
    throw new Error('Не удалось подтвердить количество и страницу счетов.');
  }
  const count = Math.min(invoicePageSize, response.total - (page - 1) * invoicePageSize);
  const ids = new Set<number>();
  if (response.items.length !== count || !response.items.every(item => {
    if (!Number.isSafeInteger(item.id) || item.id <= 0 || ids.has(item.id) || !matchesScope(item)) return false;
    ids.add(item.id);
    return true;
  })) {
    throw new Error('Получен неполный или неожиданный список счетов. Повторите загрузку.');
  }
  return page;
}

function getInvoiceCaseIds(invoice: Invoice | null) {
  const ids = [invoice?.clientCaseId, ...(invoice?.clientCaseIds ?? []), ...(invoice?.clientCases ?? []).map(item => item.id)];
  return new Set(ids.filter((id): id is number => typeof id === 'number' && id > 0));
}

const differentInvoiceContract = 'В счёте указан другой договор. Сверьте работу вручную.';

function hasDifferentInvoiceContract(task: TaskJournalItem, invoice: Invoice | null) {
  return invoice?.contractId != null && task.billingContractId != null && invoice.contractId !== task.billingContractId;
}

function hasSameInvoiceLinkDetails(previous: Invoice, current: Invoice) {
  const previousLines = previous.lineItems ?? [];
  const currentLines = current.lineItems ?? [];
  return (previous.billingReconciliationUpdatedAt ?? null) === (current.billingReconciliationUpdatedAt ?? null)
    && previous.number === current.number && previous.date === current.date
    && previous.status === current.status && previous.amount === current.amount
    && (previous.contractId ?? null) === (current.contractId ?? null)
    && (previous.paidAmount ?? null) === (current.paidAmount ?? null)
    && (previous.outstandingAmount ?? 0) === (current.outstandingAmount ?? 0)
    && (previous.description ?? '') === (current.description ?? '')
    && previousLines.length === currentLines.length
    && previousLines.every((line, index) => {
      const fresh = currentLines[index];
      return (line.id ?? null) === (fresh.id ?? null) && line.name.trim() === fresh.name.trim()
        && line.quantity === fresh.quantity && line.unit === fresh.unit
        && line.price === fresh.price && (line.vatRate ?? null) === (fresh.vatRate ?? null);
    });
}

const initialLinkedTaskPosition = { page: 1, searchInput: '', search: '' };
type LinkedTaskPosition = typeof initialLinkedTaskPosition;
const invoicePaymentStatuses = ['Pending', 'Processing', 'Completed', 'Overdue'] as const;
type InvoicePaymentFilter = typeof invoicePaymentStatuses[number];
const initialInvoiceFilters: { search: string; from: string; to: string; status: InvoicePaymentFilter | '' } =
  { search: '', from: '', to: '', status: '' };
export type ReconciliationCase = { id: number; name: string };
export type ReconciliationContract = { id: number; number: string };

function LinkedInvoiceTasks({ invoiceId, expanded, onExpandedChange, position, onPositionChange, onRefresh }: {
  invoiceId: number; expanded: boolean; onExpandedChange: (expanded: boolean) => void;
  position: LinkedTaskPosition; onPositionChange: React.Dispatch<React.SetStateAction<LinkedTaskPosition>>;
  onRefresh: () => void;
}) {
  const { page, searchInput, search } = position;
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ page: number; items: TaskJournalItem[]; total: number } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void apiService.getTaskJournalItems({
      billingInvoiceId: invoiceId, status: 'all', search: search || undefined, page, pageSize: invoicePageSize,
    }, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        confirmTaskJournalPage(data, page, invoicePageSize, task => task.billingInvoiceId === invoiceId);
        const lastPage = Math.max(1, Math.ceil(data.total / invoicePageSize));
        if (page > lastPage) {
          onPositionChange(previous => ({ ...previous, page: lastPage }));
          return;
        }
        setResult({ page, items: data.items, total: data.total });
      })
      .catch(reason => { if (!controller.signal.aborted) setError(extractDisplayErrorMessage(reason, 'Не удалось загрузить связанные задачи.')); });
    return () => controller.abort();
  }, [expanded, invoiceId, onPositionChange, page, retry, search]);

  const current = result?.page === page ? result : null;
  const refresh = () => {
    setError('');
    setResult(null);
    onRefresh();
    setRetry(value => value + 1);
  };
  const changePage = (nextPage: number) => {
    setResult(null);
    onPositionChange(previous => ({ ...previous, page: nextPage }));
  };
  const changeSearch = (value: string) => {
    if (value === search) return;
    setError('');
    setResult(null);
    onPositionChange(previous => ({ ...previous, search: value, page: 1 }));
  };
  return <details open={expanded} onToggle={event => {
    const open = event.currentTarget.open;
    if (open === expanded) return;
    setError('');
    setResult(null);
    onExpandedChange(open);
  }}>
    <summary className="cursor-pointer font-medium">Задачи, уже привязанные к счёту</summary>
    {expanded && <div className="mt-1 space-y-1">
      <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        changeSearch(searchInput.trim());
      }}>
        <input type="search" aria-label="Поиск задач в счёте" placeholder="Название задачи или дела"
          className="form-input min-w-0 flex-1" value={searchInput} onChange={event => {
            const value = event.target.value;
            onPositionChange(previous => ({ ...previous, searchInput: value }));
          }} />
        <button type="submit" className="rounded border px-2">Найти в счёте</button>
        {!error && <button type="button" disabled={!current} className="rounded border px-2 disabled:opacity-50"
          onClick={refresh}>Обновить связанные задачи</button>}
        {search && <button type="button" className="underline" onClick={() => {
          setError('');
          setResult(null);
          onPositionChange(() => initialLinkedTaskPosition);
        }}>Сбросить поиск задач в счёте</button>}
      </form>
      {error ? <div role="alert" className="space-y-1 text-rose-700">
        <p>{error}</p>
        <button type="button" className="font-medium underline" onClick={refresh}>Повторить загрузку связанных задач</button>
      </div> : !current ? <p role="status">Загружаем связанные задачи…</p>
        : current.total === 0 ? <p>{search ? 'По этому запросу в счёте ничего не найдено.' : 'Нет доступных задач, привязанных к счёту.'}</p> : <>
          <p>{search ? 'Найдено связанных задач' : 'Доступно связанных задач'}: {current.total}</p>
          <ul className="list-disc pl-5">
            {current.items.map(task => <li key={task.id}>
              <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">
                №{task.id} {task.title}
              </a>
            </li>)}
          </ul>
        </>}
      {!error && current && (page > 1 || current.total > invoicePageSize) && <div className="flex gap-2">
        <button type="button" className="underline disabled:opacity-50" disabled={page === 1} onClick={() => changePage(page - 1)}>Предыдущие связанные задачи</button>
        <button type="button" className="underline disabled:opacity-50" disabled={page * invoicePageSize >= current.total} onClick={() => changePage(page + 1)}>Следующие связанные задачи</button>
      </div>}
    </div>}
  </details>;
}

function ReconciliationInvoiceDetails({ invoice, linkedTasks, onSearchTasks, taskSearchDisabled }: {
  invoice: Invoice;
  linkedTasks: React.ReactNode;
  onSearchTasks: (query: string) => void;
  taskSearchDisabled: boolean;
}) {
  const cases = getInvoiceCaseNames(invoice);
  return (
    <div className="max-h-72 space-y-2 overflow-y-auto rounded bg-slate-50 p-2 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">Состав счёта №{invoice.number} от {toRuDate(invoice.date)}</p>
        <ReconciliationInvoiceLink invoiceId={invoice.id}>Открыть счёт в новой вкладке</ReconciliationInvoiceLink>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        <div><dt>Сумма счёта</dt><dd className="font-medium">{amountFormatter.format(invoice.amount)}</dd></div>
        <div><dt>Статус оплаты</dt><dd className="font-medium">{paymentStatusLabels[invoice.status]}</dd></div>
        {invoice.paidAmount != null && <div><dt>Оплачено</dt><dd className="font-medium">{amountFormatter.format(invoice.paidAmount)}</dd></div>}
        {invoice.outstandingAmount != null && <div><dt>Остаток к оплате</dt><dd className="font-medium">{amountFormatter.format(invoice.outstandingAmount)}</dd></div>}
      </dl>
      {cases.length > 0 && <p className="text-xs text-slate-600">{cases.join(', ')}</p>}
      {invoice.description?.trim() && <p className="whitespace-pre-wrap break-words">{invoice.description}</p>}
      {invoice.lineItems?.length ? (
        <ol className="list-decimal divide-y pl-5">
          {invoice.lineItems.map((item, index) => (
            <li key={item.id ?? index} className="py-1">
              <span className="block whitespace-pre-wrap break-words">{item.name}</span>
              <InvoiceLineQuantity item={item} />
              {item.name.trim() && <button type="button"
                className="ml-2 text-xs text-indigo-700 underline disabled:opacity-50"
                aria-label={`Найти задачи по позиции ${index + 1} «${item.name}»`}
                disabled={taskSearchDisabled} onClick={() => onSearchTasks(item.name)}>
                Найти задачи
              </button>}
            </li>
          ))}
        </ol>
      ) : !invoice.description?.trim() && <p>У счёта нет описания или позиций.</p>}
      {linkedTasks}
    </div>
  );
}

export function TaskBillingReconciliation({ owner, initialCase, initialContract, initialQueueFilters, ownerOptions, nextUnbilledOwner, queueOwnerCompleted, previousReceipt, onOwnerChange, initialIds, identityKey, canLink, canCreate, canEdit, canEditTask, onChanged, onCreate, onClose }: Props) {
  const { confirm } = useDialog();
  const root = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const saving = useRef(false);
  const pendingLinkConfirmation = useRef<AbortController | null>(null);
  const pendingNavigationConfirmation = useRef<AbortController | null>(null);
  const pendingLinkCheck = useRef<InvoiceLinkAttempt | null>(null);
  const previouslyConfirmedLinkIds = useRef<ReadonlySet<number>>(new Set());
  const [linkCheckRequested, setLinkCheckRequested] = useState(false);
  const notifyChanged = useRef(onChanged);
  const [selection, setSelection] = useState(() => new Map<number, TaskJournalItem>());
  const quickSelections = useRef(new Map<number, QuickWorkSelection>());
  const initialSelection = useRef([...new Set(initialIds)]);
  const [taskPage, setTaskPage] = useState(1);
  const [invoicePage, setInvoicePage] = useState(1);
  const [invoiceId, setInvoiceId] = useState<number | null>(null);
  const [matchFilterInvoiceId, setMatchFilterInvoiceId] = useState<number | null>(null);
  const [linkedTasksExpanded, setLinkedTasksExpanded] = useState(false);
  const [linkedTaskPosition, setLinkedTaskPosition] = useState(initialLinkedTaskPosition);
  const [reload, setReload] = useState(0);
  const [taskListRetry, setTaskListRetry] = useState(0);
  const [invoiceListRetry, setInvoiceListRetry] = useState(0);
  const [invoiceDetailRetry, setInvoiceDetailRetry] = useState(0);
  const invoiceSearchField = useRef<HTMLInputElement>(null);
  const [invoiceFilterInput, setInvoiceFilterInput] = useState(initialInvoiceFilters);
  const [invoiceFilters, setInvoiceFilters] = useState(initialInvoiceFilters);
  const invalidInvoicePeriod = Boolean(invoiceFilterInput.from && invoiceFilterInput.to
    && invoiceFilterInput.from > invoiceFilterInput.to);
  const taskSearchField = useRef<HTMLInputElement>(null);
  const [taskSearchInput, setTaskSearchInput] = useState(initialQueueFilters?.search ?? '');
  const [taskSearch, setTaskSearch] = useState(initialQueueFilters?.search ?? '');
  const [queueFilters, setQueueFilters] = useState(() => {
    const filters = { ...initialQueueFilters };
    delete filters.search;
    return Object.values(filters).some(value => value !== undefined) ? filters : null;
  });
  const [contractFilter, setContractFilter] = useState<ReconciliationContract | null>(initialContract ?? null);
  const [taskCaseFilter, setTaskCaseFilter] = useState<ReconciliationCase | null>(initialCase ?? null);
  const [invoiceCaseFilter, setInvoiceCaseFilter] = useState<ReconciliationCase | null>(initialCase ?? null);
  const taskCaseId = taskCaseFilter?.id ?? queueFilters?.clientCaseId;
  const hasTaskFilters = Boolean(taskSearch || contractFilter || taskCaseFilter || queueFilters);
  const [showAllOwnerInvoices, setShowAllOwnerInvoices] = useState(false);
  const [tasks, setTasks] = useState<{ items: TaskJournalItem[]; total: number } | null>(null);
  const [invoices, setInvoices] = useState<{ items: Invoice[]; total: number } | null>(null);
  const invoiceNumberCounts = new Map<string, number>();
  for (const item of invoices?.items ?? []) {
    const number = item.number.trim().toLowerCase();
    invoiceNumberCounts.set(number, (invoiceNumberCounts.get(number) ?? 0) + 1);
  }
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [taskError, setTaskError] = useState('');
  const [invoiceError, setInvoiceError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [result, setResult] = useState<{
    sequence: number;
    summary: string;
    unresolved: { id: number; reason: TaskBillingBulkReason | null }[];
  } | null>(null);
  const invoicedResultIds = result?.unresolved.filter(item => item.reason === 'invoiced').map(item => item.id) ?? [];
  const [resultReason, setResultReason] = useState('');
  const resultReasonCounts = new Map<TaskBillingBulkReason | null, number>();
  for (const { reason } of result?.unresolved ?? []) {
    resultReasonCounts.set(reason, (resultReasonCounts.get(reason) ?? 0) + 1);
  }
  const [writeError, setWriteError] = useState('');
  const [selectionRefreshError, setSelectionRefreshError] = useState('');
  const [draftError, setDraftError] = useState('');
  const draftCheck = useRef<AbortController | null>(null);
  const namedMatchCheck = useRef<AbortController | null>(null);
  const taskGroupSelectionRequest = useRef<AbortController | null>(null);
  const [taskGroupSelectionError, setTaskGroupSelectionError] = useState('');
  const [linkedMatchNames, setLinkedMatchNames] = useState<{ invoice: Invoice; names: Set<string> } | null>(null);
  const [namedMatchError, setNamedMatchError] = useState<{ invoice: Invoice; message: string } | null>(null);
  const [namedMatchReview, setNamedMatchReview] = useState<{ invoice: Invoice; rows: SelectionReviewRow[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectionToRefresh, setSelectionToRefresh] = useState<number[] | null>(() =>
    initialSelection.current.length ? initialSelection.current : null);
  const [refreshNotice, setRefreshNotice] = useState<ReactNode>(null);
  const [removedQuickCount, setRemovedQuickCount] = useState(0);
  const [invoiceQuickReview, setInvoiceQuickReview] = useState<{ invoice: Invoice; rows: SelectionReviewRow[] } | null>(null);
  const [linkCheckResult, setLinkCheckResult] = useState<LinkCheckResult | null>(null);
  const [linkCheckDetailsCollapsed, setLinkCheckDetailsCollapsed] = useState(false);

  const { clientId, legalEntityId } = owner;
  const contractId = contractFilter?.id;
  const taskQueueParams = useMemo<TaskJournalListParams>(() => ({
    ...queueFilters, clientId: clientId ?? undefined, legalEntityId: legalEntityId ?? undefined,
    billingStatus: 'unbilled', billingContractId: contractId, clientCaseId: taskCaseId, search: taskSearch || undefined,
  }), [clientId, legalEntityId, queueFilters, contractId, taskCaseId, taskSearch]);
  const taskGroupSelectionOwner = useDocumentDeliveryOwner(JSON.stringify([identityKey, taskQueueParams, canEdit]));
  const readVisibleTaskBatch = useCallback(async (taskIds: number[], signal: AbortSignal) => {
    const page = await apiService.getTaskJournalItems({
      clientId: clientId ?? undefined, legalEntityId: legalEntityId ?? undefined,
      status: 'all', taskIds, page: 1, pageSize: taskIds.length,
    }, { signal });
    signal.throwIfAborted();
    if (!isCompleteRequestedTaskPage(page, taskIds, task =>
      (task.clientId ?? null) === (clientId ?? null) && (task.legalEntityId ?? null) === (legalEntityId ?? null))) {
      throw new Error('Получен неожиданный список задач контрагента.');
    }
    return page.items;
  }, [clientId, legalEntityId]);
  const explainRemovedWork = useCallback(async (ids: number[], signal: AbortSignal, targetInvoiceId?: number | null): Promise<SelectionReviewRow[]> => {
    const visibleTasks = new Map<number, TaskJournalItem>();
    const uncheckedIds = new Set<number>();
    for (let index = 0; index < ids.length; index += taskRefreshBatchSize) {
      const taskIds = ids.slice(index, index + taskRefreshBatchSize);
      try {
        const batch = await readVisibleTaskBatch(taskIds, signal);
        for (const task of batch) visibleTasks.set(task.id, task);
      } catch {
        signal.throwIfAborted();
        for (const id of taskIds) uncheckedIds.add(id);
      }
    }
    return ids.map(id => {
      const task = visibleTasks.get(id);
      if (!task) return {
        id, removed: true, reason: uncheckedIds.has(id)
          ? 'Задача выбыла из сверки. Причину уточнить не удалось.'
          : 'Задача больше недоступна для сверки.',
      };
      const row = { id, title: task.title, removed: true };
      if (task.billingInvoiceId != null) return {
        ...row, invoiceId: task.billingInvoiceId,
        reason: targetInvoiceId == null ? 'Работа уже привязана к счёту.'
          : task.billingInvoiceId === targetInvoiceId
            ? 'Работа уже привязана к этому счёту.' : 'Работа уже привязана к другому счёту.',
      };
      const status = getChangedBillingStatus(task);
      if (status) return { ...row, reason: `${changedBillingLabels[status]}.` };
      if (!task.clientCaseId) return { ...row, reason: 'У задачи не указано дело.' };
      if (contractFilter && task.billingContractId !== contractFilter.id) {
        return { ...row, reason: 'Задача больше не относится к выбранному договору.' };
      }
      if (taskCaseId !== undefined && task.clientCaseId !== taskCaseId) {
        return { ...row, reason: 'Задача больше не относится к выбранному делу.' };
      }
      return { ...row, reason: 'Задача больше не входит в текущий отбор для сверки.' };
    });
  }, [readVisibleTaskBatch, contractFilter, taskCaseId]);

  const hasOwner = (item: { clientId?: number | null; legalEntityId?: number | null }) =>
    (item.clientId ?? null) === (clientId ?? null) && (item.legalEntityId ?? null) === (legalEntityId ?? null);
  const selected = [...selection.values()];
  const exceedsInvoiceLinkLimit = selected.length > invoiceLinkTaskLimit;
  const allEditable = selected.length > 0 && selected.every(canEditTask);
  const hasCases = selected.length > 0 && selected.every(task => Boolean(task.clientCaseId));
  const invoiceCases = getInvoiceCaseIds(invoice);
  const readCandidateWork = async (names: ReadonlySet<string>, signal: AbortSignal) => {
    // Search, contract and page filters in the dialog can hide another work with the same name.
    const items = await readWorkMatchPages({
      clientId: clientId ?? undefined, legalEntityId: legalEntityId ?? undefined, billingStatus: 'unbilled',
    }, task => hasOwner(task) && isUnbilledWork(task), signal);
    if (!items) return null;

    const candidates = new Map<string, TaskJournalItem | null>();
    for (const task of items) {
      const name = normalizeWorkName(task.title);
      if (!names.has(name) || task.billingInvoiceId != null || getChangedBillingStatus(task) || !task.clientCaseId
        || (invoiceCases.size > 0 && !invoiceCases.has(task.clientCaseId)) || hasDifferentInvoiceContract(task, invoice)) continue;
      candidates.set(name, candidates.has(name) ? null : task);
    }
    return candidates;
  };
  const linkBlockReason = (task: TaskJournalItem) => {
    if (!canEditTask(task)) return 'Нет права менять учёт этой задачи.';
    if (task.billingInvoiceId != null) return 'Задача уже привязана к счёту.';
    if (task.status === 'cancelled' || task.billingMode === 'Fixed'
      || (task.clientBillingClassification != null && task.clientBillingClassification !== 'billable')) {
      return 'К счёту можно привязать действующую или завершённую платную задачу по факту.';
    }
    if (!task.clientCaseId) return 'У задачи не указано дело.';
    if (invoiceCases.size > 0 && !invoiceCases.has(task.clientCaseId)) return 'Дело задачи не входит в выбранный счёт.';
    return null;
  };
  const linkBlocks = new Map<number, string>();
  const linkBlockCounts = new Map<string, number>();
  for (const task of selected) {
    const reason = linkBlockReason(task);
    if (reason) {
      linkBlocks.set(task.id, reason);
      linkBlockCounts.set(reason, (linkBlockCounts.get(reason) ?? 0) + 1);
    }
  }
  const invoiceListed = invoices?.items.some(item => item.id === invoiceId);
  const invoiceMissing = invoiceId !== null && invoiceListed === false;
  const invoiceReady = invoice !== null && invoice.id === invoiceId && hasOwner(invoice) && invoiceListed === true;
  const unselectTasks = useCallback((ids: number[]) => {
    for (const id of ids) quickSelections.current.delete(id);
    setSelection(previous => {
      const next = new Map(previous);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);
  const removeQuickSelectionsForChangedInvoice = useCallback(() => {
    const ids = [...quickSelections.current.keys()];
    if (!ids.length) return;
    unselectTasks(ids);
    setRemovedQuickCount(ids.length);
  }, [unselectTasks]);
  const changeInvoicePage = useCallback((page: number) => {
    removeQuickSelectionsForChangedInvoice();
    setLinkedTasksExpanded(false);
    setLinkedTaskPosition(initialLinkedTaskPosition);
    setInvoices(null);
    setInvoice(null);
    setInvoiceId(null);
    setInvoicePage(page);
    setMatchFilterInvoiceId(null);
  }, [removeQuickSelectionsForChangedInvoice]);
  const markInvoiceUnavailable = useCallback(() => {
    removeQuickSelectionsForChangedInvoice();
    setInvoice(null);
    setDetailError('Счёт изменился или недоступен. Выберите счёт заново.');
  }, [removeQuickSelectionsForChangedInvoice]);
  const linkCheckIncomplete = pendingLinkCheck.current !== null || Boolean(linkCheckResult?.attempt);
  const canLinkSelection = invoiceReady && tasks !== null && !selectionToRefresh && selected.length > 0
    && linkBlocks.size === 0 && !linkCheckIncomplete;
  const pageTasks = tasks?.items ?? [];
  const invoiceWorkPositions = indexInvoiceWork(invoiceReady ? invoice : null);
  const positionsByTask = new Map<number, { item: InvoiceLineItem; position: number }[]>();
  const taskWorkIds = new Map<string, Set<number>>();
  if (invoiceWorkPositions.size) {
    const knownTasks = new Map(selected.map(task => [task.id, task]));
    for (const task of pageTasks) knownTasks.set(task.id, task);
    for (const task of knownTasks.values()) {
      const name = normalizeWorkName(task.title);
      if (!invoiceWorkPositions.has(name) || linkBlockReason(task) || hasDifferentInvoiceContract(task, invoice)) continue;
      const ids = taskWorkIds.get(name) ?? new Set<number>();
      ids.add(task.id);
      taskWorkIds.set(name, ids);
    }
    for (const task of pageTasks) {
      const name = normalizeWorkName(task.title);
      const positions = invoiceWorkPositions.get(name);
      if (!positions || linkBlockReason(task) || hasDifferentInvoiceContract(task, invoice)) continue;
      positionsByTask.set(task.id, positions);
    }
  }
  const namesAlreadyLinked = linkedMatchNames?.invoice === invoice ? linkedMatchNames.names : null;
  const repeatedNameTaskIds = new Set(pageTasks
    .filter(task => positionsByTask.has(task.id)
      && (positionsByTask.get(task.id)?.length !== 1 || taskWorkIds.get(normalizeWorkName(task.title))?.size !== 1
        || namesAlreadyLinked?.has(normalizeWorkName(task.title))))
    .map(task => task.id));
  const onlyNamedMatches = invoiceReady && matchFilterInvoiceId === invoice.id;
  const shownPageTasks = onlyNamedMatches ? pageTasks.filter(task => positionsByTask.has(task.id)) : pageTasks;
  const visibleTaskIds = new Set(shownPageTasks.map(task => task.id));
  const selectedOutsideList = selected.filter(task => !visibleTaskIds.has(task.id));
  const matchingPageTasks = canLink && invoiceReady
    ? shownPageTasks.filter(task => !selection.has(task.id) && !linkBlockReason(task)
      && !hasDifferentInvoiceContract(task, invoice)
      && (!onlyNamedMatches || !repeatedNameTaskIds.has(task.id))) : [];
  const blockedOutsideList = selectedOutsideList.filter(task => linkBlocks.has(task.id)).length;
  const canAddMatchingPageTasks = selected.length + matchingPageTasks.length <= invoiceLinkTaskLimit;
  const taskActionsDisabled = busy || Boolean(selectionToRefresh);
  const quickSelectionCount = quickSelections.current.size;
  const quickSelectionNeedsInvoice = quickSelectionCount > 0 && !invoiceReady;
  const billingActionsDisabled = taskActionsDisabled || linkCheckIncomplete || quickSelectionNeedsInvoice
    || Boolean(writeError || selectionRefreshError);
  const bulkBillingDisabled = billingActionsDisabled || quickSelectionCount > 0 || !tasks;
  const pageGroups = new Map<string, TaskJournalItem[]>();
  for (const task of shownPageTasks) {
    const key = JSON.stringify([task.clientCaseId ?? null, task.billingContractId ?? null]);
    const group = pageGroups.get(key);
    if (group) group.push(task); else pageGroups.set(key, [task]);
  }
  const reloadTasks = (ids: number[]) => {
    const changed = new Set(ids);
    for (const id of changed) quickSelections.current.delete(id);
    const remaining = [...selection].filter(([id]) => !changed.has(id));
    setSelection(new Map(remaining));
    setRefreshNotice('');
    setSelectionToRefresh(remaining.length ? remaining.map(([id]) => id) : null);
    setTasks(null);
    setTaskListRetry(value => value + 1);
    onChanged(ids);
  };
  const reloadRows = (ids: number[]) => {
    reloadTasks(ids);
    setInvoice(null);
    setInvoices(null);
    setReload(value => value + 1);
  };
  const bulk = useTaskBulkBilling({
    tasks: allEditable ? selected : [],
    scopeKey: identityKey,
    scopeLabel: `Сверка по клиенту, ${owner.name}`,
    identityKey,
    canEdit,
    loading: bulkBillingDisabled,
    keepUnresolvedOnClose: true,
    internalOnly: true,
    getRetryTaskIssue: (task, previous) => {
      if (!hasOwner(task) || !canEditTask(task)) {
        return 'Задача больше не относится к этому клиенту или недоступна для редактирования. В повтор не включена.';
      }
      const changedCase = (task.clientCaseId ?? null) !== (previous.clientCaseId ?? null);
      const changedContract = (task.billingContractId ?? null) !== (previous.billingContractId ?? null);
      if (changedCase && changedContract) return 'У задачи изменились дело и договор. В повтор не включена.';
      if (changedCase) return 'У задачи изменилось дело. В повтор не включена.';
      if (changedContract) return 'У задачи изменился договор. В повтор не включена.';
      return null;
    },
    onApplied: (response) => {
      const ids = response.items.filter(item => item.outcome === 'updated' || item.outcome === 'unchanged').map(item => item.id);
      reloadTasks(ids);
    },
    onResult: (items, latestItems, taskIds) => {
      // onApplied already reloads the queue when any row was changed or confirmed.
      const applied = latestItems.some(item => item.outcome === 'updated' || item.outcome === 'unchanged');
      const queueMayHaveChanged = latestItems.some(item => item.reason === 'versionConflict' || item.reason === 'invoiced'
        || item.reason === 'notAvailable' || item.reason === 'forbidden' || item.reason === 'cancelled');
      if (!applied && queueMayHaveChanged) reloadTasks([]);

      const updated = items.filter(item => item.outcome === 'updated').length;
      const unchanged = items.filter(item => item.outcome === 'unchanged').length;
      const byId = new Map(items.map(item => [item.id, item]));
      const unresolved = taskIds.flatMap(id => {
        const item = byId.get(id);
        return !item || item.reason ? [{ id, reason: item?.reason ?? null }] : [];
      });
      const message = [
        updated > 0 ? `Отмечено как внутренние: ${updated}.` : '',
        unchanged > 0 ? `Внутренний учёт подтверждён: ${unchanged}.` : '',
      ].filter(Boolean);
      if (!message.length) message.push(items.length === taskIds.length
        ? 'Учёт выбранных задач не изменился.' : 'Результат операции пока не подтверждён.');
      if (unresolved.length > 0) message.push(`Требуют проверки: ${unresolved.length}.`);
      setResultReason('');
      setResult(previous => ({ sequence: (previous?.sequence ?? 0) + 1, summary: message.join(' '), unresolved }));
    },
  });
  const ownerChangeBlocked = taskActionsDisabled || bulk.busy || pendingLinkCheck.current !== null;
  const currentOwnerValue = clientId ? `client:${clientId}` : `legal:${legalEntityId}`;
  const changeOwner = async (value: string) => {
    if (value === currentOwnerValue || ownerChangeBlocked || saving.current || pendingNavigationConfirmation.current) return;
    const receipt = linkCheckResult?.linkedIds.length
      ? { ownerName: owner.name, result: { invoiceId: linkCheckResult.invoiceId, invoiceNumber: linkCheckResult.invoiceNumber, linkedIds: linkCheckResult.linkedIds } }
      : previousReceipt;
    if (selected.length === 0 && !bulk.hasDraft && !linkCheckResult?.attempt) {
      onOwnerChange(value, receipt);
      return;
    }

    const confirmation = new AbortController();
    pendingNavigationConfirmation.current = confirmation;
    try {
      const accepted = await confirm({
        signal: confirmation.signal,
        title: 'Перейти к другому контрагенту?',
        description: linkCheckResult?.attempt
          ? 'Часть привязки ещё не проверена. После перехода повторная проверка исходной попытки из этой сверки будет недоступна.'
          : 'При переходе отметки задач и незавершённая смена учёта в этой сверке сбросятся.',
        confirmLabel: 'Перейти к контрагенту',
      });
      if (accepted && active.current && !confirmation.signal.aborted && !saving.current && !pendingLinkCheck.current) onOwnerChange(value, receipt);
    } finally {
      pendingNavigationConfirmation.current = null;
    }
  };
  const close = async () => {
    if (saving.current || bulk.busy || pendingNavigationConfirmation.current) return;
    const uncheckedAttempt = pendingLinkCheck.current ?? linkCheckResult?.attempt;
    if (!uncheckedAttempt && !bulk.hasDraft) {
      onClose();
      return;
    }
    if (uncheckedAttempt && selectionToRefresh) return;

    const confirmation = new AbortController();
    pendingNavigationConfirmation.current = confirmation;
    try {
      const leave = await confirm({
        signal: confirmation.signal,
        title: uncheckedAttempt ? 'Закрыть сверку до проверки привязки?' : 'Закрыть сверку до завершения смены учёта?',
        description: uncheckedAttempt
          ? `Результат привязки к счёту №${uncheckedAttempt.invoiceNumber} ещё не подтверждён полностью. Пока сверка открыта, можно проверить исходную попытку.`
          : 'При закрытии сбросится набор оставшихся задач и параметры повтора. Чтобы вернуться к ним, оставьте сверку открытой.',
        confirmLabel: 'Закрыть сверку',
        cancelLabel: 'Остаться в сверке',
      });
      if (leave && active.current && !confirmation.signal.aborted && !saving.current) onClose();
    } finally {
      pendingNavigationConfirmation.current = null;
    }
  };
  const keyDown = useModalFocusTrap(root, !bulk.dialog, () => { void close(); });

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      pendingLinkConfirmation.current?.abort();
      pendingNavigationConfirmation.current?.abort();
      draftCheck.current?.abort();
      namedMatchCheck.current?.abort();
      taskGroupSelectionRequest.current?.abort();
    };
  }, []);
  useEffect(() => { notifyChanged.current = onChanged; }, [onChanged]);
  useEffect(() => {
    const controller = new AbortController();
    setTaskError('');
    void apiService.getTaskJournalItems({ ...taskQueueParams, page: taskPage, pageSize: taskPageSize },
      { signal: controller.signal, cache: 'no-store' })
      .then(page => {
        if (controller.signal.aborted) return;
        confirmTaskJournalPage(page, taskPage, taskPageSize, task => (task.clientId ?? null) === (clientId ?? null)
          && (task.legalEntityId ?? null) === (legalEntityId ?? null) && isUnbilledWork(task)
          && (contractId === undefined || task.billingContractId === contractId)
          && (taskCaseId === undefined || task.clientCaseId === taskCaseId));
        const lastPage = Math.max(1, Math.ceil(page.total / taskPageSize));
        if (taskPage > lastPage) {
          setTaskPage(lastPage);
          return;
        }
        setTasks({ items: page.items, total: page.total });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setTasks(null);
        setTaskError(extractDisplayErrorMessage(error, 'Не удалось загрузить задачи.'));
      });
    return () => controller.abort();
  }, [clientId, legalEntityId, contractId, taskCaseId, taskPage, taskQueueParams, reload, taskListRetry]);

  useEffect(() => {
    if (!selectionToRefresh) return;
    const controller = new AbortController();
    const refreshSelection = async () => {
      const attempt = linkCheckRequested ? pendingLinkCheck.current : null;
      const idsToRead = attempt ? [...new Set([...selectionToRefresh, ...attempt.taskIds])] : selectionToRefresh;
      const refreshed = new Map<number, TaskJournalItem>();
      for (let index = 0; index < idsToRead.length; index += taskRefreshBatchSize) {
        controller.signal.throwIfAborted();
        const taskIds = idsToRead.slice(index, index + taskRefreshBatchSize);
        const page = await apiService.getTaskJournalItems({
          ...queueFilters, clientId: clientId ?? undefined, legalEntityId: legalEntityId ?? undefined, billingStatus: 'unbilled',
          billingContractId: contractFilter?.id, clientCaseId: taskCaseId,
          taskIds, page: 1, pageSize: taskIds.length,
        }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!isCompleteRequestedTaskPage(page, taskIds, task =>
          (task.clientId ?? null) === (clientId ?? null) && (task.legalEntityId ?? null) === (legalEntityId ?? null)
          && isUnbilledWork(task)
          && (!contractFilter || task.billingContractId === contractFilter.id)
          && (taskCaseId === undefined || task.clientCaseId === taskCaseId))) {
          throw new Error('Получен неполный или неожиданный список выбранных задач.');
        }
        for (const task of page.items) refreshed.set(task.id, task);
      }
      const attemptedIds = new Set(attempt?.taskIds);
      const removedIds = selectionToRefresh.filter(id => !refreshed.has(id) && !attemptedIds.has(id));
      const removed = removedIds.length ? await explainRemovedWork(removedIds, controller.signal) : [];
      if (controller.signal.aborted) return;
      if (attempt) {
        const taskIds = attempt.taskIds;
        const linkedIds: number[] = [];
        let queueChanged = false;
        if (taskIds.length > 0) {
          try {
            const page = await apiService.getTaskJournalItems({
              billingInvoiceId: attempt.invoiceId, clientId: clientId ?? undefined,
              legalEntityId: legalEntityId ?? undefined, status: 'all', taskIds, page: 1, pageSize: taskIds.length,
            }, { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (!isCompleteRequestedTaskPage(page, taskIds, task =>
              task.billingInvoiceId === attempt.invoiceId && (task.clientId ?? null) === (clientId ?? null)
              && (task.legalEntityId ?? null) === (legalEntityId ?? null))) {
              throw new Error('Получен неожиданный список связанных задач.');
            }
            for (const task of page.items) {
              linkedIds.push(task.id);
              // The invoice read is newer than the unbilled snapshot. A concurrent link
              // must remove the row from both the remaining count and the selection.
              if (refreshed.delete(task.id)) queueChanged = true;
            }
          } catch {
            if (controller.signal.aborted) return;
            throw new Error(`Не удалось проверить связи со счётом №${attempt.invoiceNumber}. Обновите задачи и счёт ещё раз.`);
          }
        }
        const remainingIds = attempt.taskIds.filter(id => refreshed.has(id));
        const classifiedIds = new Set([...linkedIds, ...remainingIds]);
        const unconfirmed = new Set(taskIds.filter(id => !classifiedIds.has(id)));
        const otherInvoiceTasks: LinkCheckResult['otherInvoiceTasks'] = new Map();
        const outsideSelectionIds: number[] = [];
        const changedBilling: LinkCheckResult['changedBilling'] = [];
        const unavailableIds: number[] = [];
        if (unconfirmed.size > 0) {
          const idsToVerify = [...unconfirmed];
          try {
            const visibleTasks = await readVisibleTaskBatch(idsToVerify, controller.signal);
            if (controller.signal.aborted) return;
            const requested = new Set(idsToVerify);
            for (const task of visibleTasks) {
              requested.delete(task.id);
              if (task.billingInvoiceId === attempt.invoiceId) {
                linkedIds.push(task.id);
              } else if (task.billingInvoiceId != null) {
                const invoiceTasks = otherInvoiceTasks.get(task.billingInvoiceId) ?? [];
                invoiceTasks.push(task.id);
                otherInvoiceTasks.set(task.billingInvoiceId, invoiceTasks);
              } else {
                const status = getChangedBillingStatus(task);
                if (status) changedBilling.push({ id: task.id, status });
                else if (task.billingStatus === 'unbilled') outsideSelectionIds.push(task.id);
                else continue;
              }
              unconfirmed.delete(task.id);
            }
            for (const id of requested) {
              unavailableIds.push(id);
              unconfirmed.delete(id);
            }
          } catch {
            if (controller.signal.aborted) return;
            // Keep the confirmed results if the optional check of other tasks fails.
          }
        }
        setLinkCheckResult({
          attempt: unconfirmed.size ? attempt : undefined,
          invoiceId: attempt.invoiceId, invoiceNumber: attempt.invoiceNumber,
          linkedIds, remainingIds, otherInvoiceTasks, outsideSelectionIds, changedBilling, unavailableIds,
          unconfirmedIds: [...unconfirmed],
        });
        const newlyConfirmed = linkedIds.filter(id => !previouslyConfirmedLinkIds.current.has(id));
        if (newlyConfirmed.length > 0) notifyChanged.current(newlyConfirmed);
        if (queueChanged) {
          setTasks(null);
          setTaskListRetry(value => value + 1);
        }
        pendingLinkCheck.current = null;
        previouslyConfirmedLinkIds.current = new Set();
        setLinkCheckRequested(false);
      }
      const changedQuick = removeChangedQuickSelections(refreshed, quickSelections.current);
      const review = [...removed, ...changedQuick];
      const importedIds = new Set(initialSelection.current);
      setSelection(previous => new Map(selectionToRefresh.flatMap(id => {
        const task = refreshed.get(id);
        return task && (previous.has(id) || importedIds.has(id)) ? [[id, task] as const] : [];
      })));
      for (const id of selectionToRefresh) {
        if (!refreshed.has(id)) quickSelections.current.delete(id);
      }
      const importingSelection = initialSelection.current.length > 0;
      initialSelection.current = [];
      setRefreshNotice(review.length > 0
        ? <>
            {removed.length > 0 && <p>{importingSelection
              ? `Не удалось перенести задачи, которых больше нет в сверке: ${removed.length}.`
              : `Сняты отметки с задач, которых больше нет в сверке: ${removed.length}. Проверьте оставшиеся задачи перед привязкой.`}</p>}
            {changedQuick.length > 0 && <p>Сняты быстрые отметки с изменившихся задач: {changedQuick.length}.</p>}
            <RemovedWorkDetails rows={review} clientId={clientId} legalEntityId={legalEntityId} />
          </>
        : importingSelection || attempt ? '' : 'Выбранные задачи обновлены. Сверьте их с текущим составом счёта перед привязкой.');
      setSelectionToRefresh(null);
      setSelectionRefreshError('');
    };
    void refreshSelection().catch(error => {
      if (controller.signal.aborted) return;
      const message = extractDisplayErrorMessage(error, 'Не удалось обновить выбранные задачи.');
      if (linkCheckRequested) setWriteError(message);
      else setSelectionRefreshError(message);
      setSelectionToRefresh(null);
      setLinkCheckRequested(false);
    });
    return () => controller.abort();
  }, [clientId, legalEntityId, contractFilter, taskCaseId, queueFilters, selectionToRefresh, linkCheckRequested, readVisibleTaskBatch, explainRemovedWork]);

  useEffect(() => {
    const controller = new AbortController();
    setInvoiceError('');
    void apiService.getInvoices({ type: 'Income', activeOnly: true, clientRole: 'counterparty', clientId: clientId ?? undefined,
      legalEntityId: legalEntityId ?? undefined, contractId: showAllOwnerInvoices ? undefined : contractFilter?.id,
      caseId: invoiceCaseFilter?.id,
      page: invoicePage, pageSize: invoicePageSize,
      search: invoiceFilters.search || undefined, from: invoiceFilters.from || undefined,
      to: invoiceFilters.to || undefined, status: invoiceFilters.status || undefined,
      sortBy: 'date', sortDir: 'desc' }, { signal: controller.signal, cache: 'no-store' })
      .then(page => {
        if (controller.signal.aborted) return;
        const confirmedPage = confirmReconciliationInvoicePage(page, invoicePage, item => isActiveIncomeInvoice(item)
          && (!invoiceFilters.status || item.status === invoiceFilters.status)
          && (item.clientId ?? null) === (clientId ?? null) && (item.legalEntityId ?? null) === (legalEntityId ?? null));
        if (invoicePage !== confirmedPage) {
          // This was a server correction, so keep the chosen invoice until the new page and detail confirm it.
          setInvoicePage(confirmedPage);
          return;
        }
        setInvoices({ items: page.items, total: page.total });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setInvoices(null);
        setInvoice(null);
        if (error instanceof ApiHttpFailure && (error.status === 403 || error.status === 404)) {
          markInvoiceUnavailable();
        }
        setInvoiceError(extractDisplayErrorMessage(error, 'Не удалось загрузить счета.'));
      });
    return () => controller.abort();
  }, [clientId, legalEntityId, contractFilter?.id, showAllOwnerInvoices, invoiceCaseFilter?.id, invoicePage, invoiceFilters, reload, invoiceListRetry, markInvoiceUnavailable]);

  useEffect(() => {
    if (invoiceMissing) markInvoiceUnavailable();
  }, [invoiceMissing, markInvoiceUnavailable]);

  useEffect(() => {
    if (invoiceId === null || !invoiceListed) return;
    const controller = new AbortController();
    setInvoice(null);
    setDetailError('');
    void apiService.getInvoice(invoiceId, { signal: controller.signal }).then(item => {
      if (controller.signal.aborted) return;
      if (item.id !== invoiceId || !isActiveIncomeInvoice(item) || (item.clientId ?? null) !== (clientId ?? null)
          || (item.legalEntityId ?? null) !== (legalEntityId ?? null)
          || (invoiceFilters.status && item.status !== invoiceFilters.status)
          || (invoiceCaseFilter && !getInvoiceCaseIds(item).has(invoiceCaseFilter.id))) {
        markInvoiceUnavailable();
        return;
      }
      const rows: SelectionReviewRow[] = [];
      if (quickSelections.current.size > 0) {
        const positions = indexInvoiceWork(item);
        for (const [id, quick] of quickSelections.current) {
          const reason = hasDifferentInvoiceContract(quick.task, item) ? differentInvoiceContract
            : invoiceQuickMatchIssue(item.id, positions.get(normalizeWorkName(quick.task.title)), quick.position);
          if (reason) rows.push({ id, title: quick.task.title, removed: true, reason });
        }
        if (rows.length > 0) unselectTasks(rows.map(row => row.id));
      }
      setInvoiceQuickReview(rows.length > 0 ? { invoice: item, rows } : null);
      setInvoice(item);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiHttpFailure && (error.status === 403 || error.status === 404)) {
        markInvoiceUnavailable();
      } else {
        setDetailError(extractDisplayErrorMessage(error, 'Не удалось загрузить состав счёта.'));
      }
    });
    return () => controller.abort();
  }, [clientId, legalEntityId, invoiceId, invoiceListed, invoiceCaseFilter, invoiceFilters.status, reload, invoiceDetailRetry, markInvoiceUnavailable, unselectTasks]);

  const selectTasks = (items: TaskJournalItem[]) => setSelection(previous => {
    const next = new Map(previous);
    for (const task of items) {
      if (!next.has(task.id)) next.set(task.id, task);
    }
    return next;
  });
  const taskGroupTotal = tasks?.total ?? 0;
  const canSelectTaskGroup = canEdit && (contractId !== undefined || taskCaseId !== undefined)
    && taskGroupTotal > taskPageSize && !onlyNamedMatches;
  const taskGroupSelectionDisabled = billingActionsDisabled || bulk.busy || Boolean(taskError)
    || taskSearchInput.trim() !== taskSearch || quickSelectionCount > 0;
  const selectTaskGroup = async () => {
    if (!canSelectTaskGroup || taskGroupSelectionDisabled || saving.current
      || taskGroupTotal > TASK_BULK_BILLING_LIMIT) return;
    const operation = taskGroupSelectionOwner.begin('read');
    if (!operation) return;
    const controller = new AbortController();
    taskGroupSelectionRequest.current = controller;
    saving.current = true;
    setBusy(true);
    setTaskGroupSelectionError('');
    setRefreshNotice('');
    try {
      const items = await readWorkMatchPages(taskQueueParams, task => hasOwner(task) && isUnbilledWork(task)
        && (contractId === undefined || task.billingContractId === contractId)
        && (taskCaseId === undefined || task.clientCaseId === taskCaseId), controller.signal, TASK_BULK_BILLING_LIMIT);
      if (!operation.isCurrent() || controller.signal.aborted) return;
      if (!items || items.length !== taskGroupTotal) {
        setTaskGroupSelectionError('Список задач изменился. Обновите задачи и повторите выбор.');
        return;
      }
      const editable = items.filter(canEditTask);
      const additions = editable.filter(task => !selection.has(task.id));
      if (selection.size + additions.length > TASK_BULK_BILLING_LIMIT) {
        setTaskGroupSelectionError(`Можно отметить до ${TASK_BULK_BILLING_LIMIT} задач. Снимите часть прежних отметок или сузьте отбор.`);
        return;
      }
      selectTasks(additions);
      const skipped = items.length - editable.length;
      setRefreshNotice(`Добавлено задач со всех страниц: ${additions.length}.${skipped ? ` Без права редактирования: ${skipped}.` : ''}`);
    } catch (error) {
      if (operation.isCurrent() && !controller.signal.aborted) {
        setTaskGroupSelectionError(extractDisplayErrorMessage(error, 'Не удалось прочитать все страницы задач. Повторите выбор.'));
      }
    } finally {
      taskGroupSelectionRequest.current = null;
      saving.current = false;
      if (active.current) setBusy(false);
      operation.finish();
    }
  };

  const selectMatchingTasks = async () => {
    if (saving.current || bulk.busy || !invoiceReady || !canAddMatchingPageTasks || !matchingPageTasks.length) return;
    setRemovedQuickCount(0);
    if (!onlyNamedMatches) {
      selectTasks(matchingPageTasks);
      return;
    }

    const controller = new AbortController();
    namedMatchCheck.current = controller;
    saving.current = true;
    setBusy(true);
    setNamedMatchError(null);
    setNamedMatchReview(null);
    try {
      const linkedNames = await readLinkedWorkNames(invoice.id, new Set(invoiceWorkPositions.keys()), controller.signal);
      if (controller.signal.aborted) return;
      if (!linkedNames) {
        setNamedMatchError({ invoice, message: 'У счёта слишком много связанных задач для быстрой отметки. Сверьте работы вручную.' });
        return;
      }
      setLinkedMatchNames({ invoice, names: linkedNames });
      const unlinked = matchingPageTasks.filter(task => !linkedNames.has(normalizeWorkName(task.title)));
      if (!unlinked.length) return;
      const candidates = await readCandidateWork(new Set(unlinked.map(task => normalizeWorkName(task.title))), controller.signal);
      if (controller.signal.aborted || !active.current) return;
      if (!candidates) {
        setNamedMatchError({
          invoice, message: 'У контрагента слишком много задач для быстрой проверки совпадений. Сверьте работы вручную.',
        });
        return;
      }
      const rows: SelectionReviewRow[] = [];
      const matches = unlinked.filter(task => {
        const reason = findCandidateWorkIssue(task, candidates);
        if (!reason) return true;
        rows.push({ id: task.id, title: task.title, removed: false, reason });
        return false;
      });
      if (rows.length) setNamedMatchReview({ invoice, rows });
      for (const task of matches) {
        const position = quickMatchPosition(invoice.id, invoiceWorkPositions.get(normalizeWorkName(task.title)));
        if (position !== undefined) quickSelections.current.set(task.id, { position, task });
      }
      selectTasks(matches);
    } catch {
      if (!controller.signal.aborted) setNamedMatchError({
        invoice, message: 'Не удалось проверить задачи клиента и связи со счётом. Повторите быструю отметку или сверьте работы вручную.',
      });
    } finally {
      namedMatchCheck.current = null;
      saving.current = false;
      if (active.current) setBusy(false);
    }
  };
  const changeTaskPage = (page: number) => {
    setRefreshNotice('');
    setTaskGroupSelectionError('');
    setTasks(null);
    setTaskPage(page);
  };
  const refreshInvoices = () => {
    if (saving.current || bulk.busy) return;
    setInvoices(null);
    setInvoice(null);
    setInvoiceListRetry(value => value + 1);
    setInvoiceDetailRetry(value => value + 1);
  };
  const filterInvoicesByCase = (nextCase: ReconciliationCase | null) => {
    if (nextCase?.id === invoiceCaseFilter?.id) return;
    changeInvoicePage(1);
    setInvoiceCaseFilter(nextCase);
  };
  const filterTasksByCase = (nextCase: ReconciliationCase | null) => {
    if (taskActionsDisabled || saving.current || bulk.busy || nextCase?.id === taskCaseId) return;
    changeTaskPage(1);
    if (selection.size) setSelectionToRefresh([...selection.keys()]);
    setTaskCaseFilter(nextCase);
    if (nextCase) filterInvoicesByCase(nextCase);
  };
  const filterByContract = (contract: typeof contractFilter) => {
    if (taskActionsDisabled || saving.current || bulk.busy) return;
    changeTaskPage(1);
    changeInvoicePage(1);
    setInvoiceFilterInput(initialInvoiceFilters);
    setInvoiceFilters(initialInvoiceFilters);
    setShowAllOwnerInvoices(false);
    if (selection.size) setSelectionToRefresh([...selection.keys()]);
    setContractFilter(contract);
  };
  const searchTasks = (query: string) => {
    if (taskActionsDisabled || saving.current || bulk.busy || query === taskSearch) return;
    changeTaskPage(1);
    if (selection.size) setSelectionToRefresh([...selection.keys()]);
    setTaskSearch(query);
  };
  const showAllOwnerTasks = () => {
    if (taskActionsDisabled || saving.current || bulk.busy || pendingLinkCheck.current || !hasTaskFilters) return;
    changeTaskPage(1);
    if (selection.size) setSelectionToRefresh([...selection.keys()]);
    if (contractFilter && !showAllOwnerInvoices) changeInvoicePage(1);
    setContractFilter(null);
    setShowAllOwnerInvoices(false);
    setTaskCaseFilter(null);
    setQueueFilters(null);
    setTaskSearch('');
    setTaskSearchInput('');
  };
  const applyInvoiceFilters = (search: string) => {
    if (saving.current || bulk.busy || invalidInvoicePeriod) return;
    const filters = { ...invoiceFilterInput, search: search.trim() };
    if (filters.search === invoiceFilters.search && filters.from === invoiceFilters.from
      && filters.to === invoiceFilters.to && filters.status === invoiceFilters.status) {
      if (invoicePage !== 1) changeInvoicePage(1);
      return;
    }
    changeInvoicePage(1);
    setInvoiceFilters(filters);
  };
  const refresh = () => {
    if (selectionToRefresh || saving.current || bulk.busy) return;
    setTaskGroupSelectionError('');
    if (linkCheckResult?.attempt) {
      if (!pendingLinkCheck.current) {
        pendingLinkCheck.current = linkCheckResult.attempt;
        previouslyConfirmedLinkIds.current = new Set(linkCheckResult.linkedIds);
      }
      setLinkCheckDetailsCollapsed(false);
    }
    const ids = [...new Set([...initialSelection.current, ...selection.keys()])];
    const needsLinkCheck = pendingLinkCheck.current !== null;
    setSelectionToRefresh(ids.length || needsLinkCheck ? ids : null);
    setLinkCheckRequested(needsLinkCheck);
    setRefreshNotice('');
    setSelectionRefreshError('');
    setWriteError(''); setInvoice(null); setInvoices(null); setTasks(null);
    setReload(value => value + 1);
  };
  const refreshTaskList = () => {
    if (taskActionsDisabled || saving.current || bulk.busy) return;
    setTaskGroupSelectionError('');
    const ids = [...new Set([...initialSelection.current, ...selection.keys()])];
    setSelectionToRefresh(ids.length ? ids : null);
    if (!ids.length) setSelectionRefreshError('');
    setRefreshNotice('');
    setTasks(null);
    setTaskListRetry(value => value + 1);
  };
  const readSelectedWork = (items: TaskJournalItem[], signal: AbortSignal) => readSelectedUnbilledTasks(items, {
    ...queueFilters, clientId: clientId ?? undefined, legalEntityId: legalEntityId ?? undefined,
    billingContractId: contractFilter?.id, clientCaseId: taskCaseId,
  }, signal);

  const prepareDraft = async () => {
    if (saving.current || bulk.busy || !canCreate || !tasks || !hasCases || billingActionsDisabled) return;
    const controller = new AbortController();
    draftCheck.current = controller;
    saving.current = true;
    setBusy(true);
    setDraftError('');
    setRefreshNotice('');
    try {
      const current = await readSelectedWork(selected, controller.signal);
      if (controller.signal.aborted || !active.current) return;
      const currentIds = new Set(current.map(task => task.id));
      const removedIds = selected.filter(task => !currentIds.has(task.id)).map(task => task.id);
      const updated = current.filter(task => {
        const previous = selection.get(task.id);
        return !previous || taskChangedSinceSelection(previous, task);
      });
      if (removedIds.length > 0 || updated.length > 0) {
        const removed = await explainRemovedWork(removedIds, controller.signal, null);
        if (controller.signal.aborted || !active.current) return;
        const refreshed = new Map(current.map(task => [task.id, task]));
        const changedQuick = removeChangedQuickSelections(refreshed, quickSelections.current);
        const changedManual = updated.filter(task => refreshed.has(task.id)).map(task => ({
          id: task.id, title: task.title, removed: false, reason: 'Данные обновлены. Ручная отметка сохранена.',
        }));
        setSelection(refreshed);
        for (const id of removedIds) quickSelections.current.delete(id);
        setTasks(null);
        setTaskListRetry(value => value + 1);
        setRefreshNotice(<>
          {removed.length > 0 && <p>Для нового счёта больше не подходят задачи: {removed.length}.</p>}
          {changedQuick.length > 0 && <p>Сняты быстрые отметки с изменившихся задач: {changedQuick.length}.</p>}
          {changedManual.length > 0 && <p>Обновлены задачи с ручными отметками: {changedManual.length}.</p>}
          <RemovedWorkDetails rows={[...removed, ...changedQuick, ...changedManual]} clientId={clientId} legalEntityId={legalEntityId} />
          <p>Проверьте оставшиеся задачи и снова нажмите «Подготовить новый счёт».</p>
        </>);
        return;
      }
      if (current.some(task => quickSelections.current.has(task.id))) {
        setDraftError('В выборке остались задачи, отмеченные по совпадению со старым счётом. Проверьте их и снимите эти отметки перед созданием нового счёта.');
        return;
      }
      onCreate(current);
    } catch (error) {
      if (!controller.signal.aborted) setDraftError(extractDisplayErrorMessage(error, 'Не удалось проверить задачи для нового счёта. Повторите подготовку.'));
    } finally {
      if (draftCheck.current === controller) draftCheck.current = null;
      saving.current = false;
      if (active.current) setBusy(false);
    }
  };
  const linkSelected = async () => {
    if (saving.current || bulk.busy || !canLink || !canLinkSelection || !invoice || invoice.id !== invoiceId || !hasOwner(invoice)
      || writeError || selectionRefreshError) return;
    const batch = selected.slice(0, invoiceLinkTaskLimit);
    const deferredCount = selected.length - batch.length;
    const differentContracts = batch.filter(task => hasDifferentInvoiceContract(task, invoice)).length;
    const confirmation = new AbortController();
    pendingLinkConfirmation.current = confirmation;
    saving.current = true;
    setBusy(true);
    const selectedNameCounts = new Map<string, number>();
    for (const task of selected) {
      const name = normalizeWorkName(task.title);
      selectedNameCounts.set(name, (selectedNameCounts.get(name) ?? 0) + 1);
    }
    const verifyInvoice = async () => {
      try {
        const fresh = await apiService.getInvoice(invoice.id, { signal: confirmation.signal });
        if (confirmation.signal.aborted || !active.current) return false;
        if (fresh.id !== invoice.id || !hasOwner(fresh) || !isActiveIncomeInvoice(fresh)) {
          markInvoiceUnavailable();
          setWriteError('Счёт изменился или недоступен. Обновите задачи и счёт.');
          return false;
        }
        const freshCases = getInvoiceCaseIds(fresh);
        if (freshCases.size !== invoiceCases.size || [...invoiceCases].some(id => !freshCases.has(id))) {
          markInvoiceUnavailable();
          setWriteError('Список дел в счёте изменился. Обновите задачи и счёт перед привязкой.');
          return false;
        }
        if (!hasSameInvoiceLinkDetails(invoice, fresh)) {
          setWriteError('Счёт изменился. Обновите задачи и счёт перед подтверждением привязки.');
          return false;
        }
        return true;
      } catch (error) {
        if (!confirmation.signal.aborted && active.current) {
          if (error instanceof ApiHttpFailure && (error.status === 403 || error.status === 404)) {
            markInvoiceUnavailable();
          }
          setWriteError(extractDisplayErrorMessage(error, 'Не удалось проверить состав счёта. Обновите задачи и счёт.'));
        }
        return false;
      }
    };
    const verifySelectedWork = async () => {
      let freshTasks: TaskJournalItem[];
      try {
        freshTasks = await readSelectedWork(batch, confirmation.signal);
      } catch (error) {
        if (!confirmation.signal.aborted && active.current) {
          setSelectionRefreshError(extractDisplayErrorMessage(error, 'Не удалось проверить выбранные задачи.'));
        }
        return false;
      }
      if (confirmation.signal.aborted || !active.current) return false;
      const refreshed = new Map(freshTasks.map(task => [task.id, task]));
      const missingIds = batch.filter(task => !refreshed.has(task.id)).map(task => task.id);
      const removedWork = await explainRemovedWork(missingIds, confirmation.signal, invoice.id);
      const review = new Map(removedWork.map(row => [row.id, row]));
      if (confirmation.signal.aborted || !active.current) return false;
      for (const task of batch) {
        const fresh = refreshed.get(task.id);
        if (!fresh) {
          quickSelections.current.delete(task.id);
          continue;
        }
        const block = linkBlockReason(fresh);
        if (!block && !taskChangedSinceSelection(task, fresh)) continue;
        const removed = quickSelections.current.delete(task.id);
        if (removed) refreshed.delete(task.id);
        review.set(task.id, {
          id: task.id,
          title: fresh.title,
          removed,
          reason: block ?? (removed ? 'Данные изменились. Проверьте совпадение с позицией счёта вручную.' : 'Данные обновлены. Ручная отметка сохранена.'),
        });
      }
      if (review.size > 0) {
        setSelection(previous => {
          const next = new Map(previous);
          for (const task of batch) {
            const fresh = refreshed.get(task.id);
            if (fresh) next.set(task.id, fresh);
            else next.delete(task.id);
          }
          return next;
        });
        setTasks(null);
        setTaskListRetry(value => value + 1);
        const rows = [...review.values()];
        const removed = rows.filter(task => task.removed).length;
        setRefreshNotice(<>
          <p>Выбранные задачи изменились. {removed > 0 && `Снято отметок: ${removed}. `}Проверьте обновлённый список перед привязкой.</p>
          <RemovedWorkDetails rows={rows} clientId={clientId} legalEntityId={legalEntityId} />
        </>);
        return false;
      }
      return true;
    };
    try {
      if (!await verifyInvoice() || !await verifySelectedWork()) return;
      const quickTasks = batch.filter(task => quickSelections.current.has(task.id));
      let currentLinkedNames = namesAlreadyLinked;
      const recheckQuickSelections = async () => {
        if (!quickTasks.length) return true;
        let candidates: Awaited<ReturnType<typeof readCandidateWork>> = null;
        try {
          const names = new Set(quickTasks.map(task => normalizeWorkName(task.title)));
          [currentLinkedNames, candidates] = await Promise.all([
            readLinkedWorkNames(invoice.id, new Set(invoiceWorkPositions.keys()), confirmation.signal),
            readCandidateWork(names, confirmation.signal),
          ]);
        } catch {
          if (confirmation.signal.aborted) return false;
          currentLinkedNames = null;
        }
        if (confirmation.signal.aborted || !active.current) return false;
        setLinkedMatchNames(currentLinkedNames ? { invoice, names: currentLinkedNames } : null);
        const needsReview = quickTasks.flatMap(task => {
          if (hasDifferentInvoiceContract(task, invoice)) return [{ task, reason: differentInvoiceContract }];
          const name = normalizeWorkName(task.title);
          const positions = invoiceWorkPositions.get(name);
          const positionIssue = invoiceQuickMatchIssue(invoice.id, positions, quickSelections.current.get(task.id)?.position);
          if (positionIssue) return [{ task, reason: positionIssue }];
          if (currentLinkedNames?.has(name)) return [{ task, reason: 'К счёту уже привязана задача с таким названием.' }];
          if ((taskWorkIds.get(name)?.size ?? 0) > 1) return [{ task, reason: 'Среди задач для сверки есть одноимённые работы.' }];
          if (!currentLinkedNames || !candidates) return [{ task, reason: 'Не удалось проверить задачи клиента и связи со счётом.' }];
          const candidateIssue = findCandidateWorkIssue(task, candidates);
          return candidateIssue ? [{ task, reason: candidateIssue }] : [];
        });
        if (needsReview.length > 0) {
          unselectTasks(needsReview.map(({ task }) => task.id));
          setRefreshNotice(<>
            <p>Сняты быстрые отметки, которые больше не удалось подтвердить: {needsReview.length}. Проверьте задачи перед ручной отметкой.</p>
            <ul className="ml-5 list-disc">
              {needsReview.map(({ task, reason }) => <li key={task.id} className="break-words">
                <CheckedTaskLinks ids={[task.id]} /> {task.title}. {reason}
              </li>)}
            </ul>
          </>);
          return false;
        }
        return true;
      };
      if (!await recheckQuickSelections()) return;

      const accepted = await confirm({
        signal: confirmation.signal,
        title: `Привязать выбранные задачи к счёту №${invoice.number} от ${toRuDate(invoice.date)}?`,
        description: `Выбранный счёт: ${formatReconciliationInvoiceOption(invoice, true)}. Подтвердите, что все выбранные работы (${batch.length}) уже учтены в этом счёте.`
          + (differentContracts ? ` У ${differentContracts} из выбранных задач указан другой договор.` : '')
          + (deferredCount > 0 ? ` После этой привязки останутся отмечены задачи: ${deferredCount}.` : ''),
        content: <section aria-label="Задачи к привязке" tabIndex={0}
          className="max-h-52 overflow-y-auto rounded border px-2 text-sm text-slate-700">
          <ul className="divide-y">
            {batch.map(task => {
              const name = normalizeWorkName(task.title);
              const positions = invoiceWorkPositions.get(name);
              const differentContract = hasDifferentInvoiceContract(task, invoice);
              const ambiguous = positions && (positions.length > 1 || (selectedNameCounts.get(name) ?? 0) > 1
                || (taskWorkIds.get(name)?.size ?? 0) > 1 || currentLinkedNames?.has(name));
              return <li key={task.id} className="break-words py-1">
                <span className="font-medium">№{task.id} {task.title}</span>
                {!visibleTaskIds.has(task.id) && <span className="ml-1 text-xs text-slate-600">· Вне текущего списка</span>}
                <span className="block text-xs text-slate-600">
                  {task.clientCaseTitle || `Дело №${task.clientCaseId}`}
                  {task.billingContractId != null && ` · Договор №${task.billingContractNumber || task.billingContractId}`}
                </span>
                {differentContract && <p className="mt-1 text-xs text-amber-800">{differentInvoiceContract}</p>}
                {positions ? (
                  <div className="mt-1 text-xs text-indigo-800">
                    <p>
                      {differentContract ? 'Позиции с тем же названием для ручной сверки'
                        : positions.length === 1 ? 'Совпадение по названию с позицией' : 'Совпадения по названию с позициями'}{' '}
                      {positions.map(({ position }) => `№${position}`).join(', ')}
                      {ambiguous && !differentContract && ' · название повторяется, проверьте работу вручную'}
                    </p>
                    <dl className="border-l border-indigo-200 pl-2">
                      {positions.map(({ item, position }) => <div key={position} className="py-0.5">
                        <dt className="whitespace-pre-wrap">№{position} {item.name.trim()}</dt>
                        <dd><InvoiceLineQuantity item={item} /></dd>
                      </div>)}
                    </dl>
                  </div>
                ) : <p className="mt-1 text-xs text-slate-600">Позиция с таким названием не найдена. Проверьте, входит ли работа в счёт.</p>}
              </li>;
            })}
          </ul>
        </section>,
        confirmLabel: 'Привязать к счёту',
      });
      if (!accepted || confirmation.signal.aborted || !active.current) return;
      if (!await verifySelectedWork()) return;
      // Another work can become ambiguous while the confirmation is open, even if the selected rows did not change.
      if (!await recheckQuickSelections() || confirmation.signal.aborted || !active.current) return;
      if (!await verifyInvoice() || confirmation.signal.aborted || !active.current) return;
      setRemovedQuickCount(0);
      setRefreshNotice('');
      setLinkCheckResult(null);
      setLinkCheckDetailsCollapsed(false);
      previouslyConfirmedLinkIds.current = new Set();
      const taskIds = batch.map(task => task.id);
      pendingLinkCheck.current = { invoiceId: invoice.id, invoiceNumber: invoice.number, taskIds };
      const versions = Object.fromEntries(batch.map(task => [task.id, task.updatedAt ?? null]));
      const linked = await apiService.bulkLinkTaskBillingInvoice(invoice.id, invoice.billingReconciliationUpdatedAt ?? null, versions);
      if (!active.current) return;
      const ids = new Set(taskIds);
      if (linked.length !== ids.size || !linked.every(task => ids.delete(task.id) && task.billingInvoiceId === invoice.id)) {
        throw new Error('Результат привязки не подтверждён. Обновите данные перед повтором.');
      }
      setResult(null);
      pendingLinkCheck.current = null;
      setLinkCheckResult({
        invoiceId: invoice.id, invoiceNumber: invoice.number, linkedIds: taskIds, confirmedAtSave: true,
        remainingIds: [], otherInvoiceTasks: new Map(), outsideSelectionIds: [], changedBilling: [], unavailableIds: [], unconfirmedIds: [],
      });
      reloadRows(linked.map(task => task.id));
    } catch (error) {
      if (error instanceof ApiHttpFailure && error.status === 409) pendingLinkCheck.current = null;
      if (active.current) setWriteError(extractDisplayErrorMessage(error, 'Не удалось подтвердить привязку. Обновите данные.'));
    } finally {
      pendingLinkConfirmation.current = null;
      saving.current = false;
      if (active.current) setBusy(false);
    }
  };

  return <>
    <div hidden={Boolean(bulk.dialog)} className="fixed inset-0 z-[2200] items-center justify-center bg-slate-950/50 p-3" style={bulk.dialog ? undefined : { display: 'flex' }}>
      <div ref={root} role="dialog" aria-modal="true" aria-label="Сверка по клиенту" tabIndex={-1} onKeyDown={keyDown}
        className="max-h-[calc(100dvh-1.5rem)] w-full max-w-6xl space-y-3 overflow-y-auto rounded-xl bg-white p-3 text-slate-900 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h2 className="text-lg font-bold">Сверка по клиенту</h2><p className="text-sm">{owner.name}</p></div>
          <div className="flex gap-2">
            <button type="button" className="rounded border px-3 py-1.5 text-sm" disabled={taskActionsDisabled} onClick={refresh}>Обновить</button>
            <button type="button" className="rounded border px-3 py-1.5 text-sm" disabled={busy || Boolean(selectionToRefresh && pendingLinkCheck.current)}
              onClick={() => { void close(); }}>Закрыть</button>
          </div>
        </div>
        {ownerOptions.length > 0 && (
          <div className="max-w-md">
            <LookupSelect presentation="inline-search" label="Перейти к другому контрагенту" value=""
              placeholder="Введите имя или название" options={ownerOptions} disabled={ownerChangeBlocked}
              onChange={value => { void changeOwner(value); }} />
            {pendingLinkCheck.current && !linkCheckResult?.attempt && !busy && (
              <p className="mt-1 text-xs text-slate-600">Перед переходом к другому контрагенту проверьте результат привязки. Нажмите «Обновить задачи и счёт».</p>
            )}
          </div>
        )}
        {previousReceipt && (
          <details className="rounded border px-2 py-1.5 text-sm text-slate-700">
            <summary className="cursor-pointer font-medium">Предыдущая привязка: {previousReceipt.ownerName}</summary>
            <p className="mt-1 break-words">Счёт №{previousReceipt.result.invoiceNumber}, задач: {previousReceipt.result.linkedIds.length}.</p>
            <p className="break-words">Задачи: <CheckedTaskLinks ids={previousReceipt.result.linkedIds} />.</p>
            <ReconciliationInvoiceLink invoiceId={previousReceipt.result.invoiceId}>Открыть предыдущий счёт в новой вкладке</ReconciliationInvoiceLink>
          </details>
        )}
        <div className="grid gap-3 lg:grid-cols-2">
          <section className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">Платные задачи без счёта{tasks ? ` (${tasks.total})` : ''}</h3>
              <button type="button" className="text-sm font-medium underline disabled:opacity-50"
                disabled={taskActionsDisabled || bulk.busy || !tasks || Boolean(taskError || writeError || selectionRefreshError)}
                onClick={refreshTaskList}>Обновить задачи</button>
            </div>
            <form className="flex gap-2" onSubmit={event => {
              event.preventDefault();
              searchTasks(taskSearchInput.trim());
            }}>
              <input ref={taskSearchField} type="search" aria-label="Поиск задач клиента" className="form-input min-w-0 flex-1"
                placeholder="Название задачи или дела" value={taskSearchInput} disabled={busy}
                onChange={event => setTaskSearchInput(event.target.value)} />
              <button type="submit" aria-label="Найти задачи клиента" className="rounded border px-2 text-sm"
                disabled={taskActionsDisabled || bulk.busy}>Найти задачи</button>
              {taskSearch && <button type="button" className="text-sm underline"
                disabled={taskActionsDisabled || bulk.busy} onClick={() => {
                  setTaskSearchInput('');
                  searchTasks('');
                }}>Сбросить поиск задач</button>}
            </form>
            {queueFilters && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Действует отбор из журнала</span>
                <button type="button" className="underline"
                  disabled={taskActionsDisabled || bulk.busy || Boolean(pendingLinkCheck.current)}
                  onClick={() => {
                    changeTaskPage(1);
                    if (selection.size) setSelectionToRefresh([...selection.keys()]);
                    setQueueFilters(null);
                  }}>Снять отбор журнала</button>
              </div>
            )}
            {contractFilter && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Договор №{contractFilter.number}</span>
                <button type="button" className="underline" disabled={taskActionsDisabled || bulk.busy}
                  onClick={() => filterByContract(null)}>Все договоры</button>
              </div>
            )}
            {taskCaseFilter && <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Задачи по делу «{taskCaseFilter.name}»</span>
              <button type="button" className="underline" disabled={taskActionsDisabled || bulk.busy}
                onClick={() => filterTasksByCase(null)}>Показать задачи всех дел</button>
            </div>}
            {canSelectTaskGroup && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {taskGroupTotal <= TASK_BULK_BILLING_LIMIT ? (
                  <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
                    disabled={taskGroupSelectionDisabled} onClick={() => void selectTaskGroup()}>
                    Отметить задачи на всех страницах ({taskGroupTotal})
                  </button>
                ) : <p>В отборе больше {TASK_BULK_BILLING_LIMIT} задач. Уточните поиск или выберите отдельное дело или договор.</p>}
                {taskGroupSelectionOwner.busy && <p role="status">Проверяем все страницы задач…</p>}
                {taskGroupSelectionError && <p role="alert" className="text-rose-700">{taskGroupSelectionError}</p>}
              </div>
            )}
            {taskError ? <div role="alert" className="space-y-1 text-sm text-rose-700">
              <p>{taskError}</p>
              <button type="button" disabled={taskActionsDisabled || bulk.busy} className="font-medium underline"
                onClick={refreshTaskList}>Повторить загрузку задач</button>
            </div> : null}
            {!tasks && !taskError ? <p role="status" className="text-sm">Загружаем задачи…</p> : null}
            {tasks?.items.length === 0 && (
              <div className="space-y-1 text-sm">
                <p role="status">{tasks.total > 0 ? 'На этой странице задач без счёта нет.'
                  : taskSearch ? 'По этому запросу задач без счёта не найдено.'
                    : hasTaskFilters ? 'По текущему отбору задач без счёта нет.'
                      : 'У этого контрагента нет доступных платных задач без счёта.'}</p>
                {tasks.total === 0 && hasTaskFilters && (
                  <button type="button" className="font-medium underline disabled:opacity-50"
                    disabled={taskActionsDisabled || bulk.busy || Boolean(pendingLinkCheck.current)}
                    onClick={showAllOwnerTasks}>Показать все задачи без счёта</button>
                )}
                {tasks.total === 0 && (!hasTaskFilters || queueOwnerCompleted) && nextUnbilledOwner && (
                  <button type="button" className="font-medium underline disabled:opacity-50"
                    disabled={ownerChangeBlocked}
                    onClick={() => void changeOwner(nextUnbilledOwner.value)}>
                    Следующий контрагент: {nextUnbilledOwner.label}
                  </button>
                )}
              </div>
            )}
            {matchingPageTasks.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
                  disabled={taskActionsDisabled || bulk.busy || !canAddMatchingPageTasks || Boolean(writeError || selectionRefreshError)}
                  onClick={() => void selectMatchingTasks()}>
                  {onlyNamedMatches ? 'Отметить совпадения на странице' : 'Отметить по делу и правам'} ({matchingPageTasks.length})
                </button>
                {!canAddMatchingPageTasks && <span>За одну привязку можно выбрать до {invoiceLinkTaskLimit} задач.</span>}
              </div>
            ) : null}
            {namedMatchCheck.current && <p role="status" className="text-sm">Проверяем задачи клиента и связи со счётом…</p>}
            {onlyNamedMatches && namedMatchError?.invoice === invoice && (
              <p role="alert" className="text-sm text-rose-700">{namedMatchError.message}</p>
            )}
            {onlyNamedMatches && namedMatchReview && namedMatchReview.invoice === invoice && (
              <div role="status" className="text-sm text-amber-800">
                <p>Часть совпадений требует ручной проверки. Эти задачи не отмечены автоматически.</p>
                <RemovedWorkDetails rows={namedMatchReview.rows} clientId={clientId} legalEntityId={legalEntityId}
                  title="Совпадения для ручной проверки" />
              </div>
            )}
            {positionsByTask.size > 0 && (
              <p className="text-sm text-slate-600">
                На этой странице совпало названий задач с позициями счёта: {positionsByTask.size}. Перед привязкой сверьте, что это те же работы.
              </p>
            )}
            {invoiceReady && tasks && (positionsByTask.size > 0 || onlyNamedMatches) && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={onlyNamedMatches} disabled={taskActionsDisabled || bulk.busy}
                  onChange={event => setMatchFilterInvoiceId(event.target.checked ? invoice.id : null)} />
                Только совпадения с позициями счёта на этой странице
              </label>
            )}
            {onlyNamedMatches && tasks && shownPageTasks.length === 0 && (
              <p role="status" className="text-sm text-slate-600">На этой странице совпадений нет.</p>
            )}
            {onlyNamedMatches && repeatedNameTaskIds.size > 0 && (
              <p className="text-sm text-amber-800">
                Задачи с повторяющимися названиями проверьте и отметьте вручную. Быстрая отметка их пропускает.
              </p>
            )}
            {onlyNamedMatches && selected.some(task => !positionsByTask.has(task.id)) && (
              <p className="text-sm text-slate-600">В выбор также входят задачи, скрытые этим видом.</p>
            )}
            {pageGroups.size ? <div className="max-h-80 space-y-2 overflow-y-auto">
              {[...pageGroups].map(([key, group]) => {
                const { clientCaseId, clientCaseTitle, billingContractId, billingContractNumber } = group[0];
                const caseName = clientCaseTitle || (clientCaseId ? `Дело №${clientCaseId}` : 'Без дела');
                const groupName = billingContractId ? `${caseName} · Договор №${billingContractNumber || billingContractId}` : caseName;
                const allSelected = group.every(task => selection.has(task.id));
                return <div key={key}>
                  <div className="flex flex-wrap items-center justify-between gap-1 rounded bg-slate-50 p-2 text-xs">
                    <span className="font-semibold">{groupName}</span>
                    {!contractFilter && billingContractId && (
                      <button type="button" className="underline" disabled={taskActionsDisabled || bulk.busy}
                        onClick={() => filterByContract({ id: billingContractId, number: billingContractNumber || String(billingContractId) })}>
                        Только договор №{billingContractNumber || billingContractId}
                      </button>
                    )}
                    {clientCaseId && clientCaseId !== invoiceCaseFilter?.id ? (
                      <button type="button" className="underline" disabled={busy || bulk.busy}
                        aria-label={`Показать счета по делу: ${groupName}`}
                        onClick={() => filterInvoicesByCase({ id: clientCaseId, name: caseName })}>
                        Счета по делу
                      </button>
                    ) : null}
                    {clientCaseId && clientCaseId !== taskCaseId ? (
                      <button type="button" className="underline" disabled={taskActionsDisabled || bulk.busy}
                        aria-label={`Сверить задачи и счета по делу: ${groupName}`}
                        onClick={() => filterTasksByCase({ id: clientCaseId, name: caseName })}>
                        Сверить дело
                      </button>
                    ) : null}
                    {group.length > 1 && !onlyNamedMatches ? <button type="button" className="underline" aria-label={`${allSelected ? 'Снять отметки' : 'Выбрать все задачи'}: ${groupName} на странице`}
                      disabled={taskActionsDisabled} onClick={() => allSelected ? unselectTasks(group.map(task => task.id)) : selectTasks(group)}>
                      {allSelected ? 'Снять отметки' : 'Выбрать все'}
                    </button> : null}
                  </div>
                  <ul className="divide-y">
                    {group.map(task => {
                      const positions = positionsByTask.get(task.id);
                      return <li key={task.id}>
                        <label className="flex items-start gap-2 py-2 text-sm">
                          <input type="checkbox" checked={selection.has(task.id)} disabled={taskActionsDisabled}
                            onChange={event => event.target.checked ? selectTasks([task]) : unselectTasks([task.id])} />
                          <span><span className="block font-medium">{task.title}</span>
                            <span className="block text-xs text-slate-600">№{task.id} от {dateFormatter.format(new Date(task.createdAt))}{task.billingContractNumber ? ` · Договор №${task.billingContractNumber}` : ''}</span>
                            {invoiceReady && hasDifferentInvoiceContract(task, invoice) && (
                              <span className="block text-xs text-amber-800">{differentInvoiceContract}</span>
                            )}
                            {positions && <span className="block text-xs font-medium text-indigo-700">
                              {namesAlreadyLinked?.has(normalizeWorkName(task.title)) ? 'Задача с таким названием уже привязана к счёту'
                                : repeatedNameTaskIds.has(task.id) ? 'Название повторяется в счёте или среди задач для сверки'
                                  : 'Название совпадает с позицией счёта'}
                            </span>}
                          </span>
                        </label>
                        {positions && <details key={invoiceId} className="mb-2 ml-5 text-xs text-slate-700">
                          <summary className="cursor-pointer font-medium text-indigo-700">
                            Позиции счёта для проверки ({positions.length})
                          </summary>
                          <ul className="mt-1 divide-y rounded border bg-slate-50 px-2">
                            {positions.map(({ item, position }) => (
                              <li key={position} className="py-1">
                                <span className="block whitespace-pre-wrap break-words">№{position} {item.name}</span>
                                <InvoiceLineQuantity item={item} />
                              </li>
                            ))}
                          </ul>
                        </details>}
                        {canLink && linkBlocks.has(task.id) && (
                          <p className="mb-2 ml-5 text-xs text-amber-800">{linkBlocks.get(task.id)}</p>
                        )}
                        {task.description || task.result ? <details className="mb-2 ml-5 text-xs text-slate-700">
                          <summary className="cursor-pointer">Описание и результат</summary>
                          {task.description ? <p className="mt-1 whitespace-pre-wrap">{task.description}</p> : null}
                          {task.result ? <p className="mt-1 whitespace-pre-wrap">Результат: {task.result}</p> : null}
                        </details> : null}
                        {task.title.trim() && <button type="button"
                          className="mb-2 ml-5 text-xs text-indigo-700 underline disabled:opacity-50"
                          aria-label={`Найти счета по названию задачи «${task.title}»`}
                          disabled={busy || bulk.busy || invalidInvoicePeriod}
                          onClick={() => {
                            const search = task.title.trim();
                            setInvoiceFilterInput(previous => ({ ...previous, search }));
                            applyInvoiceFilters(search);
                            invoiceSearchField.current?.focus();
                          }}>
                          Найти счета по названию задачи
                        </button>}
                      </li>;
                    })}
                  </ul>
                </div>;
              })}
            </div> : null}
            {tasks && (taskPage > 1 || tasks.total > taskPageSize) ? <div className="flex items-center gap-2 text-sm">
              <button type="button" className="rounded border px-2 py-1" disabled={busy || taskPage === 1} onClick={() => changeTaskPage(taskPage - 1)}>Предыдущие задачи</button>
              <span>{taskPage}</span>
              <button type="button" className="rounded border px-2 py-1" disabled={busy || taskPage * taskPageSize >= tasks.total} onClick={() => changeTaskPage(taskPage + 1)}>Следующие задачи</button>
            </div> : null}
          </section>
          <section className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-semibold">{contractFilter && !showAllOwnerInvoices ? `Счета договора №${contractFilter.number}` : 'Существующие счета'}</h3>
              <button type="button" className="text-sm font-medium underline disabled:opacity-50"
                disabled={busy || bulk.busy || (!invoices && !invoiceError)}
                onClick={refreshInvoices}>Обновить счета</button>
            </div>
            {contractFilter && <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={showAllOwnerInvoices} disabled={busy} onChange={event => {
                changeInvoicePage(1);
                setShowAllOwnerInvoices(event.target.checked);
              }} />
              {invoiceCaseFilter ? 'Искать счета дела по всем договорам' : 'Искать среди всех счетов контрагента'}
            </label>}
            {invoiceCaseFilter && <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Счета по делу «{invoiceCaseFilter.name}»</span>
              <button type="button" className="underline" disabled={busy || bulk.busy}
                onClick={() => filterInvoicesByCase(null)}>Снять отбор по делу</button>
            </div>}
            <form className="space-y-2" onSubmit={event => {
              event.preventDefault();
              applyInvoiceFilters(invoiceFilterInput.search);
            }}>
              <div className="flex gap-2">
                <input ref={invoiceSearchField} aria-label="Поиск счетов по номеру, описанию или позиции" className="form-input min-w-0 flex-1"
                  placeholder="Номер, описание или позиция"
                  value={invoiceFilterInput.search} disabled={busy} onChange={event => {
                    const search = event.target.value;
                    setInvoiceFilterInput(previous => ({ ...previous, search }));
                  }} />
                <button type="submit" className="rounded border px-2 text-sm" disabled={busy || invalidInvoicePeriod}>Найти</button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-sm">Дата счёта с
                  <input type="date" className="form-input" value={invoiceFilterInput.from} disabled={busy}
                    aria-invalid={invalidInvoicePeriod} onChange={event => {
                      const from = event.target.value;
                      setInvoiceFilterInput(previous => ({ ...previous, from }));
                    }} />
                </label>
                <label className="grid gap-1 text-sm">Дата счёта по
                  <input type="date" className="form-input" value={invoiceFilterInput.to} disabled={busy}
                    aria-invalid={invalidInvoicePeriod} onChange={event => {
                      const to = event.target.value;
                      setInvoiceFilterInput(previous => ({ ...previous, to }));
                    }} />
                </label>
                <label className="grid gap-1 text-sm">Статус оплаты счёта
                  <SystemSelect aria-label="Статус оплаты счёта" className="form-input" value={invoiceFilterInput.status}
                    disabled={busy} onChange={event => {
                      const status = invoicePaymentStatuses.find(value => value === event.target.value) ?? '';
                      setInvoiceFilterInput(previous => ({ ...previous, status }));
                    }}>
                    <option value="">Любой статус</option>
                    {invoicePaymentStatuses.map(status => <option key={status} value={status}>{paymentStatusLabels[status]}</option>)}
                  </SystemSelect>
                </label>
                {Object.values(invoiceFilterInput).some(Boolean) || Object.values(invoiceFilters).some(Boolean) ? (
                  <button type="button" className="text-sm underline" disabled={busy} onClick={() => {
                    setInvoiceFilterInput(initialInvoiceFilters);
                    if (Object.values(invoiceFilters).some(Boolean)) {
                      changeInvoicePage(1);
                      setInvoiceFilters(initialInvoiceFilters);
                    }
                  }}>Сбросить поиск счетов</button>
                ) : null}
              </div>
              {invalidInvoicePeriod && <p role="alert" className="text-sm text-rose-700">Дата начала позже даты окончания.</p>}
            </form>
            {invoiceFilters.search && !invoiceError && <p role="status" className="break-words text-sm">
              {invoices ? `Найдено счетов: ${invoices.total}` : 'Ищем счета'} по запросу «{invoiceFilters.search}»
              {invoices && invoices.total > 0 && '. Перед привязкой проверьте состав счёта.'}
            </p>}
            {invoiceError ? <div role="alert" className="space-y-1 text-sm text-rose-700">
              <p>{invoiceError}</p>
              <button type="button" disabled={busy} className="font-medium underline"
                onClick={() => setInvoiceListRetry(value => value + 1)}>Повторить загрузку счетов</button>
            </div> : null}
            <SystemSelect aria-label="Счёт для сверки" className="form-input w-full" value={invoiceListed ? invoiceId ?? '' : ''} disabled={busy || !invoices?.items.length}
              onChange={event => {
                const nextId = event.target.value ? Number(event.target.value) : null;
                if (nextId === invoiceId) return;
                removeQuickSelectionsForChangedInvoice();
                setLinkedTasksExpanded(false);
                setLinkedTaskPosition(initialLinkedTaskPosition);
                setInvoice(null);
                setMatchFilterInvoiceId(null);
                setInvoiceId(nextId);
              }}>
              <option value="">{invoiceError ? 'Список счетов недоступен' : !invoices ? 'Загружаем счета…' : invoices.items.length ? 'Выберите счёт' : 'На этой странице счетов нет'}</option>
              {invoices?.items.map(item => {
                const label = formatReconciliationInvoiceOption(item, (invoiceNumberCounts.get(item.number.trim().toLowerCase()) ?? 0) > 1);
                const preview = getInvoiceWorkPreview(item);
                return <option key={item.id} value={item.id}>{preview ? `${label} · ${preview}` : label}</option>;
              })}
            </SystemSelect>
            {invoices && (invoicePage > 1 || invoices.total > invoicePageSize) ? <div className="flex items-center gap-2 text-sm">
              <button type="button" className="rounded border px-2 py-1" disabled={busy || invoicePage === 1} onClick={() => changeInvoicePage(invoicePage - 1)}>Предыдущие счета</button>
              <span>{invoicePage}</span>
              <button type="button" className="rounded border px-2 py-1" disabled={busy || invoicePage * invoicePageSize >= invoices.total} onClick={() => changeInvoicePage(invoicePage + 1)}>Следующие счета</button>
            </div> : null}
            {invoiceListed && detailError ? <div role="alert" className="space-y-1 text-sm text-rose-700">
              <p>{detailError}</p>
              <button type="button" disabled={busy} className="font-medium underline"
                onClick={() => setInvoiceDetailRetry(value => value + 1)}>Повторить загрузку состава счёта</button>
            </div> : null}
            {invoiceListed && !invoice && !detailError ? <p role="status" className="text-sm">Загружаем состав счёта…</p> : null}
            {invoice && invoiceReady ? <ReconciliationInvoiceDetails key={`${invoice.id}:${reload}`} invoice={invoice}
              taskSearchDisabled={taskActionsDisabled || bulk.busy}
              onSearchTasks={name => {
                const query = name.trim();
                setTaskSearchInput(query);
                searchTasks(query);
                taskSearchField.current?.focus();
              }}
              linkedTasks={<LinkedInvoiceTasks invoiceId={invoice.id} expanded={linkedTasksExpanded}
                onExpandedChange={setLinkedTasksExpanded} position={linkedTaskPosition} onPositionChange={setLinkedTaskPosition}
                onRefresh={() => { setLinkedMatchNames(null); setNamedMatchError(null); }} />} /> : null}
            {invoiceMissing && <p role="status" className="text-sm">Выбранного счёта больше нет на этой странице. Измените отбор или выберите другой счёт.</p>}
          </section>
        </div>
        {tasks && selectedOutsideList.length > 0 && (
          <details className="rounded border p-2 text-sm">
            <summary className="cursor-pointer">
              <span>{taskSearch || onlyNamedMatches ? 'Выбрано вне текущего списка' : 'Выбрано на других страницах'} ({selectedOutsideList.length})</span>
              {canLink && invoiceReady && blockedOutsideList > 0 && <span className="ml-2 text-amber-800">Не подходят к счёту: {blockedOutsideList}</span>}
            </summary>
            <ul className="mt-1 max-h-40 divide-y overflow-y-auto">
              {selectedOutsideList.map(task => (
                <li key={task.id} className="flex items-start justify-between gap-2 py-1">
                  <div>
                    <span>№{task.id} {task.title}</span>
                    {canLink && linkBlocks.has(task.id) && <p className="text-xs text-amber-800">{linkBlocks.get(task.id)}</p>}
                  </div>
                  <button type="button" disabled={taskActionsDisabled} className="shrink-0 underline"
                    aria-label={`Снять отметку с задачи №${task.id}`} onClick={() => unselectTasks([task.id])}>Снять отметку</button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {canLink && exceedsInvoiceLinkLimit && (
          <p className="text-sm text-slate-700">К существующему счёту можно привязать до {invoiceLinkTaskLimit} задач за один раз. Остальные отметки сохранятся для следующей привязки.</p>
        )}
        {selected.length > 0 && !hasCases ? <p className="text-sm text-amber-800">Для работы со счётом у каждой выбранной задачи должно быть указано дело.</p> : null}
        {(canCreate || canEdit) && quickSelectionCount > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-amber-800">
            {canCreate && <p>Задачи, отмеченные по совпадению с существующим счётом, требуют сверки перед выставлением нового.</p>}
            {canEdit && <p>Перед сменой учёта снимите отметки по совпадениям со счётом. Отметки, которые вы поставили вручную, сохранятся.</p>}
            <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
              disabled={taskActionsDisabled || bulk.busy}
              onClick={() => {
                unselectTasks([...quickSelections.current.keys()]);
                setDraftError('');
              }}>
              Снять отметки по совпадениям ({quickSelectionCount})
            </button>
          </div>
        )}
        {canLink && invoiceReady && selected.length > 0 && !selectionToRefresh && (
          <div className="text-sm text-slate-700">
            <p>Для счёта №{invoice.number} по делу и правам подходят {selected.length - linkBlocks.size} из {selected.length} выбранных задач.</p>
            {invoiceCases.size === 0 && <p>В счёте не указано дело. Перед привязкой сверьте работы с описанием и позициями счёта.</p>}
          </div>
        )}
        {canLink && invoiceReady && linkBlocks.size > 0 && (
          <div className="space-y-2 text-sm text-amber-800">
            <details>
              <summary className="cursor-pointer font-medium">Почему выбранные задачи не подходят ({linkBlocks.size})</summary>
              <ul className="ml-5 mt-1 list-disc">
                {[...linkBlockCounts].map(([reason, count]) => <li key={reason}>{`${count} — ${reason}`}</li>)}
              </ul>
            </details>
            <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
              disabled={taskActionsDisabled} onClick={() => unselectTasks([...linkBlocks.keys()])}>
              Снять отметки с неподходящих задач ({linkBlocks.size})
            </button>
          </div>
        )}
        {writeError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
            <p>{writeError}</p>
            {!linkCheckResult?.attempt && <button type="button" disabled={taskActionsDisabled || bulk.busy} onClick={refresh} className="rounded border px-2 py-1">
              Обновить задачи и счёт
            </button>}
          </div>
        ) : bulk.error ? <p role="alert" className="text-sm text-rose-700">{bulk.error}</p> : null}
        {selectionRefreshError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
            <p>{selectionRefreshError}</p>
            <button type="button" disabled={taskActionsDisabled || bulk.busy}
              onClick={refreshTaskList} className="rounded border px-2 py-1">
              Повторить проверку выбранных задач
            </button>
          </div>
        )}
        {removedQuickCount > 0 && <p role="status" className="text-sm text-slate-700">
          {`Сняты быстрые отметки по прежнему счёту: ${removedQuickCount}. Ручные отметки сохранены.`}
        </p>}
        {invoiceReady && invoiceQuickReview?.invoice === invoice && (
          <div role="status" className="text-sm text-slate-700">
            <p>Сняты быстрые отметки, которые больше не удалось подтвердить: {invoiceQuickReview.rows.length}. Изменился состав счёта.</p>
            <RemovedWorkDetails rows={invoiceQuickReview.rows} clientId={clientId} legalEntityId={legalEntityId} />
          </div>
        )}
        {refreshNotice && <div role="status" className="text-sm text-slate-700">{refreshNotice}</div>}
        {draftError && <p role="alert" className="text-sm text-rose-700">{draftError}</p>}
        {linkCheckResult && (
          <section aria-label={linkCheckResult.confirmedAtSave ? 'Итог последней привязки' : 'Итог последней проверки привязки'}
            className="space-y-1 rounded border px-2 py-1.5 text-sm text-slate-700">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium">{linkCheckResult.confirmedAtSave ? 'Итог последней привязки' : 'Итог последней проверки привязки'}</h3>
              {linkCheckResult.attempt ? (
                <button type="button" className="underline" aria-expanded={!linkCheckDetailsCollapsed}
                  onClick={() => setLinkCheckDetailsCollapsed(value => !value)}>
                  {linkCheckDetailsCollapsed ? 'Показать подробности' : 'Свернуть подробности'}
                </button>
              ) : <button type="button" className="underline" onClick={() => setLinkCheckResult(null)}>Скрыть итог</button>}
            </div>
            {linkCheckResult.attempt && linkCheckDetailsCollapsed && (
              <p role="status">По счёту №{linkCheckResult.invoiceNumber} ещё нужно проверить {linkCheckResult.unconfirmedIds.length} задач.</p>
            )}
            <div role="status" hidden={Boolean(linkCheckResult.attempt && linkCheckDetailsCollapsed)} className="space-y-1 break-words">
              {linkCheckResult.confirmedAtSave ? (
                <div>
                  <p>К счёту №{linkCheckResult.invoiceNumber} привязано задач: {linkCheckResult.linkedIds.length}.</p>
                  <p>Задачи: <CheckedTaskLinks ids={linkCheckResult.linkedIds} />.</p>
                </div>
              ) : linkCheckResult.linkedIds.length > 0 && (
                <p>Связь со счётом №{linkCheckResult.invoiceNumber} подтверждена для задач: <CheckedTaskLinks ids={linkCheckResult.linkedIds} />.</p>
              )}
              {linkCheckResult.linkedIds.length > 0 && (
                <ReconciliationInvoiceLink invoiceId={linkCheckResult.invoiceId}>Открыть счёт из итога в новой вкладке</ReconciliationInvoiceLink>
              )}
              {linkCheckResult.remainingIds.length > 0 && (
                <div>
                  <p>Задач без счёта среди проверенных: {linkCheckResult.remainingIds.length}.</p>
                  <p>Остались без счёта: <CheckedTaskLinks ids={linkCheckResult.remainingIds} />.</p>
                </div>
              )}
              {Array.from(linkCheckResult.otherInvoiceTasks, ([id, taskIds]) => (
                <div key={`${reload}:${id}`}>
                  <p>Уже включены в другой счёт задачи: <CheckedTaskLinks ids={taskIds} />.</p>
                  <OtherInvoiceLink invoiceId={id} clientId={clientId} legalEntityId={legalEntityId} />
                </div>
              ))}
              {linkCheckResult.outsideSelectionIds.length > 0 && (
                <p>Задачи без счёта вне проверенного отбора: <CheckedTaskLinks ids={linkCheckResult.outsideSelectionIds} />.</p>
              )}
              {linkCheckResult.changedBilling.length > 0 && (
                <div>
                  <p>Задачи с изменившимся статусом или типом оплаты</p>
                  <ul className="list-disc pl-5">
                    {linkCheckResult.changedBilling.map(({ id, status }) => (
                      <li key={id}><CheckedTaskLinks ids={[id]} /> · {changedBillingLabels[status]}</li>
                    ))}
                  </ul>
                </div>
              )}
              {linkCheckResult.unconfirmedIds.length > 0 && (
                <p>Нужно проверить отдельно задачи: {linkCheckResult.unconfirmedIds.map(id => `№${id}`).join(', ')}.</p>
              )}
              {linkCheckResult.unavailableIds.length > 0 && (
                <p>Недоступны в сверке этого контрагента: {linkCheckResult.unavailableIds.map(id => `№${id}`).join(', ')}. Их связь со счётом не подтверждена.</p>
              )}
            </div>
            {linkCheckResult.attempt && (
              <>
                <p>Завершите проверку предыдущей привязки, чтобы привязать задачи к счёту, подготовить новый счёт или изменить учёт. При повторе сверим все задачи из этой попытки.</p>
                <button type="button" className="font-medium underline disabled:opacity-50"
                  disabled={taskActionsDisabled || bulk.busy}
                  onClick={refresh}>Повторить проверку привязки</button>
              </>
            )}
          </section>
        )}
        {selectionToRefresh && <p role="status" className="text-sm text-slate-700">Обновляем выбранные задачи…</p>}
        {result && <section aria-label="Последняя смена учёта" className="space-y-1 text-sm">
          <h3 className="font-medium">Последняя смена учёта</h3>
          <p role="status" className={result.unresolved.length ? 'text-amber-800' : 'text-emerald-800'}>{result.summary}</p>
          {invoicedResultIds.length > 0 && (
            <BillingInvoiceReview key={`${result.sequence}:${reload}`} ids={invoicedResultIds} readVisibleTasks={readVisibleTaskBatch}
              clientId={clientId} legalEntityId={legalEntityId} />
          )}
          {result.unresolved.length > 0 && <details className="rounded border px-2 py-1">
            <summary className="cursor-pointer">{result.unresolved.some(item => item.reason === null)
              ? 'Задачи, которые требуют проверки' : 'Причины пропуска и конфликтов'} ({result.unresolved.length})</summary>
            {resultReasonCounts.size > 1 && (
              <label className="mt-2 flex flex-wrap items-center gap-2">
                Показать причину
                <select className="min-w-0 max-w-full rounded border px-2 py-1" value={resultReason}
                  onChange={event => setResultReason(event.target.value)}>
                  <option value="">Все причины ({result.unresolved.length})</option>
                  {[...resultReasonCounts].map(([reason, count]) => (
                    <option key={reason ?? 'unconfirmed'} value={reason ?? 'unconfirmed'}>
                      {reason ? BILLING_REASONS[reason] : 'Результат не подтверждён.'} ({count})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto text-slate-700">
              {result.unresolved.filter(({ reason }) => !resultReason || resultReason === (reason ?? 'unconfirmed')).map(({ id, reason }) => (
                <li key={id}>
                  Задача №{id}. {reason ? BILLING_REASONS[reason] : 'Результат не подтверждён. Обновите сведения перед повтором.'}
                  {reason && reason !== 'notAvailable' && (
                    <a href={`/tasks/${id}`} target="_blank" rel="noopener noreferrer"
                      aria-label={`Открыть задачу №${id} в новой вкладке`}
                      className="ml-2 inline-block font-medium text-blue-700 underline">
                      Открыть задачу
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </details>}
        </section>}
        {quickSelectionNeedsInvoice && (
          <p role="status" className="text-sm text-slate-700">Для действий с быстрыми отметками дождитесь загрузки счёта или снимите эти отметки.</p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
          <span className="mr-auto">Выбрано задач: {selected.length}</span>
          {selected.length > 0 && <button type="button" disabled={taskActionsDisabled || bulk.busy} className="rounded border px-3 py-1.5"
            onClick={() => unselectTasks([...selection.keys()])}>Снять все отметки</button>}
          {canLink ? <button type="button" className="rounded bg-emerald-700 px-3 py-1.5 text-white disabled:opacity-50"
            disabled={billingActionsDisabled || bulk.busy || !canLinkSelection} onClick={() => void linkSelected()}>
            {exceedsInvoiceLinkLimit ? `Привязать первые ${invoiceLinkTaskLimit} задач` : 'Привязать к счёту'}
          </button> : null}
          {canCreate ? <button type="button" className="rounded bg-blue-700 px-3 py-1.5 text-white disabled:opacity-50"
            disabled={billingActionsDisabled || bulk.busy || !tasks || !hasCases}
            onClick={() => void prepareDraft()}>{draftCheck.current ? 'Проверяем задачи для счёта…' : 'Подготовить новый счёт'}</button> : null}
          {canEdit && bulk.hasDraft && selected.length > 0 ? <button type="button" className="rounded border px-3 py-1.5 disabled:opacity-50"
            disabled={bulkBillingDisabled || bulk.busy || !allEditable} onClick={() => void bulk.replace()}>
            Начать смену учёта для отмеченных
          </button> : null}
          {canEdit ? <button type="button" className="rounded border px-3 py-1.5 disabled:opacity-50"
            disabled={bulkBillingDisabled || bulk.busy || (!bulk.hasDraft && !allEditable)} onClick={bulk.begin}>
            {bulk.hasDraft ? 'Продолжить смену учёта' : 'Отметить как внутренние'}
          </button> : null}
        </div>
      </div>
    </div>
    {bulk.dialog}
  </>;
}
