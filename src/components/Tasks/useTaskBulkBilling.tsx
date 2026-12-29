import { useCallback, useEffect, useRef, useState } from 'react';
import { apiService, type ContractTaskBillingMode } from '../../services/api';
import { useDialog } from '../../hooks/useDialog';
import { extractDisplayErrorMessage, isHttpErrorStatus } from '../../utils/errorUtils';
import { type TaskBillingBulkItemResult, type TaskBillingBulkPreview, type TaskBillingBulkReason, type TaskBillingBulkResult, type TaskJournalItem } from '../../utils/taskJournalStore';
import { TaskBulkBillingDialog } from './TaskBulkBillingDialog';
import { billingPayload, checkedBillingPreview, checkedBillingResult, freezeBillingSelection, getBillingPreviewReason, hasTaskBillingContract, type BillingSnapshot, type BillingTarget } from './taskBulkBilling';

type Params = {
  tasks: TaskJournalItem[];
  scopeKey: string;
  scopeLabel: string;
  identityKey: string;
  canEdit: boolean;
  isAdmin?: boolean;
  invoiceAccessKey?: string | null;
  loading?: boolean;
  resetOnClose?: boolean;
  requirePreview?: boolean;
  includeCompletedByDefault?: boolean;
  onReconcile?: (task: TaskJournalItem) => void;
  onReviewInvoice?: (task: TaskJournalItem, resume: () => void) => boolean;
  onApplied: (result: TaskBillingBulkResult) => void;
};

type ActiveSnapshot = BillingSnapshot & { identityKey: string; operationId: number; single: boolean };
type ContractPolicy = { operationId: number; authorityRevision: number; status: 'loading' | 'ready' | 'failed'; mode: ContractTaskBillingMode; error: string };
type FreshRead = { ids: number[]; authorityRevision: number };
type Inspection = { operationId: number; authorityRevision: number; result: TaskBillingBulkPreview | null; error: string };
type RetryChange = 'includeContracts' | 'includeCompleted' | 'includeBoth' | 'excludeContracts';

