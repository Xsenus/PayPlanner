import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiService, type ContractTaskBillingMode } from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { type TaskBillingBulkItemResult, type TaskBillingBulkResult, type TaskJournalItem } from '../../utils/taskJournalStore';
import { TaskBulkBillingDialog } from './TaskBulkBillingDialog';
import { BILLING_PREVIEW_GROUPS, billingPayload, checkedBillingResult, freezeBillingSelection, getBillingPreviewReason, groupBillingPreview, type BillingSnapshot, type BillingTarget } from './taskBulkBilling';

type Params = {
  tasks: TaskJournalItem[];
  scopeKey: string;
  scopeLabel: string;
  identityKey: string;
  canEdit: boolean;
  loading?: boolean;
  keepUnresolvedOnClose?: boolean;
  internalOnly?: boolean;
  canRetryTask?: (task: TaskJournalItem) => boolean;
  onReconcileContract?: (task: TaskJournalItem) => boolean;
  onApplied: (result: TaskBillingBulkResult) => void;
  onResult?: (items: TaskBillingBulkItemResult[], latestItems: TaskBillingBulkItemResult[], taskIds: number[]) => void;
};

type ActiveSnapshot = BillingSnapshot & {
  identityKey: string;
  operationId: number;
  originalTasks?: TaskJournalItem[];
};
type ContractPolicy = { operationId: number; authorityRevision: number; status: 'loading' | 'ready' | 'failed'; mode: ContractTaskBillingMode; error: string };
const retryReadBatchSize = 25;
const hasBillingContract = (task: TaskJournalItem) => task.billingContractId != null || Boolean(task.billingMode);

