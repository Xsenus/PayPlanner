import { useRef, useState } from 'react';
import { useModalFocusTrap } from '../../hooks/useModalFocusTrap';
import type { ContractTaskBillingMode } from '../../services/api';
import type { TaskBillingBulkItemResult, TaskBillingBulkReason, TaskJournalItem } from '../../utils/taskJournalStore';
import { SystemSelect } from '../ui/SystemSelect';
import { BILLING_PREVIEW_GROUPS, BILLING_REASONS, billingPreview, billingSummary, canReconcileBulkBillingTask, getBillingPreviewReason, groupBillingPreview, type BillingPreviewGroup, type BillingSnapshot, type BillingTarget } from './taskBulkBilling';

export function TaskBulkBillingDialog({ snapshot, outcomes, target, includeCompleted, internalOnly = false, policyReady, policyLoading, policyError, contractMode, allowContracts, onAllowContracts, onPolicyRetry, busy, attempted, error, scopeCurrent, refreshRequired, remaining, candidateIds, refreshedTaskIds, retryableIds, excludedRetryIds, onRetrySelection, onNarrowRetry, readErrors, canReplace, deferredContracts, onContinueWithoutContracts, onTarget, onIncludeCompleted, onIncludeCompletedAndContractTasks, onReconcileContract, onApply, onRefresh, onReplace, onNarrowSelection, originalSelectionSize, onRestoreSelection, onClose }: {
  snapshot: BillingSnapshot | null; outcomes: TaskBillingBulkItemResult[]; target: BillingTarget; includeCompleted: boolean;
  internalOnly?: boolean;
  policyReady: boolean; policyLoading: boolean; policyError: string; contractMode: ContractTaskBillingMode; allowContracts: boolean;
  onAllowContracts: (value: boolean) => void; onPolicyRetry: () => void;
  busy: boolean; attempted: boolean; error: string; scopeCurrent: boolean; refreshRequired: boolean; remaining: number; candidateIds: ReadonlySet<number>; refreshedTaskIds: ReadonlySet<number> | null; readErrors: Record<number, string>; canReplace: boolean;
  retryableIds: ReadonlySet<number>; excludedRetryIds: ReadonlySet<number>; onRetrySelection: (ids: number[], selected: boolean) => void;
  onNarrowRetry: (ids: number[]) => void;
  deferredContracts: number;
  onContinueWithoutContracts?: () => void;
  onTarget: (value: BillingTarget) => void; onIncludeCompleted: (value: boolean) => void;
  onIncludeCompletedAndContractTasks: () => void;
  onReconcileContract?: (task: TaskJournalItem) => void;
  onApply: () => void; onRefresh: () => void; onReplace: () => void; onClose: () => void;
  onNarrowSelection: (ids: number[]) => void;
  originalSelectionSize?: number;
  onRestoreSelection: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const completedOption = useRef<HTMLInputElement>(null);
  const onKeyDown = useModalFocusTrap(container, true, onClose);
  const [showOnlyUnresolved, setShowOnlyUnresolved] = useState(false);
  const [retryView, setRetryView] = useState<'candidates' | 'readErrors' | 'invoices' | null>(null);
  const [resultFilter, setResultFilter] = useState<TaskBillingBulkReason | ''>('');
  const [previewFilter, setPreviewFilter] = useState<{ snapshot: BillingSnapshot; group: BillingPreviewGroup } | null>(null);
  const [contractFilter, setContractFilter] = useState('');
  const [taskSearch, setTaskSearch] = useState('');
  const byId = new Map(outcomes.map((item) => [item.id, item]));
  const tasks = snapshot?.tasks ?? [];
  const readyCount = candidateIds.size;
  const canReviewCandidates = scopeCurrent && !refreshRequired && (!attempted || refreshedTaskIds !== null);
  const candidateView = canReviewCandidates && retryView === 'candidates';
  const unresolved = tasks.filter((task) => {
    const outcome = byId.get(task.id)?.outcome;
    return outcome !== 'updated' && outcome !== 'unchanged';
  });
  const unconfirmedCount = attempted ? tasks.length - byId.size : 0;
  const tasksWithReadErrors = scopeCurrent ? unresolved.filter(task => readErrors[task.id]) : [];
  const readErrorView = retryView === 'readErrors' && tasksWithReadErrors.length > 0;
  const isRefreshed = (id: number) =>
    scopeCurrent && !refreshRequired && !readErrors[id] && refreshedTaskIds?.has(id) === true;
  const tasksWithInvoices = unresolved.filter(task => isRefreshed(task.id) && task.billingInvoiceId != null);
  const hasBlockedAfterRead = unresolved.some(task => isRefreshed(task.id) && !retryableIds.has(task.id));
  const invoiceView = retryView === 'invoices' && tasksWithInvoices.length > 0;
  const defaultResultView = !candidateView && !readErrorView && !invoiceView;
  const previewContractMode = policyReady && allowContracts ? contractMode : 'retainContractTasks';
  const freshReasons = new Map<number, TaskBillingBulkReason | null>();
  const reviewReasons = new Map<number, TaskBillingBulkReason>();
  const reasonCounts = new Map<TaskBillingBulkReason, number>();
  for (const task of unresolved) {
    let reason = byId.get(task.id)?.reason;
    if (isRefreshed(task.id) && policyReady) {
      const freshReason = getBillingPreviewReason(task, target, includeCompleted, previewContractMode);
      freshReasons.set(task.id, freshReason);
      // Reading the task does not confirm the right to edit it or all payout facts.
      const protectedPayout = reason === 'paid' || reason === 'contractorPaymentProtected';
      if (reason !== 'forbidden' && (!protectedPayout || freshReason === 'invoiced')) {
        reason = freshReason ?? (reason === 'versionConflict' || reason === 'invoiced' ? null : reason);
      }
    }
    if (reason) {
      reviewReasons.set(task.id, reason);
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
  }
  const activeResultFilter = scopeCurrent ? resultFilter : '';
  const isFiltered = outcomes.length > 0 && unresolved.length < tasks.length && showOnlyUnresolved;
  const title = internalOnly ? 'Отметить задачи как внутренние' : 'Массовая смена учёта задач';
  const hasCompletedTasks = Boolean(snapshot?.tasks.some(task => task.status === 'done'));
  const hasContractTasks = Boolean(snapshot?.tasks.some(task => task.billingContractId != null || task.billingMode));
  const showPreview = !attempted && scopeCurrent && snapshot !== null;
  const previewGroups = groupBillingPreview(showPreview ? tasks : [], target, includeCompleted, previewContractMode);
  const eligibleCount = previewGroups.eligible.length;
  const eligibleWithCompleted = showPreview && hasCompletedTasks && !includeCompleted
    ? tasks.filter(task => task.status === 'done' && task.clientBillingClassification !== target
      && getBillingPreviewReason(task, target, true, previewContractMode) === null).length
    : 0;
  const eligibleWithContracts = showPreview && hasContractTasks && !allowContracts && policyReady && contractMode === 'allowFutureClassification'
    ? tasks.filter(task => (task.billingContractId != null || task.billingMode)
      && task.clientBillingClassification !== target
      && getBillingPreviewReason(task, target, includeCompleted, contractMode) === null).length
    : 0;
  const eligibleWithBothOptions = showPreview && !includeCompleted && !allowContracts && policyReady && contractMode === 'allowFutureClassification'
    ? tasks.filter(task => task.status === 'done' && task.billingContractId != null
      && task.clientBillingClassification !== target
      && getBillingPreviewReason(task, target, true, contractMode) === null).length
    : 0;
  const selectedPreviewGroup = showPreview && defaultResultView && previewFilter?.snapshot === snapshot ? previewFilter.group : null;
  const tasksForReview = selectedPreviewGroup ? previewGroups[selectedPreviewGroup]
    : activeResultFilter ? unresolved.filter(task => reviewReasons.get(task.id) === activeResultFilter)
    : isFiltered ? unresolved : tasks;
  const contractGroups = new Map<string, { label: string; count: number }>();
  const getContractGroup = (task: typeof tasks[number]) => {
    const reason = byId.get(task.id)?.reason;
    if (!isRefreshed(task.id)
      && (reason === 'notAvailable' || reason === 'forbidden' || reason === 'versionConflict' || readErrors[task.id]))
      return { key: 'unconfirmed', label: 'Договор требует проверки' };
    if (task.billingContractId != null && task.billingContractId > 0)
      return { key: String(task.billingContractId), label: `Договор №${task.billingContractNumber?.trim() || task.billingContractId}` };
    return task.billingMode ? { key: 'unconfirmed', label: 'Договор требует проверки' }
      : { key: 'none', label: 'Без договора' };
  };
  if (scopeCurrent) {
    for (const task of tasksForReview) {
      const { key, label } = getContractGroup(task);
      const group = contractGroups.get(key);
      if (group) group.count += 1;
      else contractGroups.set(key, { label, count: 1 });
    }
  }
  const activeContract = scopeCurrent ? contractFilter : '';
  const filteredTasks = activeContract ? tasksForReview.filter(task => getContractGroup(task).key === activeContract) : tasksForReview;
  const query = scopeCurrent ? taskSearch.trim().toLocaleLowerCase('ru-RU') : '';
  const taskNumber = /^#?(\d+)$/.exec(query)?.[1];
  const matchesSearch = (task: typeof tasks[number]) => !query || (taskNumber !== undefined
    ? task.id === Number(taskNumber) : task.title.toLocaleLowerCase('ru-RU').includes(query));
  const visibleTasks = (candidateView ? tasks.filter(task => candidateIds.has(task.id))
    : readErrorView ? tasksWithReadErrors : invoiceView ? tasksWithInvoices : filteredTasks).filter(matchesSearch);
  const eligibleIds = new Set(previewGroups.eligible.map(task => task.id));
  const visibleEligibleTasks = visibleTasks.filter(task => eligibleIds.has(task.id));
  const hiddenCandidateCount = readyCount - visibleTasks.filter(task => candidateIds.has(task.id)).length;
  const visibleRefreshedIds = activeContract && activeContract !== 'unconfirmed'
    ? visibleTasks.filter(task => isRefreshed(task.id) && retryableIds.has(task.id)).map(task => task.id)
    : [];
  const visibleRetryIds = visibleRefreshedIds.filter(id => !excludedRetryIds.has(id));
  const visibleExcludedIds = visibleRefreshedIds.filter(id => excludedRetryIds.has(id));
  const protectedPreviewIds = new Set(previewGroups.protected.map(task => task.id));
  // The existing DialogProvider confirmation is z=2400; keep this caller below its portal.
  return <div className="fixed inset-0 z-[2300] flex items-center justify-center bg-slate-950/50 p-3">
    <div ref={container} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={(event) => { if (event.key === 'Escape') event.stopPropagation(); onKeyDown(event); }}
      className="max-h-[calc(100vh-1.5rem)] w-full max-w-2xl space-y-3 overflow-y-auto rounded-xl bg-white p-3 shadow-xl">
      <h3 className="text-lg font-bold">{title}</h3>
      {snapshot ? <>
        <p className="text-sm">Зафиксировано: {snapshot.tasks.length}. {snapshot.scopeLabel}. Изменение текущих фильтров не добавляет задачи в этот набор.</p>
        {scopeCurrent && !attempted && !refreshRequired && originalSelectionSize !== undefined && (
          <button type="button" disabled={busy} onClick={onRestoreSelection}
            className="rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
            Вернуть исходный выбор ({originalSelectionSize})
          </button>
        )}
        {!internalOnly && <label className="block text-sm">Новый тип учёта<SystemSelect aria-label="Новый тип учёта выбранных задач" value={target} disabled={busy || attempted} onChange={(event) => onTarget(event.target.value as BillingTarget)}>
          <option value="internal">Неоплачиваемая / внутренняя</option><option value="billable">Платная</option>
        </SystemSelect></label>}
        {(!internalOnly || hasCompletedTasks) && <label className="flex items-start gap-2 text-sm">
          <input ref={completedOption} type="checkbox" checked={includeCompleted} disabled={busy || attempted} onChange={(event) => onIncludeCompleted(event.target.checked)} />
          <span>Также включить выбранные завершённые задачи без счёта
            {eligibleWithCompleted > 0 && <span className="block text-xs text-slate-600">Предварительно подойдут ещё {eligibleWithCompleted}.</span>}
          </span>
        </label>}
        {policyLoading ? <p className="text-sm">Проверяем настройку учёта договорных задач…</p> : null}
        {policyError ? <p role="alert" className="text-sm text-rose-700">{policyError}</p> : null}
        {(!internalOnly || hasContractTasks) && <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={allowContracts} disabled={busy || attempted || (!allowContracts && (!policyReady || contractMode !== 'allowFutureClassification'))} onChange={(event) => onAllowContracts(event.target.checked)} />
          <span>Также включить договорные задачи без счетов и выплат, сохранив договор и его сумму
            {eligibleWithContracts > 0 && <span className="block text-xs text-slate-600">Предварительно подойдут ещё {eligibleWithContracts}.</span>}
          </span>
        </label>}
        {hasContractTasks && policyReady && contractMode !== 'allowFutureClassification' ? (
          <p className="text-xs text-slate-600">Изменение договорных задач отключено в настройках.</p>
        ) : null}
        {eligibleWithBothOptions > 0 && (
          <div className="space-y-1 text-xs text-slate-600">
            <p>Завершённые задачи по договору предварительно подходят только при включении обеих галочек ({eligibleWithBothOptions}).</p>
            <button type="button" onClick={() => {
              onIncludeCompletedAndContractTasks();
              completedOption.current?.focus();
            }} disabled={busy || refreshRequired}
              className="rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
              Включить оба параметра для выбранных задач
            </button>
          </div>
        )}
        {showPreview ? (
          <section aria-label="Предварительная оценка смены учёта" className="rounded border border-slate-200 bg-slate-50 p-2 text-sm">
            <dl className={previewGroups.unchanged.length > 0 ? 'grid gap-1 sm:grid-cols-4' : 'grid gap-1 sm:grid-cols-3'}>
              {BILLING_PREVIEW_GROUPS.filter(([group]) => group !== 'unchanged' || previewGroups.unchanged.length > 0 || selectedPreviewGroup === group).map(([group, label]) => (
                <div key={group}>
                  <dt>{label}</dt>
                  <dd>
                    <button type="button" aria-label={`${label}: ${previewGroups[group].length}`}
                      aria-pressed={selectedPreviewGroup === group}
                      onClick={() => {
                        setRetryView(null);
                        setPreviewFilter(selectedPreviewGroup === group ? null : { snapshot, group });
                      }}
                      className="min-w-8 rounded border border-slate-300 px-2 py-0.5 font-semibold text-blue-700 aria-pressed:border-blue-600 aria-pressed:bg-blue-100">
                      {previewGroups[group].length}
                    </button>
                  </dd>
                </div>
              ))}
            </dl>
            {selectedPreviewGroup && <button type="button" onClick={() => setPreviewFilter(null)}
              className="mt-1 text-blue-700 underline">Показать все выбранные задачи</button>}
            {(!selectedPreviewGroup || selectedPreviewGroup === 'eligible') && !activeContract && !query && !refreshRequired
              && eligibleCount > 0 && eligibleCount < tasks.length && (
                <button type="button" disabled={busy || !policyReady}
                  onClick={() => onNarrowSelection(previewGroups.eligible.map(task => task.id))}
                  className="mt-1 block rounded border border-blue-200 bg-white px-2 py-1 font-medium text-blue-700 disabled:opacity-50">
                  Оставить предварительно подходящие задачи ({eligibleCount})
                </button>
              )}
            <p className="mt-1 text-xs text-slate-600">Перед сохранением сервер проверит каждую задачу. Меняется только дальнейший учёт.</p>
          </section>
        ) : null}
        {!scopeCurrent ? <p role="alert" className="text-sm text-amber-800">Изменилась страница, компания или право редактирования. Отправка исходного набора заблокирована. Вернитесь к исходной области либо явно замените выбор.</p> : null}
        {(outcomes.length > 0 || unconfirmedCount > 0) && <div role="status" className="text-sm font-semibold">
          {outcomes.length > 0 && <p>{billingSummary(outcomes)}</p>}
          {unconfirmedCount > 0 && <p className="text-amber-800">Результат пока не подтверждён ({unconfirmedCount}).</p>}
        </div>}
        {defaultResultView && outcomes.length > 0 && !activeResultFilter && unresolved.length < tasks.length && (unresolved.length > 0 || isFiltered) ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showOnlyUnresolved} onChange={(event) => setShowOnlyUnresolved(event.target.checked)} />
            Только задачи, требующие проверки ({unresolved.length})
          </label>
        ) : null}
        {defaultResultView && scopeCurrent && (activeResultFilter || reasonCounts.size > 1
          || (reasonCounts.size === 1 && reviewReasons.size < tasks.length)) ? (
          <label className="block text-sm">
            Причина пропуска или конфликта
            <SystemSelect aria-label="Причина пропуска или конфликта" value={activeResultFilter}
              onChange={(event) => setResultFilter(event.target.value as TaskBillingBulkReason | '')}>
              <option value="">Все причины</option>
              {activeResultFilter && !reasonCounts.has(activeResultFilter) && (
                <option value={activeResultFilter}>{`${BILLING_REASONS[activeResultFilter]} (0)`}</option>
              )}
              {Array.from(reasonCounts, ([reason, count]) => (
                <option key={reason} value={reason}>{`${BILLING_REASONS[reason]} (${count})`}</option>
              ))}
            </SystemSelect>
          </label>
        ) : null}
        {defaultResultView && scopeCurrent && snapshot && (contractGroups.size > 1 || activeContract) ? (
          <div className="space-y-1">
            <label className="block text-sm">
              Показать задачи по договору
              <SystemSelect aria-label="Фильтр по договору" value={activeContract}
                onChange={event => setContractFilter(event.target.value)}>
                <option value="">Все выбранные задачи</option>
                {activeContract && !contractGroups.has(activeContract) && (
                  <option value={activeContract}>Выбранная группа (0)</option>
                )}
                {Array.from(contractGroups, ([key, { label, count }]) => (
                  <option key={key} value={key}>{label} ({count})</option>
                ))}
              </SystemSelect>
            </label>
            {activeContract && <p className="text-xs text-slate-600">
              Показано {visibleTasks.length} из {tasks.length} выбранных задач.
            </p>}
            {activeContract && activeContract !== 'unconfirmed' && !selectedPreviewGroup && !refreshRequired && visibleEligibleTasks.length > 0
              && visibleEligibleTasks.length < visibleTasks.length && (
                <button type="button" disabled={busy || !policyReady}
                  onClick={() => onNarrowSelection(visibleEligibleTasks.map(task => task.id))}
                  className="block rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
                  Оставить подходящие из показанных ({visibleEligibleTasks.length})
                </button>
              )}
            {activeContract && showPreview && !refreshRequired && activeContract !== 'unconfirmed'
              && visibleTasks.length > 0 && visibleTasks.length < tasks.length && (
                <button type="button" disabled={busy} onClick={() => onNarrowSelection(visibleTasks.map(task => task.id))}
                  className="rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
                  Оставить только показанные задачи ({visibleTasks.length})
                </button>
              )}
            {visibleRetryIds.length > 0 && visibleRetryIds.length < readyCount && (
              <button type="button" disabled={busy} onClick={() => onNarrowRetry(visibleRetryIds)}
                className="rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
                Оставить для повтора только показанные задачи ({visibleRetryIds.length})
              </button>
            )}
            {visibleExcludedIds.length > 0 && (
              <button type="button" disabled={busy} onClick={() => onRetrySelection(visibleExcludedIds, true)}
                className="rounded border border-blue-200 px-2 py-1 text-sm font-medium text-blue-700 disabled:opacity-50">
                Включить показанные задачи в повтор ({visibleExcludedIds.length})
              </button>
            )}
          </div>
        ) : null}
        {refreshRequired ? <p className="text-sm">Перед повтором оставшихся {remaining} задач обновите их сведения. Уже изменённые и совпадающие строки повторно не отправляются.</p> : null}
        {remaining > 0 && !refreshRequired && refreshedTaskIds && <p className="text-sm">Готово к повтору после свежего чтения: {readyCount}.{Object.keys(readErrors).length > 0 ? ' Недоступные строки не включены.' : ''}</p>}
        {deferredContracts > 0 && <p className="text-sm text-amber-900">Договорных задач оставлено для отдельной сверки: {deferredContracts}.</p>}
        {((canReviewCandidates && (readyCount > 0 || candidateView)) || tasksWithReadErrors.length > 0 || tasksWithInvoices.length > 0) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {canReviewCandidates && (readyCount > 0 || candidateView) && <button type="button" aria-pressed={candidateView}
              onClick={() => setRetryView(candidateView ? null : 'candidates')}
              className="rounded border border-blue-200 px-2 py-1 font-medium text-blue-700 aria-pressed:bg-blue-100">
              Задачи к отправке ({readyCount})
            </button>}
            {tasksWithInvoices.length > 0 && <button type="button" aria-pressed={invoiceView}
              onClick={() => setRetryView(invoiceView ? null : 'invoices')}
              className="rounded border border-amber-300 px-2 py-1 font-medium text-amber-900 aria-pressed:bg-amber-100">
              Задачи со счётом вне повтора ({tasksWithInvoices.length})
            </button>}
            {tasksWithReadErrors.length > 0 && <button type="button" aria-pressed={readErrorView}
              onClick={() => setRetryView(readErrorView ? null : 'readErrors')}
              className="rounded border border-amber-300 px-2 py-1 font-medium text-amber-900 aria-pressed:bg-amber-100">
              Не удалось обновить ({tasksWithReadErrors.length})
            </button>}
            {canReviewCandidates && !readErrorView && !invoiceView && hiddenCandidateCount > 0 && (
              <span className="text-amber-800">Текущими фильтрами скрыто задач к отправке: {hiddenCandidateCount}.</span>
            )}
          </div>
        )}
        {scopeCurrent && (tasks.length > 1 || taskSearch) && (
          <label className="block text-sm">
            Найти задачу по номеру или названию
            <input type="search" value={taskSearch} onChange={event => setTaskSearch(event.target.value)}
              className="block w-full rounded border border-slate-300 px-2 py-1" />
          </label>
        )}
        <ul aria-label="Построчный итог смены учёта" className="max-h-64 space-y-2 overflow-y-auto text-sm">
          {visibleTasks.map((task) => {
            const item = byId.get(task.id);
            const refreshed = isRefreshed(task.id);
            const preview = !item || refreshed ? billingPreview(task, target, includeCompleted, previewContractMode) : null;
            const invoiceId = task.billingInvoiceId;
            const hasInvoiceId = typeof invoiceId === 'number' && Number.isSafeInteger(invoiceId) && invoiceId > 0;
            const canOpenLinkedInvoice = hasInvoiceId && (refreshed || (item?.reason === 'invoiced'
              && item.updatedAt != null && item.updatedAt === task.updatedAt));
            const showInvoiceLink = scopeCurrent && !readErrors[task.id]
              && (refreshed ? hasInvoiceId : item?.reason === 'invoiced');
            const freshReason = freshReasons.get(task.id) ?? null;
            const canReconcileContract = attempted && scopeCurrent && !readErrors[task.id]
              && item?.outcome !== 'updated' && item?.outcome !== 'unchanged'
              && canReconcileBulkBillingTask(task, item, refreshed, freshReason);
            return <li key={task.id} className="rounded border border-slate-200 p-2"><span className="font-semibold">#{task.id} · {task.title}</span>
              {scopeCurrent && contractGroups.size > 1 && <div className="text-xs text-slate-600">{getContractGroup(task).label}</div>}
              {item && <div>{refreshed && 'Предыдущая попытка. '}{item.outcome === 'updated' ? 'Учёт изменён.' : item.outcome === 'unchanged' ? 'Уже установлен нужный учёт.' : item.reason ? BILLING_REASONS[item.reason] : 'Не изменена; причина не указана.'}</div>}
              {attempted && !item && <div>Результат операции пока не подтверждён.</div>}
              {preview && <div>{refreshed && 'После обновления. '}{preview}</div>}
              {refreshed && task.billingInvoiceId != null && <div className="text-xs text-amber-800">Оставлена для сверки со счётом.</div>}
              {refreshed && retryableIds.has(task.id) && <label className="mt-1 flex items-center gap-2">
                <input type="checkbox" checked={!excludedRetryIds.has(task.id)} disabled={busy}
                  aria-label={`Включить в повтор задачу №${task.id}: ${task.title}`}
                  onChange={event => onRetrySelection([task.id], event.target.checked)} />
                Включить в повтор
              </label>}
              {showInvoiceLink ? (
                <a href={canOpenLinkedInvoice ? `/invoices/${invoiceId}` : `/tasks/${task.id}`} target="_blank" rel="noopener noreferrer"
                  className="mt-1 inline-block text-sm font-medium text-blue-700 underline">
                  {canOpenLinkedInvoice ? 'Открыть связанный счёт в новой вкладке' : 'Проверить связанный счёт в задаче'}
                </a>
              ) : null}
              {canReconcileContract && onReconcileContract ? (
                <button type="button" disabled={busy} onClick={() => onReconcileContract(task)}
                  className="mt-1 block text-sm font-medium text-blue-700 underline disabled:opacity-50">
                  Сверить задачи и счета по договору
                </button>
              ) : null}
              {(!showInvoiceLink && scopeCurrent && !readErrors[task.id] && (protectedPreviewIds.has(task.id)
                || freshReason === 'contractorPaymentProtected'
                || item?.reason === 'paid' || item?.reason === 'contractorPaymentProtected'
                || item?.reason === 'clientCaseRequired' || item?.reason === 'unknownClassification')) ? (
                <a href={`/tasks/${task.id}`} target="_blank" rel="noopener noreferrer"
                  className="mt-1 inline-block text-sm font-medium text-blue-700 underline">Открыть задачу в новой вкладке</a>
              ) : null}
              {readErrors[task.id] ? <div className="text-xs text-amber-800">Обновление перед повтором: {readErrors[task.id]}</div> : null}
            </li>;
          })}
        </ul>
        {query && !visibleTasks.length ? <p role="status" className="text-sm text-slate-600">По этому запросу задач нет.</p> : null}
        {!query && candidateView && !visibleTasks.length ? <p className="text-sm text-slate-600">Для отправки задачи не выбраны.</p> : null}
        {!query && defaultResultView && activeContract && !visibleTasks.length ? (
          <p className="text-sm text-slate-600">В выбранной группе нет задач с текущими фильтрами.</p>
        ) : null}
        {!query && defaultResultView && !activeContract && activeResultFilter && !visibleTasks.length ? (
          <p className="text-sm text-slate-600">По выбранной причине задач нет.</p>
        ) : null}
        {!query && defaultResultView && !activeContract && !activeResultFilter && isFiltered && !visibleTasks.length ? <p className="text-sm text-slate-600">Все задачи обработаны.</p> : null}
        {!query && !activeContract && selectedPreviewGroup && !visibleTasks.length ? <p className="text-sm text-slate-600">В этой группе нет задач.</p> : null}
      </> : null}
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} onClick={onClose} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Закрыть</button>
        <button type="button" disabled={busy || !canReplace} onClick={onReplace} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Новый выбор с текущей страницы</button>
        {snapshot && !policyLoading && !policyReady ? <button type="button" disabled={busy || !scopeCurrent} onClick={onPolicyRetry} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Повторить проверку настройки</button> : null}
        {onContinueWithoutContracts && <button type="button" disabled={busy || !scopeCurrent || !remaining}
          onClick={onContinueWithoutContracts} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Продолжить без договорных задач</button>}
        {refreshRequired || Object.keys(readErrors).length > 0 || hasBlockedAfterRead ? <button type="button" disabled={busy || !scopeCurrent || !remaining} onClick={onRefresh} className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">Обновить оставшиеся задачи</button> : null}
        {(!attempted || remaining > 0) && (
          <button type="button" disabled={busy || !scopeCurrent || refreshRequired || !readyCount || !policyReady || (allowContracts && contractMode !== 'allowFutureClassification')}
            onClick={onApply} className="rounded bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? 'Ожидание операции…' : attempted ? 'Подтвердить повтор оставшихся' : internalOnly ? 'Отметить как внутренние' : 'Изменить учёт'}
          </button>
        )}
      </div>
    </div>
  </div>;
}