/** The controller survives hiding its dialog and changing the visible page. No financial draft is persisted to storage. */
export function useTaskBulkBilling(params: Params) {
  const { confirm } = useDialog();
  const [snapshot, setSnapshot] = useState<ActiveSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<BillingTarget>('internal');
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [allowContracts, setAllowContracts] = useState(false);
  const [covered, setCovered] = useState(false);
  const [reviewRevision, setReviewRevision] = useState<number | null>(null);
  const [billingReason, setBillingReason] = useState('');
  const [policy, setPolicy] = useState<ContractPolicy | null>(null);
  const [outcomes, setOutcomes] = useState<TaskBillingBulkItemResult[]>([]);
  const [needsRefresh, setRefreshRequired] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [freshRead, setFreshRead] = useState<FreshRead | null>(null);
  const [readErrors, setReadErrors] = useState<Record<number, string>>({});
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const inspectionRequest = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const saving = useRef(false);
  const live = useRef(params);
  live.current = params;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const operationId = useRef(0);
  const policyRequest = useRef(0);
  const authority = JSON.stringify([params.identityKey, params.scopeKey, params.canEdit, params.isAdmin]);
  const authorityRef = useRef({ key: authority, revision: 0 });
  if (authorityRef.current.key !== authority) authorityRef.current = { key: authority, revision: authorityRef.current.revision + 1 };
  const loadPolicy = useCallback(async (owner: ActiveSnapshot): Promise<ContractPolicy | null> => {
    const request = ++policyRequest.current;
    const revision = authorityRef.current.revision;
    const isCurrent = () => mounted.current && request === policyRequest.current && revision === authorityRef.current.revision
      && snapshotRef.current?.operationId === owner.operationId && live.current.identityKey === owner.identityKey
      && live.current.scopeKey === owner.scopeKey && live.current.canEdit;
    const pending: ContractPolicy = { operationId: owner.operationId, authorityRevision: revision, status: 'loading', mode: 'retainContractTasks', error: '' };
    setPolicy(pending);
    try {
      const settings = await apiService.getTaskJournalSettings();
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
    return () => { policyRequest.current += 1; inspectionRequest.current?.abort(); };
  }, [open, snapshot?.operationId, params.identityKey, params.scopeKey, params.canEdit, loadPolicy]);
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

  const lastResult = new Map(outcomes.map((item) => [item.id, item]));
  const settled = new Set(outcomes.filter((item) => item.outcome === 'updated' || item.outcome === 'unchanged').map((item) => item.id));
  const remaining = snapshot?.tasks.filter((task) => !settled.has(task.id)) ?? [];
  const freshReadExpired = freshRead !== null && freshRead.authorityRevision !== authorityRef.current.revision;
  const refreshRequired = needsRefresh || freshReadExpired;
  const retryIds = freshRead && !freshReadExpired ? new Set(freshRead.ids) : null;
  const policyReady = policy?.status === 'ready' && policy.operationId === snapshot?.operationId
    && policy.authorityRevision === authorityRef.current.revision;
  const contractMode = policyReady ? policy.mode : 'retainContractTasks';
  const retryBlocks = new Map<number, TaskBillingBulkReason>();
  for (const task of remaining) {
    if (!retryIds?.has(task.id)) continue;
    const previous = lastResult.get(task.id)?.reason;
    // Read access does not disprove a denial of edit access or a payout found in financial history.
    const reason = previous === 'forbidden' || previous === 'paid' || previous === 'contractorPaymentProtected'
      ? previous
      : getBillingPreviewReason(task, target, includeCompleted, allowContracts ? contractMode : 'retainContractTasks');
    if (reason) retryBlocks.set(task.id, reason);
  }
  const candidates = retryIds === null ? remaining : remaining.filter((task) => retryIds.has(task.id) && !retryBlocks.has(task.id));
  const confirmedInvoiceCount = retryIds ? remaining.filter((task) => retryIds.has(task.id) && task.billingInvoiceId != null).length : 0;
  const hasSkippedReason = (reason: TaskBillingBulkReason) => remaining.some((task) =>
    (retryIds?.has(task.id) ? retryBlocks.get(task.id) : lastResult.get(task.id)?.reason) === reason);
  const canIncludeContractsInRetry = policyReady && contractMode === 'allowFutureClassification' && !allowContracts && hasSkippedReason('contractual');
  const canIncludeCompletedInRetry = policyReady && (!allowContracts || contractMode === 'allowFutureClassification')
    && !includeCompleted && hasSkippedReason('completedExcluded');
  const canIncludeBoth = policyReady && contractMode === 'allowFutureClassification' && !allowContracts && !includeCompleted
    && remaining.some((task) => {
      const reason = lastResult.get(task.id)?.reason;
      return task.status === 'done' && task.billingContractId != null && reason !== 'forbidden'
        && reason !== 'paid' && reason !== 'contractorPaymentProtected'
        && getBillingPreviewReason(task, target, true, contractMode) === null;
    });
  const canContinueWithoutContracts = policyReady && contractMode === 'retainContractTasks' && allowContracts && attempted;
  // A row may legitimately disappear from the filtered page during realtime. Its membership is not an authority check.
  const currentOrigin = () => Boolean(snapshot && mounted.current && live.current.identityKey === snapshot.identityKey
    && live.current.scopeKey === snapshot.scopeKey && live.current.canEdit);
  const currentScope = () => currentOrigin() && !live.current.loading;
  const currentInspection = inspection?.operationId === snapshot?.operationId && inspection?.authorityRevision === authorityRef.current.revision ? inspection : null;
  const reviewed = Boolean(covered && params.isAdmin && reviewRevision === authorityRef.current.revision);
  const canSubmit = Boolean(snapshot && (!covered || allowContracts && billingReason.trim()) && candidates.length && !refreshRequired && currentScope() && policyReady
    && (!allowContracts || contractMode === 'allowFutureClassification'));
  const inspectedItems = currentInspection?.result?.items;
  const eligibleIds = new Set(inspectedItems?.filter((item) => item.outcome === 'eligible').map((item) => item.id));
  const requirePreview = covered || params.requirePreview || snapshot?.single;
  const approvable = requirePreview ? candidates.filter((task) => eligibleIds.has(task.id)) : candidates;
  const canApply = canSubmit && approvable.length > 0;
  const startSelection = (selection: BillingSnapshot, identityKey: string, single = false) => {
    policyRequest.current += 1;
    setPolicy(null);
    setSnapshot({ ...selection, identityKey, operationId: ++operationId.current, single });
    setReviewRevision(null);
    setTarget('internal');
    setBillingReason('');
    setCovered(false);
    setIncludeCompleted(single ? selection.tasks[0].status === 'done' : live.current.includeCompletedByDefault ?? false);
    setAllowContracts(false);
    setOutcomes([]);
    setAttempted(false);
    setRefreshRequired(false);
    setFreshRead(null);
    setReadErrors({});
    setInspection(null);
    setError('');
    setOpen(true);
  };
  const begin = (task?: TaskJournalItem) => {
    if (saving.current || !params.canEdit || params.loading) return;
    if (snapshot) { if (!task && !open) { setPolicy(null); setOpen(true); } return; }
    try {
      const label = task ? `${params.scopeLabel} · только задача №${task.id}` : params.scopeLabel;
      startSelection(freezeBillingSelection(task ? [task] : params.tasks, params.scopeKey, label), params.identityKey, Boolean(task));
    } catch (reason) { setError(extractDisplayErrorMessage(reason, 'Не удалось зафиксировать выбор.')); }
  };
  const replace = async () => {
    if (saving.current || !params.canEdit || params.loading) return;
    saving.current = true; setBusy(true);
    const initial = live.current; const revision = authorityRef.current.revision;
    try {
      const next = freezeBillingSelection(initial.tasks, initial.scopeKey, initial.scopeLabel);
      if (!await confirm({ title: 'Заменить зафиксированный выбор?', description: 'Будет создана новая операция только для текущего выбора на странице. Прежний итог больше не показывается.', confirmLabel: 'Заменить выбор' })) return;
      const selectionKey = (tasks: TaskJournalItem[]) => JSON.stringify(tasks.map((task) => [task.id, task.updatedAt ?? null]));
      if (!mounted.current || revision !== authorityRef.current.revision || live.current.identityKey !== initial.identityKey || live.current.scopeKey !== initial.scopeKey
        || selectionKey(live.current.tasks) !== selectionKey(initial.tasks) || !live.current.canEdit || live.current.loading) return;
      startSelection(next, initial.identityKey);
    } catch (reason) { if (mounted.current) setError(extractDisplayErrorMessage(reason, 'Не удалось заменить выбор.')); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  };
  const inspect = async () => {
    if (saving.current || !snapshot || !canSubmit) return;
    saving.current = true; setBusy(true); setInspecting(true); setInspection(null);
    const controller = new AbortController();
    inspectionRequest.current = controller;
    const ownership = { operationId: snapshot.operationId, authorityRevision: authorityRef.current.revision };
    const isCurrent = () => !controller.signal.aborted && currentScope() && snapshotRef.current?.operationId === ownership.operationId
      && authorityRef.current.revision === ownership.authorityRevision;
    try {
      const payload = billingPayload(candidates, target, includeCompleted, allowContracts, billingReason, covered, reviewed);
      const response = await apiService.previewTaskBilling(payload, controller.signal);
      if (isCurrent()) setInspection({ ...ownership, result: checkedBillingPreview(response, payload.ids), error: '' });
    } catch (reason) {
      if (isCurrent()) setInspection({ ...ownership, result: null, error: extractDisplayErrorMessage(reason, 'Не удалось выполнить предварительную проверку.') });
    } finally {
      if (inspectionRequest.current === controller) inspectionRequest.current = null;
      saving.current = false;
      if (mounted.current) { setBusy(false); setInspecting(false); }
    }
  };
  const apply = async () => {
    if (saving.current || !snapshot || !canApply) return;
    saving.current = true; setBusy(true); setError('');
    const fixed = approvable.map((task) => ({ ...task }));
    const excluded = requirePreview ? inspectedItems?.filter((item) => item.outcome !== 'eligible') : undefined;
    const owner = snapshot; const revision = authorityRef.current.revision;
    const fixedTarget = target; const fixedCompleted = includeCompleted; const fixedAllowContracts = allowContracts;
    try {
      const contractCount = fixed.filter(hasTaskBillingContract).length;
      const contractDecision = fixedAllowContracts
        ? `Неоплачиваемые по договору — ${contractCount}.`
        : `Договорные задачи пропускаются — ${contractCount}.`;
      const internalDecisions = [
        fixed.length > contractCount ? `Внутренние без договора — ${fixed.length - contractCount}.` : '',
        contractCount ? contractDecision : '',
      ].filter(Boolean).join(' ');
      const decisions = (fixedTarget === 'billable' ? 'Тип: платная.' : covered ? 'Работа уже учтена в договоре.' : internalDecisions)
        + (reviewed ? ' Сверку документов по договору подтвердил администратор.' : '')
        + (billingReason.trim() ? ' Причина: ' + billingReason.trim() : '');
      const contractNotice = fixedAllowContracts
        ? ' Для договорных задач договор, его сумма и способ расчёта сохраняются. Задачи по фиксированной сумме не включаются в отдельный счёт.'
        : '';
      if (!await confirm({ title: `Изменить учёт выбранных задач (${fixed.length})?`,
        description: `${decisions} ${fixedCompleted ? 'Завершённые включены.' : 'Завершённые исключены.'}${contractNotice} Сервер проверит права, версии, счета и выплаты каждой строки.`, confirmLabel: 'Изменить учёт' })) return;
      if (!currentScope() || revision !== authorityRef.current.revision) return;
      // Recheck after confirmation: the administrator can revoke the policy while the question is open.
      const freshPolicy = await loadPolicy(owner);
      if (!freshPolicy || !currentScope() || revision !== authorityRef.current.revision) return;
      if (fixedAllowContracts && freshPolicy.mode !== 'allowFutureClassification') {
        setError('Включение договорных задач отключено в настройках. Запрос не отправлен; выбор и параметры сохранены.'); return;
      }
      setInspection(null);
      setAttempted(true);
      const result = checkedBillingResult(await apiService.bulkUpdateTaskJournalItems(billingPayload(fixed, fixedTarget, fixedCompleted, fixedAllowContracts, billingReason, covered, reviewed)), fixed.map((task) => task.id));
      if (!mounted.current) return;
      const merged = new Map(outcomes.map((item) => [item.id, item]));
      for (const item of excluded ?? []) {
        if (item.outcome !== 'eligible') merged.set(item.id, { ...item, outcome: item.outcome });
      }
      result.items.forEach((item) => merged.set(item.id, item));
      const unresolved = snapshot.tasks.filter((task) => {
        const outcome = merged.get(task.id)?.outcome;
        return outcome !== 'updated' && outcome !== 'unchanged';
      });
      const blockedIds = unresolved.filter((task) => retryBlocks.has(task.id)).map((task) => task.id);
      setOutcomes([...merged.values()]);
      setFreshRead(blockedIds.length ? { ids: blockedIds, authorityRevision: revision } : null);
      setRefreshRequired(unresolved.length !== blockedIds.length);
      // Refresh only the originating visible scope. The frozen result remains available after navigation.
      if (currentOrigin() && revision === authorityRef.current.revision && (result.updated > 0 || result.unchanged > 0)) {
        live.current.onApplied(result);
      }
    } catch (reason) {
      if (mounted.current) {
        setRefreshRequired(true);
        setError(isHttpErrorStatus(reason, 409)
          ? `${extractDisplayErrorMessage(reason, 'Операция отменена из-за конфликта.')} Весь запрос отменён; обновите сведения и подтвердите заново.`
          : `${extractDisplayErrorMessage(reason, 'Не удалось подтвердить результат операции.')} Выбор и параметры сохранены. Перед повтором обновите сведения.`);
      }
    } finally { saving.current = false; if (mounted.current) setBusy(false); }
  };
  const refresh = async (change?: RetryChange) => {
    if (saving.current || !remaining.length || !currentScope()
      || (change === 'includeContracts' && !canIncludeContractsInRetry)
      || (change === 'includeCompleted' && !canIncludeCompletedInRetry)
      || (change === 'includeBoth' && !canIncludeBoth)
      || (change === 'excludeContracts' && !canContinueWithoutContracts)) return;
    saving.current = true; setBusy(true); setError(''); setInspection(null);
    setRefreshRequired(true);
    const owner = snapshot!; const revision = authorityRef.current.revision;
    const ids = remaining.map((task) => task.id);
    const fetched = new Map<number, TaskJournalItem>();
    const failures: Record<number, string> = {};
    let cursor = 0;
    let stopReads = false;
    try {
      const freshPolicy = await loadPolicy(owner);
      if (!freshPolicy || !currentScope() || revision !== authorityRef.current.revision) return;
      const nextAllowContracts = change === 'includeContracts' || change === 'includeBoth' || (allowContracts && change !== 'excludeContracts');
      if (nextAllowContracts && freshPolicy.mode !== 'allowFutureClassification') {
        setError('Включение договорных задач отключено в настройках. Повтор не отправлен; параметры сохранены.'); return;
      }
      // Existing API has no exact-ID batch read. Bound fresh reads to four in flight and the frozen remainder.
      const reads = await Promise.allSettled(Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (cursor < ids.length) {
          if (!currentScope() || revision !== authorityRef.current.revision || stopReads) return;
          const id = ids[cursor++];
          try {
            const task = await apiService.getTaskJournalItem(id, { cache: 'no-store' });
            if (!task || task.id !== id) throw new Error('Не удалось подтвердить свежие сведения выбранной задачи.');
            fetched.set(id, task);
          } catch (reason) {
            const unavailable = isHttpErrorStatus(reason, 403) || isHttpErrorStatus(reason, 404);
            failures[id] = unavailable ? 'Задача недоступна для свежего чтения; в повтор не включена.' : 'Не удалось обновить сведения; в повтор не включена.';
            if (!unavailable) stopReads = true;
          }
        }
      }));
      const failure = reads.find((read) => read.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      if (!currentScope() || revision !== authorityRef.current.revision) return;
      ids.forEach((id) => { if (!fetched.has(id) && !failures[id]) failures[id] = 'Свежие сведения не получены; в повтор не включена.'; });
      setSnapshot((previous) => previous ? { ...previous, tasks: previous.tasks.map((task) => fetched.get(task.id) ? { ...fetched.get(task.id)!, updatedAt: fetched.get(task.id)!.updatedAt ?? null } : task) } : previous);
      setReviewRevision(null);
      setAllowContracts(nextAllowContracts);
      if (!nextAllowContracts) setCovered(false);
      if (change === 'includeCompleted' || change === 'includeBoth') setIncludeCompleted(true);
      setFreshRead({ ids: [...fetched.keys()], authorityRevision: revision });
      setReadErrors(failures); setRefreshRequired(fetched.size === 0);
      if (Object.keys(failures).length) setError(`Обновлены сведения ${fetched.size} из ${ids.length} оставшихся задач. Строки, которые не удалось прочитать, сохранены в списке.`);
    } catch (reason) {
      if (mounted.current) setError(`${extractDisplayErrorMessage(reason, 'Не удалось обновить выбранные задачи.')} Повтор не отправлен; набор сохранён.`);
    } finally { saving.current = false; if (mounted.current) setBusy(false); }
  };

  const includeBoth = () => {
    if (saving.current || !canIncludeBoth || !currentScope()) return;
    if (attempted) { void refresh('includeBoth'); return; }
    if (refreshRequired) return;
    setInspection(null);
    setAllowContracts(true);
    setIncludeCompleted(true);
  };

  const visibleIdentity = !snapshot || (snapshot.identityKey === params.identityKey && params.canEdit);
  const visibleSnapshot = visibleIdentity && (!params.onReviewInvoice || !snapshot || snapshot.scopeKey === params.scopeKey);
  const reviewInvoice = (task: TaskJournalItem) => {
    if (saving.current || !snapshot || !currentScope() || !live.current.invoiceAccessKey) return;
    if (live.current.onReviewInvoice) {
      const owner = snapshot;
      const revision = authorityRef.current.revision;
      const resume = () => {
        if (snapshotRef.current?.operationId === owner.operationId && currentOrigin()
          && revision === authorityRef.current.revision) setOpen(true);
      };
      if (!live.current.onReviewInvoice(task, resume)) return;
      // The previous result remains visible, but the remaining rows need fresh versions and a new preview.
      setRefreshRequired(true);
      setFreshRead(null);
    } else {
      setInspection(null);
      if (params.resetOnClose) setSnapshot(null);
      live.current.onReconcile?.(task);
    }
    policyRequest.current += 1;
    setPolicy(null);
    setOpen(false);
  };
  return {
    begin: () => begin(), beginSingle: (task: TaskJournalItem) => begin(task), busy, hasDraft: Boolean(snapshot),
    beginSelection: () => { if (snapshot) void replace(); else begin(); },
    dialog: snapshot && open ? <TaskBulkBillingDialog
      snapshot={visibleSnapshot ? snapshot : null} outcomes={visibleSnapshot ? outcomes : []} target={target} includeCompleted={includeCompleted}
      policyReady={policyReady} policyLoading={policy?.status === 'loading'} policyError={policy?.error ?? ''}
      contractMode={contractMode} allowContracts={allowContracts} onAllowContracts={(value) => { setInspection(null); setAllowContracts(value); }}
      onPolicyRetry={() => { if (!saving.current && snapshot && currentScope()) void loadPolicy(snapshot); }}
      busy={busy} attempted={attempted} error={visibleSnapshot ? error : visibleIdentity
        ? 'Изменилась область или права. Вернитесь к исходной области либо выберите задачи заново.'
        : snapshot.identityKey !== params.identityKey ? 'Сотрудник изменился. Исходный набор недоступен в этой сессии.'
          : 'Право редактирования отозвано. Исходный набор сохранён, отправка заблокирована.'}
      scopeCurrent={currentScope()} refreshRequired={refreshRequired} remaining={remaining.length} readyCount={candidates.length} readErrors={freshReadExpired ? {} : readErrors}
      refreshedTaskIds={retryIds} retryBlocks={retryBlocks} confirmedInvoiceCount={confirmedInvoiceCount} invoiceAccessKey={params.invoiceAccessKey}
      canReplace={!snapshot.single && params.canEdit && !params.loading && params.tasks.length > 0}
      reviewed={reviewed} onReview={params.isAdmin && covered ? (checked) => {
        if (saving.current) return;
        setInspection(null);
        setReviewRevision(checked ? authorityRef.current.revision : null);
      } : undefined}
      covered={covered} billingReason={visibleSnapshot ? billingReason : ''}
      onBillingReason={value => { if (!saving.current) { setInspection(null); setReviewRevision(null); setBillingReason(value); } }}
      onTarget={(value, includeContracts, isCovered) => {
        setReviewRevision(null);
        setCovered(isCovered);
        if (value !== target || isCovered !== covered) setBillingReason('');
        setInspection(null);
        setTarget(value);
        setAllowContracts(includeContracts);
      }}
      onIncludeCompleted={(value) => { setInspection(null); setReviewRevision(null); setIncludeCompleted(value); }}
      inspection={visibleSnapshot ? currentInspection?.result ?? null : null}
      inspectionError={visibleSnapshot ? currentInspection?.error ?? '' : ''} inspecting={inspecting}
      requirePreview={requirePreview} onInspect={canSubmit ? () => void inspect() : undefined}
      onApply={canApply ? () => void apply() : undefined} onRefresh={() => void refresh()}
      onReconcile={params.onReviewInvoice || params.onReconcile ? reviewInvoice : undefined}
      onReviewContract={params.onReviewInvoice ? reviewInvoice : undefined}
      onIncludeContractsInRetry={canIncludeContractsInRetry ? () => void refresh('includeContracts') : undefined}
      onIncludeCompletedInRetry={canIncludeCompletedInRetry ? () => void refresh('includeCompleted') : undefined}
      onIncludeBoth={canIncludeBoth ? includeBoth : undefined}
      onContinueWithoutContracts={canContinueWithoutContracts ? () => void refresh('excludeContracts') : undefined}
      onReplace={() => void replace()} onClose={() => {
        if (saving.current) return;
        policyRequest.current += 1; setPolicy(null); setOpen(false); setInspection(null);
        if (params.resetOnClose) setSnapshot(null);
      }} /> : null,
    error: !open && visibleIdentity ? error : '',
  };
}