/** The controller survives hiding its dialog and changing the visible page. No financial draft is persisted to storage. */
export function useTaskBulkBilling(params: Params) {
  const { confirm } = useDialog();
  const [snapshot, setSnapshot] = useState<ActiveSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<BillingTarget>('internal');
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [allowContracts, setAllowContracts] = useState(false);
  const [onlyNonContractRetry, setOnlyNonContractRetry] = useState(false);
  const [policy, setPolicy] = useState<ContractPolicy | null>(null);
  const [outcomes, setOutcomes] = useState<TaskBillingBulkItemResult[]>([]);
  const [needsRefresh, setRefreshRequired] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [freshRetry, setFreshRetry] = useState<{ ids: number[]; revision: number } | null>(null);
  const [excludedRetryIds, setExcludedRetryIds] = useState<ReadonlySet<number>>(() => new Set());
  const [readErrors, setReadErrors] = useState<Record<number, string>>({});
  const mounted = useRef(false);
  const saving = useRef(false);
  const pendingConfirmation = useRef<AbortController | null>(null);
  const pendingRefresh = useRef<AbortController | null>(null);
  const live = useRef(params);
  live.current = params;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const operationId = useRef(0);
  const policyRequest = useRef<AbortController | null>(null);
  const authority = JSON.stringify([params.identityKey, params.scopeKey, params.canEdit, Boolean(params.internalOnly)]);
  const authorityRef = useRef({ key: authority, revision: 0 });
  if (authorityRef.current.key !== authority) authorityRef.current = { key: authority, revision: authorityRef.current.revision + 1 };
  useLayoutEffect(() => () => {
    pendingConfirmation.current?.abort();
    pendingRefresh.current?.abort();
    policyRequest.current?.abort();
  }, [authority]);
  const loadPolicy = useCallback(async (owner: ActiveSnapshot): Promise<ContractPolicy | null> => {
    policyRequest.current?.abort();
    const request = new AbortController();
    policyRequest.current = request;
    const revision = authorityRef.current.revision;
    const isCurrent = () => mounted.current && !request.signal.aborted && revision === authorityRef.current.revision
      && snapshotRef.current?.operationId === owner.operationId && live.current.identityKey === owner.identityKey
      && live.current.scopeKey === owner.scopeKey && live.current.canEdit;
    const pending: ContractPolicy = { operationId: owner.operationId, authorityRevision: revision, status: 'loading', mode: 'retainContractTasks', error: '' };
    setPolicy(pending);
    try {
      const settings = await apiService.getTaskJournalSettings({ fresh: true, signal: request.signal });
      if (!isCurrent()) return null;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Не удалось подтвердить настройку учёта договорных задач.');
      const ready: ContractPolicy = { ...pending, status: 'ready', mode: settings.contractTaskBillingMode === 'allowFutureClassification'
        ? 'allowFutureClassification' : 'retainContractTasks' };
      setPolicy(ready); return ready;
    } catch (reason) {
      if (isCurrent()) {
        const failed: ContractPolicy = { ...pending, status: 'failed', error: extractDisplayErrorMessage(reason, 'Не удалось проверить настройку учёта договорных задач. Повторите проверку перед отправкой.') };
        setPolicy(failed);
      }
      return null;
    }
  }, []);
  useEffect(() => {
    const owner = snapshotRef.current;
    if (open && owner && params.canEdit && params.identityKey === owner.identityKey && params.scopeKey === owner.scopeKey) void loadPolicy(owner);
    return () => policyRequest.current?.abort();
  }, [open, snapshot?.operationId, params.identityKey, params.scopeKey, params.canEdit, authority, loadPolicy]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!busy) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [busy]);
  useEffect(() => {
    if (!open) return;
    // Also contain Escape from the provider's portalled confirmation before it reaches page/window shortcuts.
    const guard = (event: KeyboardEvent) => { if (event.key === 'Escape') event.stopPropagation(); };
    document.addEventListener('keydown', guard);
    return () => document.removeEventListener('keydown', guard);
  }, [open]);

  const settled = new Set(outcomes.filter((item) => item.outcome === 'updated' || item.outcome === 'unchanged').map((item) => item.id));
  const remaining = snapshot?.tasks.filter((task) => !settled.has(task.id)) ?? [];
  const retryAccessChanged = freshRetry !== null && freshRetry.revision !== authorityRef.current.revision;
  const refreshRequired = needsRefresh || retryAccessChanged;
  const retryIds = freshRetry && !retryAccessChanged ? new Set(freshRetry.ids) : null;
  const retryable = retryIds === null ? remaining : remaining.filter(task => retryIds.has(task.id) && task.billingInvoiceId == null);
  const retryableIds = new Set(retryable.map(task => task.id));
  const candidates = retryable.filter(task => !excludedRetryIds.has(task.id));
  // A row may legitimately disappear from the filtered page during realtime. Its membership is not an authority check.
  const currentOrigin = () => Boolean(snapshot && mounted.current && live.current.identityKey === snapshot.identityKey
    && live.current.scopeKey === snapshot.scopeKey && live.current.canEdit);
  const currentScope = () => currentOrigin() && !live.current.loading;
  const begin = () => {
    if (saving.current || !params.canEdit || params.loading) return;
    if (snapshot) { if (!open) { setPolicy(null); setOpen(true); } return; }
    try {
      setSnapshot({ ...freezeBillingSelection(params.tasks, params.scopeKey, params.scopeLabel), identityKey: params.identityKey, operationId: ++operationId.current });
      setAllowContracts(false);
      setOnlyNonContractRetry(false);
      setTarget('internal'); setIncludeCompleted(false); setOutcomes([]); setAttempted(false);
      setRefreshRequired(false); setFreshRetry(null); setExcludedRetryIds(new Set()); setReadErrors({});
      setOpen(true); setError('');
    } catch (reason) { setError(extractDisplayErrorMessage(reason, 'Не удалось зафиксировать выбор.')); }
  };
  const replace = async () => {
    if (saving.current || !snapshot || !params.canEdit || params.loading) return;
    saving.current = true; setBusy(true);
    const confirmation = new AbortController();
    pendingConfirmation.current = confirmation;
    const initial = live.current; const revision = authorityRef.current.revision;
    try {
      const next = freezeBillingSelection(initial.tasks, initial.scopeKey, initial.scopeLabel);
      if (!await confirm({
        signal: confirmation.signal,
        title: 'Заменить зафиксированный выбор?',
        description: params.internalOnly
          ? 'Откроется новая операция для отмеченных в сверке задач. Предыдущий набор будет закрыт. Уже внесённые изменения останутся в задачах.'
          : 'Будет создана новая операция только для текущего выбора на странице. Прежний итог больше не показывается.',
        confirmLabel: 'Заменить выбор',
      })) return;
      const selectionKey = (tasks: TaskJournalItem[]) => JSON.stringify(tasks.map((task) => [task.id, task.updatedAt ?? null]));
      if (!mounted.current || revision !== authorityRef.current.revision || live.current.identityKey !== initial.identityKey || live.current.scopeKey !== initial.scopeKey
        || selectionKey(live.current.tasks) !== selectionKey(initial.tasks) || !live.current.canEdit || live.current.loading) return;
      setSnapshot({ ...next, identityKey: initial.identityKey, operationId: ++operationId.current }); setAllowContracts(false); setOutcomes([]); setRefreshRequired(false);
      setOnlyNonContractRetry(false);
      if (params.internalOnly) setIncludeCompleted(false);
      setAttempted(false); setError('');
      setFreshRetry(null); setExcludedRetryIds(new Set()); setReadErrors({}); setOpen(true);
    } catch (reason) { if (mounted.current) setError(extractDisplayErrorMessage(reason, 'Не удалось заменить выбор.')); }
    finally { pendingConfirmation.current = null; saving.current = false; if (mounted.current) setBusy(false); }
  };
  const narrowSelection = (ids: number[]) => {
    if (saving.current || !snapshot || attempted || refreshRequired || !currentScope()) return;
    const selected = new Set(ids);
    const tasks = snapshot.tasks.filter(task => selected.has(task.id));
    if (!tasks.length || tasks.length !== selected.size || tasks.length === snapshot.tasks.length) return;
    setSnapshot({ ...snapshot, tasks, originalTasks: snapshot.originalTasks ?? snapshot.tasks });
    setError('');
  };
  const restoreSelection = () => {
    if (saving.current || !snapshot?.originalTasks || attempted || refreshRequired || !currentScope()) return;
    setSnapshot({ ...snapshot, tasks: snapshot.originalTasks, originalTasks: undefined });
    setError('');
  };
  const includeCompletedAndContractTasks = () => {
    if (saving.current || attempted || refreshRequired || !currentScope() || !policyReady || policy?.mode !== 'allowFutureClassification') return;
    setIncludeCompleted(true);
    setAllowContracts(true);
  };
  const apply = async () => {
    if (saving.current || !snapshot || !candidates.length || refreshRequired || !currentScope() || !policyReady
      || (allowContracts && policy?.mode !== 'allowFutureClassification')) return;
    saving.current = true; setBusy(true); setError('');
    const confirmation = new AbortController();
    pendingConfirmation.current = confirmation;
    const fixed = candidates.map((task) => ({ ...task }));
    const fixedIds = fixed.map(task => task.id);
    const owner = snapshot; const revision = authorityRef.current.revision;
    const internalOnly = Boolean(params.internalOnly);
    const fixedTarget = internalOnly ? 'internal' : target;
    const fixedCompleted = includeCompleted; const fixedAllowContracts = allowContracts;
    const completedNote = fixedCompleted ? 'Завершённые задачи включены.' : 'Завершённые задачи будут пропущены.';
    const contractNote = fixedAllowContracts
      ? 'У договорных задач меняется только дальнейший учёт, договор, его сумма и способ расчёта сохраняются. Задачи по фиксированной сумме не включаются в отдельный счёт.'
      : 'Договорные задачи будут пропущены.';
    const preview = groupBillingPreview(fixed, fixedTarget, fixedCompleted, fixedAllowContracts ? policy!.mode : 'retainContractTasks');
    const previewText = BILLING_PREVIEW_GROUPS.filter(([key]) => key !== 'unchanged' || preview.unchanged.length > 0)
      .map(([key, label]) => `${label}: ${preview[key].length}.`).join(' ');
    const deferredCount = remaining.length - fixed.length;
    const description = [
      `Новый тип учёта: ${fixedTarget === 'billable' ? 'платная' : 'неоплачиваемая / внутренняя'}.`,
      previewText,
      deferredCount > 0 ? `Останутся на проверку: ${deferredCount}.` : '',
      fixed.some(task => task.status === 'done') ? completedNote : '',
      fixedAllowContracts || fixed.some(task => task.billingContractId != null || task.billingMode) ? contractNote : '',
      'Сервер проверит права, версии задач, счета и выплаты перед сохранением.',
    ].filter(Boolean).join(' ');
    let awaitingResult = false;
    try {
      if (!await confirm({
        signal: confirmation.signal,
        title: internalOnly ? `Отметить выбранные задачи как внутренние (${fixed.length})?` : `Изменить учёт выбранных задач (${fixed.length})?`,
        description,
        content: <ul aria-label="Задачи в запросе смены учёта" tabIndex={0}
          className="max-h-40 list-disc space-y-1 overflow-auto rounded border border-slate-200 py-2 pl-7 pr-2 text-sm text-slate-700">
          {fixed.map(task => <li key={task.id} className="break-words">№{task.id} {task.title}</li>)}
        </ul>,
        confirmLabel: internalOnly ? 'Отметить как внутренние' : 'Изменить учёт',
      })) return;
      pendingConfirmation.current = null;
      if (!currentScope() || revision !== authorityRef.current.revision) return;
      // Recheck after confirmation: the administrator can revoke the policy while the question is open.
      const freshPolicy = await loadPolicy(owner);
      if (!freshPolicy || !currentScope() || revision !== authorityRef.current.revision) return;
      if (fixedAllowContracts && freshPolicy.mode !== 'allowFutureClassification') {
        setError('Включение договорных задач отключено в настройках. Запрос не отправлен; выбор и параметры сохранены.'); return;
      }
      setAttempted(true);
      if (owner.originalTasks) setSnapshot({ ...owner, originalTasks: undefined });
      const payload = billingPayload(fixed, fixedTarget, fixedCompleted, fixedAllowContracts);
      awaitingResult = true;
      const result = checkedBillingResult(await apiService.bulkUpdateTaskJournalItems(payload), fixedIds);
      awaitingResult = false;
      if (!mounted.current) return;
      const merged = new Map(outcomes.map((item) => [item.id, item]));
      result.items.forEach((item) => merged.set(item.id, item));
      const confirmed = [...merged.values()];
      const unresolved = owner.tasks.filter(task => {
        const outcome = merged.get(task.id)?.outcome;
        return outcome !== 'updated' && outcome !== 'unchanged';
      });
      const onlyDeferredContracts = onlyNonContractRetry && unresolved.length > 0
        && unresolved.every(task => hasBillingContract(task) && !readErrors[task.id]);
      const confirmedInvoiceIds = unresolved.filter(task => retryIds?.has(task.id) && task.billingInvoiceId != null).map(task => task.id);
      const needsRetryRefresh = unresolved.length > 0 && !onlyDeferredContracts && confirmedInvoiceIds.length !== unresolved.length;
      setOutcomes(confirmed);
      setFreshRetry(!needsRetryRefresh && unresolved.length > 0 ? { ids: confirmedInvoiceIds, revision } : null);
      setRefreshRequired(needsRetryRefresh);
      // Refresh only the originating visible scope. The frozen result remains available after navigation.
      if (currentOrigin() && revision === authorityRef.current.revision) {
        live.current.onResult?.(confirmed, result.items, owner.tasks.map(task => task.id));
        if (result.updated > 0 || result.unchanged > 0) live.current.onApplied(result);
      }
    } catch (reason) {
      if (mounted.current) {
        const rolledBack = isHttpErrorStatus(reason, 409);
        if (awaitingResult && !rolledBack) {
          // A missing response says nothing about submitted rows. Keep only the outcomes
          // of tasks outside this request until a fresh read confirms their current state.
          const sentIds = new Set(fixedIds);
          const stillConfirmed = outcomes.filter(item => !sentIds.has(item.id));
          setOutcomes(stillConfirmed);
          if (currentOrigin() && revision === authorityRef.current.revision) {
            live.current.onResult?.(stillConfirmed, [], owner.tasks.map(task => task.id));
          }
        }
        setRefreshRequired(true);
        setError(rolledBack
          ? `${extractDisplayErrorMessage(reason, 'Операция отменена из-за конфликта.')} Весь запрос отменён; обновите сведения и подтвердите заново.`
          : `${extractDisplayErrorMessage(reason, 'Не удалось подтвердить результат операции.')} Выбор и параметры сохранены. Перед повтором обновите сведения.`);
      }
    } finally { pendingConfirmation.current = null; saving.current = false; if (mounted.current) setBusy(false); }
  };
  const refresh = async (skipContractTasks = onlyNonContractRetry) => {
    if (saving.current || !remaining.length || !currentScope()) return;
    saving.current = true; setBusy(true); setError('');
    setRefreshRequired(true);
    setFreshRetry(null);
    const request = new AbortController();
    pendingRefresh.current = request;
    const owner = snapshot!; const revision = authorityRef.current.revision;
    const isCurrent = () => !request.signal.aborted && currentScope() && revision === authorityRef.current.revision;
    const ids = remaining.map((task) => task.id);
    const fetched = new Map<number, TaskJournalItem>();
    const failures: Record<number, string> = {};
    try {
      const freshPolicy = await loadPolicy(owner);
      if (!freshPolicy || !isCurrent()) return;
      const includeContracts = allowContracts && !skipContractTasks;
      if (includeContracts && freshPolicy.mode !== 'allowFutureClassification') {
        setError('Включение договорных задач отключено в настройках. Повтор не отправлен; параметры сохранены.'); return;
      }
      for (let start = 0; start < ids.length; start += retryReadBatchSize) {
        if (!isCurrent()) return;
        const taskIds = ids.slice(start, start + retryReadBatchSize);
        const requested = new Set(taskIds);
        try {
          let items: TaskJournalItem[];
          if (taskIds.length === 1) {
            items = [await apiService.getTaskJournalItem(taskIds[0], { cache: 'no-store', signal: request.signal })];
          } else {
            const page = await apiService.getTaskJournalItems({ taskIds, status: 'all', page: 1, pageSize: taskIds.length }, { signal: request.signal });
            if (!Array.isArray(page?.items) || page.total !== page.items.length || page.page !== 1 || page.pageSize !== taskIds.length) {
              throw new Error('Не удалось подтвердить свежие сведения выбранных задач.');
            }
            items = page.items;
          }
          if (!isCurrent()) return;
          if (!items.every(task => task && requested.delete(task.id))) {
            throw new Error('Не удалось подтвердить свежие сведения выбранных задач.');
          }
          for (const task of items) {
            if (live.current.canRetryTask && !live.current.canRetryTask(task)) {
              failures[task.id] = 'Задача больше не относится к этому клиенту или недоступна для редактирования. В повтор не включена.';
              continue;
            }
            fetched.set(task.id, task);
          }
          for (const id of requested) failures[id] = 'Задача недоступна для свежего чтения; в повтор не включена.';
        } catch (reason) {
          if (!isCurrent()) return;
          const unavailable = isHttpErrorStatus(reason, 403) || isHttpErrorStatus(reason, 404);
          for (const id of taskIds) failures[id] = unavailable ? 'Задача недоступна для свежего чтения; в повтор не включена.' : 'Не удалось обновить сведения; в повтор не включена.';
          if (!unavailable || taskIds.length > 1) break;
        }
      }
      if (!isCurrent()) return;
      ids.forEach((id) => { if (!fetched.has(id) && !failures[id]) failures[id] = 'Свежие сведения не получены; в повтор не включена.'; });
      setSnapshot((previous) => previous ? { ...previous, tasks: previous.tasks.map((task) => fetched.get(task.id) ? { ...fetched.get(task.id)!, updatedAt: fetched.get(task.id)!.updatedAt ?? null } : task) } : previous);
      const desiredType = params.internalOnly ? 'internal' : target;
      const contractMode = includeContracts ? freshPolicy.mode : 'retainContractTasks';
      const alreadyMatched = new Map<number, TaskBillingBulkItemResult>();
      if (attempted) {
        for (const task of fetched.values()) {
          if (task.clientBillingClassification === desiredType
            && getBillingPreviewReason(task, desiredType, includeCompleted, contractMode) === null) {
            alreadyMatched.set(task.id, { id: task.id, outcome: 'unchanged', reason: null, updatedAt: task.updatedAt ?? null });
          }
        }
      }
      const retryTaskIds = [...fetched.values()].filter(task => !alreadyMatched.has(task.id)
        && (!skipContractTasks || task.billingInvoiceId != null || !hasBillingContract(task))).map(task => task.id);
      setFreshRetry({ ids: retryTaskIds, revision });
      setReadErrors(failures);
      setRefreshRequired(retryTaskIds.length === 0 && Object.keys(failures).length > 0);
      if (Object.keys(failures).length) setError(`Обновлены сведения ${fetched.size} из ${ids.length} оставшихся задач. В повтор войдут только успешно прочитанные строки, для которых ещё нужна смена учёта. Остальные сохранены в списке.`);
      if (alreadyMatched.size > 0) {
        const confirmed = new Map(outcomes.map(item => [item.id, item]));
        for (const item of alreadyMatched.values()) confirmed.set(item.id, item);
        const items = [...alreadyMatched.values()];
        setOutcomes([...confirmed.values()]);
        live.current.onResult?.([...confirmed.values()], items, owner.tasks.map(task => task.id));
        live.current.onApplied({ requested: items.length, updated: 0, unchanged: items.length, skipped: 0, conflicted: 0, items });
      }
    } catch (reason) {
      if (isCurrent()) setError(`${extractDisplayErrorMessage(reason, 'Не удалось обновить выбранные задачи.')} Повтор не отправлен; набор сохранён.`);
    } finally { pendingRefresh.current = null; saving.current = false; if (mounted.current) setBusy(false); }
  };

  const policyReady = policy?.status === 'ready' && policy.operationId === snapshot?.operationId
    && policy.authorityRevision === authorityRef.current.revision;
  const visibleIdentity = !snapshot || (snapshot.identityKey === params.identityKey && params.canEdit);
  return {
    begin, replace, busy, hasDraft: Boolean(snapshot),
    dialog: snapshot && open ? <TaskBulkBillingDialog key={snapshot.operationId}
      snapshot={visibleIdentity ? snapshot : null} outcomes={visibleIdentity ? outcomes : []} target={target} includeCompleted={includeCompleted}
      internalOnly={params.internalOnly}
      policyReady={policyReady} policyLoading={policy?.status === 'loading'} policyError={policy?.error ?? ''}
      contractMode={policyReady ? policy!.mode : 'retainContractTasks'} allowContracts={allowContracts} onAllowContracts={setAllowContracts}
      onPolicyRetry={() => { if (!saving.current && snapshot && currentScope()) void loadPolicy(snapshot); }}
      busy={busy} attempted={attempted} error={visibleIdentity ? error : snapshot.identityKey !== params.identityKey
        ? 'Сотрудник изменился. Исходный набор недоступен в этой сессии.' : 'Право редактирования отозвано. Исходный набор сохранён, отправка заблокирована.'}
      scopeCurrent={currentScope()} refreshRequired={refreshRequired} remaining={remaining.length} candidateIds={new Set(candidates.map(task => task.id))} refreshedTaskIds={retryIds} readErrors={retryAccessChanged ? {} : readErrors}
      deferredContracts={onlyNonContractRetry && retryIds ? remaining.filter(task =>
        hasBillingContract(task) && !readErrors[task.id]).length : 0}
      onContinueWithoutContracts={attempted && allowContracts && policyReady && policy?.mode === 'retainContractTasks' ? () => {
        if (saving.current || !currentScope() || !remaining.length) return;
        setAllowContracts(false);
        setOnlyNonContractRetry(true);
        void refresh(true);
      } : undefined}
      excludedRetryIds={excludedRetryIds} onRetrySelection={(ids, selected) => {
        if (saving.current || !currentScope() || refreshRequired || !retryIds
          || ids.some(id => !retryableIds.has(id) || readErrors[id])) return;
        setExcludedRetryIds(previous => {
          const next = new Set(previous);
          for (const id of ids) {
            if (selected) next.delete(id);
            else next.add(id);
          }
          return next;
        });
      }}
      onNarrowRetry={(ids) => {
        if (saving.current || !currentScope() || refreshRequired || !retryIds) return;
        const selected = new Set(ids);
        if (!selected.size || selected.size >= candidates.length
          || ids.some(id => !retryableIds.has(id) || excludedRetryIds.has(id))) return;
        setExcludedRetryIds(previous => {
          const next = new Set(previous);
          for (const task of candidates) {
            if (!selected.has(task.id)) next.add(task.id);
          }
          return next;
        });
      }}
      canReplace={params.canEdit && !params.loading && params.tasks.length > 0}
      onTarget={setTarget} onIncludeCompleted={setIncludeCompleted} onApply={() => void apply()} onRefresh={() => void refresh()}
      onIncludeCompletedAndContractTasks={includeCompletedAndContractTasks}
      onReconcileContract={params.onReconcileContract ? task => {
        if (saving.current || !currentScope() || !live.current.onReconcileContract?.(task)) return;
        // Reconciliation may change billing links before this draft is reopened.
        setRefreshRequired(true);
        setFreshRetry(null);
        policyRequest.current?.abort();
        setPolicy(null);
        setOpen(false);
      } : undefined}
      onReplace={() => void replace()} onNarrowSelection={narrowSelection}
      originalSelectionSize={snapshot.originalTasks?.length} onRestoreSelection={restoreSelection} onClose={() => {
        if (saving.current) return;
        policyRequest.current?.abort(); setPolicy(null); setOpen(false);
        if (!params.keepUnresolvedOnClose) return;
        if (!attempted || remaining.length === 0) {
          setSnapshot(null);
          return;
        }
        setRefreshRequired(true);
        setFreshRetry(null);
      }} /> : null,
    error: (!snapshot || (params.internalOnly && !open)) && visibleIdentity ? error : '',
  };
}
